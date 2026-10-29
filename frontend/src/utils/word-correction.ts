/**
 * M38:词表约束的编辑距离纠错(纯函数,可单测,不碰 DOM / 不发请求)。
 *
 * 定位:ocr-postprocess 的 `suggestCorrections` 只做「易混对替换 + 词典命中」,
 * 词典 = 用户生词 + 本页高置信词 —— 扫描**新词书**时目标词恰恰不在词典里,
 * 建议给不出来。本模块把候选面扩到内置 2 万词表:低置信、且原词**不在词表**的
 * token,在词表里找编辑距离 ≤2 的候选,结合词频与 OCR 易混结构打分。
 *
 * 保守策略(宁可不改,误纠率目标 <2%):
 * - 原词已命中词表 → 跳过(不改对词);
 * - 距离 2 且非易混结构且候选低频 → 不采纳;
 * - 只产出「建议」,应用与撤销仍由校对页负责。
 */

import { CONFUSION_PAIRS } from './ocr-postprocess'
import { normalizeWord, type Lexicon } from './lexicon'
import type { CorrectionSuggestion, SuggestLineInput } from './ocr-postprocess'

export interface CandidateIndex {
  /** 归一化词按长度分桶 */
  byLength: Map<number, string[]>
  /** 索引内词数 */
  size: number
}

/** 候选词长度门槛:太短的词歧义太大,不参与。 */
const MIN_LEN = 3
const MAX_LEN = 24

/** 按长度分桶建索引(2 万词一次构建,常驻内存)。 */
export function buildCandidateIndex(words: Iterable<string>): CandidateIndex {
  const byLength = new Map<number, string[]>()
  let size = 0
  for (const raw of words) {
    const w = normalizeWord(raw)
    if (w.length < MIN_LEN || w.length > MAX_LEN) continue
    const bucket = byLength.get(w.length)
    if (bucket) bucket.push(w)
    else byLength.set(w.length, [w])
    size += 1
  }
  return { byLength, size }
}

/**
 * 有界 Levenshtein:距离一旦超过 `max` 即提前返回 `max + 1`。
 * 纠错只关心 ≤2 的候选,提前剪枝让 2 万词索引的扫描保持毫秒级。
 */
export function editDistanceWithin(a: string, b: string, max: number): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = new Array<number>(b.length + 1)
  let cur = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    let rowMin = cur[0]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      if (cur[j] < rowMin) rowMin = cur[j]
    }
    if (rowMin > max) return max + 1
    const t = prev
    prev = cur
    cur = t
  }
  return prev[b.length]
}

/** 字符多重集差(Σ|计数差|):编辑距离的下界是它的半数(向上取整)。 */
function charMultisetGap(a: string, b: string): number {
  const counts = new Map<string, number>()
  for (const ch of a) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  for (const ch of b) counts.set(ch, (counts.get(ch) ?? 0) - 1)
  let sum = 0
  for (const n of counts.values()) sum += Math.abs(n)
  return sum
}

/** 候选是否由原词经 OCR 易混结构(如 rn↔m、cl↔d)替换得到。 */
export function isConfusableVariant(from: string, to: string): boolean {
  if (from === to) return false
  for (const [a, b] of CONFUSION_PAIRS) {
    if (!a || !b) continue
    if (from.includes(a) && from.split(a).join(b) === to) return true
    if (from.includes(b) && from.split(b).join(a) === to) return true
  }
  return false
}

/** 词频分:高频候选更可信;用户生词(EXTRA_RANK)按「未知频次」给 0。 */
function rankScore(rank: number): number {
  if (!Number.isFinite(rank)) return 0
  if (rank <= 1_000) return 6
  if (rank <= 5_000) return 4
  if (rank <= 20_000) return 2
  return 0
}

export interface LexiconCandidate {
  /** 原 token 的归一形式 */
  original: string
  /** 词表候选(归一形式) */
  suggestion: string
  distance: number
  rank: number
  score: number
  viaConfusables: boolean
}

/**
 * 为单个 token 找最佳词表候选。
 * 返回 null 的情形:原词已在词表(不改对词)/ 归一后太短 / 无 ≤maxDistance 候选 /
 * 距离 2 且非易混结构且候选低频(保守放弃)。
 */
export function findLexiconCandidate(
  token: string,
  lexicon: Lexicon,
  index: CandidateIndex,
  opts: { maxDistance?: number } = {},
): LexiconCandidate | null {
  const max = opts.maxDistance ?? 2
  const original = normalizeWord(token)
  if (original.length < MIN_LEN) return null
  if (lexicon.has(original)) return null

  let best: LexiconCandidate | null = null
  for (let len = Math.max(MIN_LEN, original.length - max); len <= original.length + max; len++) {
    const bucket = index.byLength.get(len)
    if (!bucket) continue
    for (const cand of bucket) {
      if (Math.ceil(charMultisetGap(original, cand) / 2) > max) continue
      const distance = editDistanceWithin(original, cand, max)
      if (distance > max || distance === 0) continue
      const rank = lexicon.rank(cand)
      const viaConfusables = isConfusableVariant(original, cand)
      const score = (max + 1 - distance) * 10 + rankScore(rank) + (viaConfusables ? 8 : 0)
      if (!best || score > best.score) {
        best = { original, suggestion: cand, distance, rank, score, viaConfusables }
      }
    }
  }
  if (!best) return null
  // 保守门控:两跳距离 + 非易混结构 + 低频候选 → 放弃(典型误纠来源)
  if (best.distance === 2 && !best.viaConfusables && best.rank > 15_000) return null
  return best
}

/**
 * 逐行产出词表纠错建议(与 `suggestCorrections` 同构,reason 标 'lexicon')。
 * 仅处理低置信行(confidence < maxConfidence);每行每词至多一条,整页限量。
 */
export function suggestLexiconCorrections(
  lines: readonly SuggestLineInput[],
  lexicon: Lexicon,
  index: CandidateIndex,
  opts: { maxConfidence?: number; maxSuggestions?: number } = {},
): CorrectionSuggestion[] {
  const maxConfidence = opts.maxConfidence ?? 70
  const maxSuggestions = opts.maxSuggestions ?? 40
  const out: CorrectionSuggestion[] = []
  lines.forEach((line, lineIndex) => {
    if (line.confidence >= maxConfidence) return
    for (const token of line.text.split(/\s+/)) {
      if (out.length >= maxSuggestions) return
      const core = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
      if (core.length < MIN_LEN || !/[A-Za-z]/.test(core)) continue
      const cand = findLexiconCandidate(core, lexicon, index)
      if (!cand) continue
      out.push({
        lineIndex,
        original: core,
        suggestion: cand.suggestion,
        reason: 'lexicon',
      })
    }
  })
  return out
}
