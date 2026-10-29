/**
 * M27:OCR 后处理(纯函数,可单测)。
 *
 * - cleanOcrText:连字符换行合并、全半角规范化、空白与标点整理、压缩空行;
 * - suggestCorrections:仅对低置信行里的词做「易混字符对」候选替换,
 *   **只在候选词命中本地词典时**才给出建议 —— 优先"不改对词",且只建议不自动改。
 */

/** 行级输入(只需文本与行置信度,避免与 ocr.ts 类型耦合)。 */
export interface SuggestLineInput {
  text: string
  confidence: number
}

/** 常见 OCR 易混对(字母/数字/连写);双向生成候选。 */
export const CONFUSION_PAIRS: readonly [string, string][] = [
  ['0', 'o'],
  ['1', 'l'],
  ['5', 's'],
  ['8', 'b'],
  ['6', 'g'],
  ['2', 'z'],
  ['rn', 'm'],
  ['cl', 'd'],
  ['vv', 'w'],
  ['ii', 'n'],
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 通用清洗。lang='eng' 时把中文全角标点/全角字母数字折成半角(英文材料常见误识);
 * 'mixed' 保留中文标点。
 */
export function cleanOcrText(text: string, opts: { lang?: 'eng' | 'mixed' } = {}): string {
  const lang = opts.lang ?? 'eng'
  let t = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

  // 1) 行尾连字符断词合并: "well-\nknown" → "wellknown" 的英文断词场景
  t = t.replace(/([A-Za-z])-\s*\n\s*([a-z])/g, '$1$2')

  // 2) 全半角折叠(英文材料)
  if (lang === 'eng') {
    t = t
      .replace(/[，]/g, ',')
      .replace(/[。]/g, '.')
      .replace(/[；]/g, ';')
      .replace(/[：]/g, ':')
      .replace(/[（]/g, '(')
      .replace(/[）]/g, ')')
      .replace(/[！]/g, '!')
      .replace(/[？]/g, '?')
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/g, (c) =>
        String.fromCharCode(c.charCodeAt(0) - 0xfee0),
      )
  }

  // 3) 行内整理:折叠空白、去标点前空格、首尾 trim
  const lines = t
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim())

  // 4) 压缩连续空行(最多保留 1 个空行)
  const out: string[] = []
  for (const line of lines) {
    if (!line) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('')
      continue
    }
    out.push(line)
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

export interface CorrectionSuggestion {
  /** 词所在行号(0 基,与 cleanOcrText 之前的原始行序一致) */
  lineIndex: number
  original: string
  suggestion: string
  /** 命中依据:'dictionary' = 用户生词/本页高置信词 + 易混对;'lexicon' = 内置词表编辑距离 */
  reason: 'dictionary' | 'lexicon'
}

function replaceAll(token: string, from: string, to: string): string | null {
  return token.includes(from) ? token.split(from).join(to) : null
}

/** 逐个出现位置替换(最多 3 处);比全局替换保守,避免一次改多处。 */
function replaceEach(token: string, from: string, to: string, limit = 3): string[] {
  const out: string[] = []
  let idx = -1
  for (let i = 0; i < limit; i++) {
    idx = token.indexOf(from, idx + 1)
    if (idx < 0) break
    out.push(token.slice(0, idx) + to + token.slice(idx + from.length))
  }
  return out
}

function candidatesFor(token: string): string[] {
  const out: string[] = []
  const seen = new Set<string>([token])
  const push = (value: string | null | undefined) => {
    if (value && !seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  for (const [a, b] of CONFUSION_PAIRS) {
    for (const v of replaceEach(token, a, b)) push(v)
    for (const v of replaceEach(token, b, a)) push(v)
    push(replaceAll(token, a, b))
    push(replaceAll(token, b, a))
  }
  return out
}

/**
 * 低置信词的替换建议(纯)。
 *
 * 规则:仅处理 confidence < maxConfidence 的行;词长 ≥3 且含字母;
 * 原词已命中词典 → 跳过(不改对词);候选双向易混替换后命中词典 → 记一条建议。
 */
export function suggestCorrections(
  lines: readonly SuggestLineInput[],
  dictionary: ReadonlySet<string>,
  opts: { maxConfidence?: number; maxSuggestions?: number } = {},
): CorrectionSuggestion[] {
  const maxConfidence = opts.maxConfidence ?? 70
  const maxSuggestions = opts.maxSuggestions ?? 40
  const dict = new Set<string>()
  for (const w of dictionary) dict.add(w.toLowerCase())

  const out: CorrectionSuggestion[] = []
  lines.forEach((line, lineIndex) => {
    if (line.confidence >= maxConfidence) return
    for (const token of line.text.split(/\s+/)) {
      if (out.length >= maxSuggestions) return
      const core = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
      if (core.length < 3 || !/[A-Za-z]/.test(core)) continue
      const lower = core.toLowerCase()
      if (dict.has(lower)) continue
      for (const candidate of candidatesFor(core)) {
        if (candidate.toLowerCase() === lower) continue
        if (!dict.has(candidate.toLowerCase())) continue
        out.push({ lineIndex, original: core, suggestion: candidate, reason: 'dictionary' })
        break
      }
    }
  })
  return out
}

/** 把一条建议应用到整页文本(替换指定行内首个整词出现)。命中不到则原样返回。 */
export function applySuggestionToText(
  text: string,
  s: Pick<CorrectionSuggestion, 'lineIndex' | 'original' | 'suggestion'>,
): string {
  const lines = text.split('\n')
  const line = lines[s.lineIndex]
  if (line === undefined) return text
  const re = new RegExp(`\\b${escapeRegExp(s.original)}\\b`)
  lines[s.lineIndex] = line.replace(re, s.suggestion)
  return lines.join('\n')
}