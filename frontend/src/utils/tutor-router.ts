/**
 * M20:助教本地启发式意图路由 + 本地词库命中判定(纯函数)。
 *
 * 不调模型的零成本路由:根据用户消息关键词判断意图,
 * 给 system prompt 附加对应的行为提示;查词类消息若命中本地词库,
 * 直接返回词条卡片,完全不发起 AI 请求。
 */

export type TutorIntent = 'vocab' | 'grammar' | 'writing' | 'planning' | 'general'

const INTENT_KEYWORDS: [TutorIntent, RegExp][] = [
  // 词汇:查词/近义/搭配(词形放宽覆盖复数/派生)
  ['vocab', /\b(meaning\w*|synonym\w*|antonym\w*|definition\w*|translat\w*|word\w*|phrase\w*|collocation\w*|vocab\w*)\b/i],
  ['vocab', /(什么意思|意思|释义|近义|反义|搭配|怎么读|单词|词组|翻译)/],
  // 语法:时态/结构/错误分析
  ['grammar', /\b(grammar\w*|tense\w*|clause\w*|passive|subject|verb\w*|article|preposition\w*|conjugat\w*)\b/i],
  ['grammar', /(语法|时态|从句|被动|主谓|冠词|介词|动词|单复数|为什么错|错在哪)/],
  // 写作:评分/润色/作文
  ['writing', /\b(essay\w*|band\w*|score\w*|polish\w*|rewrite|paragraph\w*|introduction|conclusion|task ?[12])\b/i],
  ['writing', /(作文|批改|评分|润色|改写|雅思|写作|几分|范文)/],
  // 规划:学习计划/复习安排
  ['planning', /\b(plan\w*|schedule\w*|routine\w*|review\w*|daily|weekly|prepare|revision\w*)\b/i],
  ['planning', /(计划|安排|规划|复习|每天|备考|多久|时间表|效率)/],
]

/** 本地启发式意图路由:按关键词命中返回意图,全不中为 general。 */
export function routeIntent(text: string): TutorIntent {
  const trimmed = text.trim()
  if (!trimmed) return 'general'
  for (const [intent, re] of INTENT_KEYWORDS) {
    if (re.test(trimmed)) return intent
  }
  return 'general'
}

/** 各意图附给 system 的行为提示(英文,稳定 token 量)。 */
const INTENT_HINTS: Record<TutorIntent, string> = {
  vocab:
    'For vocabulary questions: be concise like a dictionary entry — give the part of speech, core sense(s), one clear example sentence, and common collocations when helpful.',
  grammar:
    'For grammar questions: identify the rule at play, explain with one minimal example, and point out the most common related mistake.',
  writing:
    'For writing questions: reference band/band-descriptor thinking, give one concrete rewrite example, keep feedback actionable.',
  planning:
    'For study-planning questions: propose a concrete, small daily routine with specific amounts (e.g. 20 min), avoid vague advice.',
  general: '',
}

/** 把意图提示附加到 system prompt;general 不附加。 */
export function withIntentHint(system: string, intent: TutorIntent): string {
  const hint = INTENT_HINTS[intent]
  return hint ? `${system}\n${hint}` : system
}

/**
 * 是否像在查一个英文单词:整条消息是一个(或两个)纯英文词,
 * 不含问句标点/空格过多 —— 命中则先查本地词库,零成本直答。
 * 返回归一化的词(小写),不命中返回 null。
 */
export function looksLikeWordLookup(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 40) return null
  if (/[?!。？！,，;；]/.test(trimmed)) return null
  const tokens = trimmed.split(/\s+/)
  if (tokens.length === 0 || tokens.length > 2) return null
  if (!tokens.every((t) => /^[A-Za-z][A-Za-z'\-]*$/.test(t))) return null
  return tokens.join(' ').toLowerCase()
}

/** 本地词条卡片(零模型成本直答的渲染文本)。 */
export interface LocalEntryLike {
  word: string
  phonetic?: string
  pos?: string
  meaning?: string
  example?: string
  exampleZh?: string
  mastery?: number
}

export function formatLocalEntry(note: LocalEntryLike): string {
  const lines: string[] = []
  lines.push(`📖 ${note.word}${note.phonetic ? ` /${note.phonetic}/` : ''}${note.pos ? `  ${note.pos}` : ''}`)
  if (note.meaning) lines.push(note.meaning)
  if (note.example) {
    lines.push(note.example)
    if (note.exampleZh) lines.push(note.exampleZh)
  }
  lines.push(`(本地词库 · 熟悉度 ${note.mastery ?? 0}/5)`)
  return lines.join('\n')
}
