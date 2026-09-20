import { db, LOCAL_USER_ID, newId } from '@/db'
import type { WordLink, WordLinkSource, WordRelation } from '@/db/types'
import type { DerivedLink, WordLinksPayload } from '@/schemas/word-links'
import { wordKey } from './words'

/**
 * 单词关系数据源(M13)——功能五(衍生词分页)与功能六(星空图)的共同底座。
 *
 * 双轨设计:
 *   在线轨  fetchWordLinkPayload() 一次调用拿回母词 + 全部关系,结果长期缓存
 *   兜底轨  ruleBasedLinks()        纯本地后缀规则,在已有词条之间连线
 *
 * 关键取舍:兜底轨**刻意保守**(宁可少连,不连错)。英语派生并非简单拼接——
 * apply → applicable 走的是拉丁词干 applic-,后缀拼接规则抓不到;这类词交给
 * 在线轨。因此断网时星空图的连线会稀疏一些,但不会出现指向无关的星星。
 *
 * 来源优先级 manual > ai > rule:自动来源永不覆盖用户手工标注的关系。
 */

export const WORD_RELATIONS: WordRelation[] = [
  'derivative',
  'cognate',
  'synonym',
  'antonym',
  'collocation',
]

/**
 * 派生后缀。按长度降序排列,匹配时只取最长的一条——否则 derivation 会先被
 * 'ion' 截成 derivati,再跟 derive 对不上。
 */
const DERIVATIONAL_SUFFIXES = [
  'ization',
  'isation',
  'ational',
  'atively',
  'itions',
  'utions',
  'ations',
  'ically',
  'lessly',
  'nesses',
  'ments',
  'ation',
  'ition',
  'ution',
  'ative',
  'itive',
  'fully',
  'ably',
  'ibly',
  'ical',
  'ousl',
  'ants',
  'ents',
  'ists',
  'isms',
  'izes',
  'ises',
  'able',
  'ible',
  'ance',
  'ence',
  'ment',
  'ness',
  'ive',
  'ant',
  'ent',
  'ist',
  'ism',
  'ize',
  'ise',
  'ful',
  'less',
  'ous',
  'ic',
  'al',
].sort((a, b) => b.length - a.length)

/** 词干太短时同源判定无意义(如 der / dere 会把一堆词串起来)。 */
const MIN_SHARED_STEM = 4

export function rankOf(source: WordLinkSource | undefined): number {
  if (source === 'manual') return 3
  if (source === 'ai') return 2
  if (source === 'rule') return 1
  return 0
}

function linkKeyOf(from: string, to: string, relation: string): string {
  return `${wordKey(from)}::${wordKey(to)}::${relation}`
}

/** 剥离最长派生后缀后的词干;无匹配返回 null。 */
function stripDerivational(word: string): string | null {
  for (const suffix of DERIVATIONAL_SUFFIXES) {
    if (word.length - suffix.length >= 3 && word.endsWith(suffix)) {
      return word.slice(0, word.length - suffix.length)
    }
  }
  return null
}

/**
 * 一个词可能对应的所有归一化词干。
 *
 * 例:derive → {derive, deriv, der};derivation → {derivation, deriv, derive}
 * 「去哑音 e」「y→i」两步形变让两端能在同一个词干上相遇。
 *
 * 纯函数,可单测。
 */
export function stemVariants(word: string): string[] {
  const w = wordKey(word)
  if (!w) return []
  const out = new Set<string>([w])

  if (w.length > 3 && w.endsWith('e')) out.add(w.slice(0, -1))
  if (w.length > 3 && w.endsWith('y')) out.add(w.slice(0, -1) + 'i')

  const stem = stripDerivational(w)
  if (stem && stem.length >= 3) {
    out.add(stem)
    out.add(stem + 'e')
    if (stem.endsWith('i')) out.add(stem.slice(0, -1) + 'y')
  }

  return [...out]
}

/**
 * 判断两个词是否同源,并给出派生方向。
 * 返回 null 表示判定为无关。
 */
function relate(a: string, b: string): { from: string; to: string; stem: string } | null {
  if (a === b) return null
  const va = stemVariants(a)
  const vb = new Set(stemVariants(b))
  const shared = va.filter((s) => s.length >= MIN_SHARED_STEM && vb.has(s))
  if (!shared.length) return null
  // 取最短的公共变体作为词根:更长的那条往往就是较长词本身(如 derive),
  // 把它当「共享词干」展示毫无意义,真正的词根是剥离后缀后的 deriv。
  const stem = shared.sort((x, y) => x.length - y.length)[0]
  // 更短的一端视为母词:derive ← derivation
  return a.length <= b.length ? { from: a, to: b, stem } : { from: b, to: a, stem }
}

/**
 * 兜底轨:用后缀规则在**已有词条之间**连线。
 *
 * 只连两端都在词表里的边——不凭规则凭空造词,避免把不存在的词塞进星空。
 */
export function ruleBasedLinks(target: string, vocabulary: string[]): DerivedLink[] {
  const t = wordKey(target)
  if (t.length < MIN_SHARED_STEM) return []

  const links: DerivedLink[] = []
  const seen = new Set<string>()

  for (const raw of vocabulary) {
    const c = wordKey(raw)
    if (!c || c === t) continue
    const rel = relate(t, c)
    if (!rel) continue
    const key = linkKeyOf(rel.from, rel.to, 'derivative')
    if (seen.has(key)) continue
    seen.add(key)
    links.push({
      word: rel.from === t ? raw : target,
      relation: 'derivative',
      sharedStem: rel.stem,
      source: 'rule',
      confidence: 0.4,
    })
  }
  return links
}

/**
 * 合并新关系与已有关系:按 (from,to,relation) 去重,保留来源优先级更高的那条。
 *
 * `from` 是这批关系的起点词(DerivedLink 只描述「另一端」)。
 * 返回的即「需要新增的行」——已有更优来源的行不会出现。
 */
export function mergeLinks(
  existing: WordLink[],
  incoming: DerivedLink[],
  from: string,
): DerivedLink[] {
  const taken = new Map<string, number>()
  for (const e of existing) {
    const k = linkKeyOf(e.fromWord, e.toWord, e.relation)
    taken.set(k, Math.max(taken.get(k) ?? 0, rankOf(e.source)))
  }

  // 同一批里也可能重复(如规则轨与在线轨给出同一条边),先内部择优
  const best = new Map<string, DerivedLink>()
  for (const link of incoming) {
    const k = linkKeyOf(from, link.word, link.relation)
    const cur = best.get(k)
    if (!cur || rankOf(link.source) > rankOf(cur.source)) best.set(k, link)
  }

  const out: DerivedLink[] = []
  for (const [k, link] of best) {
    const current = taken.get(k) ?? 0
    if (rankOf(link.source) > current) {
      taken.set(k, rankOf(link.source))
      out.push(link)
    }
  }
  return out
}

/** 当前词表(未删除词条的词形),用于规则连线与给模型做提示。 */
export async function vocabularyWords(userId = LOCAL_USER_ID): Promise<string[]> {
  const notes = await db.notes.toArray()
  return notes.filter((n) => !n.deletedAt && n.userId === userId).map((n) => n.word)
}

/** 读取某个词的全部关系(双向:既作 from 也作 to)。 */
export async function readLinksFor(word: string, userId = LOCAL_USER_ID): Promise<WordLink[]> {
  const k = wordKey(word)
  // 全表扫描 + wordKey 归一化过滤,而非走 fromWord/toWord 索引等值查询:
  // 索引对大小写敏感,而存储的是原始大小写词条(展示用),等值查询会漏掉已入库的边,
  // 进而让 ensureLinksFor 误判「无 existing」而反复重写,造成行膨胀。
  // 单用户本地词表规模很小(数十到数百行),扫描成本可忽略。
  const all = await db.wordLinks.toArray()
  const merged = new Map<string, WordLink>()
  for (const row of all) {
    if (row.userId !== userId) continue
    const hit = wordKey(row.fromWord) === k || wordKey(row.toWord) === k
    if (hit) merged.set(row.id, row)
  }
  return [...merged.values()]
}

/**
 * 持久化关系行。
 *
 * 注意:只写入「此前不存在」的行(去重与优先级在 mergeLinks 内完成),
 * 因此规则轨与在线轨可以安全地先后执行。
 */
export async function persistLinks(
  links: DerivedLink[],
  from: string,
  userId = LOCAL_USER_ID,
): Promise<WordLink[]> {
  if (!links.length) return []
  const now = new Date().toISOString()
  const rows: WordLink[] = links.map((l) => ({
    id: newId(),
    userId,
    fromWord: from,
    toWord: l.word,
    relation: l.relation,
    source: l.source,
    ...(typeof l.confidence === 'number' ? { confidence: l.confidence } : {}),
    createdAt: now,
  }))
  await db.wordLinks.bulkPut(rows)
  return rows
}

export interface LinkFetchOptions {
  userId?: string
  /** 是否尝试调用模型;未配置 Key / 离线时自动回落兜底轨 */
  useAi?: boolean
  uiLang?: string
  /** 注入取数实现,默认走 api/word-links;便于测试与未来换 provider */
  fetchPayload?: (
    word: string,
    vocabulary: string[],
    uiLang: string,
  ) => Promise<WordLinksPayload | null>
  /** 交给模型的词表提示条数上限,控制 prompt 体积 */
  vocabularyHintLimit?: number
}

export interface LinkFetchResult {
  links: WordLink[]
  origin: 'cache' | 'ai' | 'rule'
  /** 母词(若模型判定该词是衍生词) */
  derivedFrom?: string | null
}

/**
 * 统一入口:优先缓存 → 在线轨 → 兜底轨。
 *
 * 只有**成功取到模型结果**时才写 `note.linkFetchedAt`;断网或没配 Key 时只落
 * 规则连线,不标记已抓取,这样下次联网仍能补上语义关系。
 */
export async function ensureLinksFor(
  word: string,
  options: LinkFetchOptions = {},
): Promise<LinkFetchResult> {
  const {
    userId = LOCAL_USER_ID,
    useAi = false,
    uiLang = 'zh-CN',
    vocabularyHintLimit = 120,
  } = options

  const vocabulary = await vocabularyWords(userId)
  const existing = await readLinksFor(word, userId)

  const note = await db.notes
    .filter((n) => n.userId === userId && wordKey(n.word) === wordKey(word))
    .first()

  if (note?.linkFetchedAt) return { links: existing, origin: 'cache', derivedFrom: note.derivedOf }

  const ruleLinks = ruleBasedLinks(word, vocabulary)

  // 先落规则轨(便宜且永远可用)
  const afterRules = await persistLinks(mergeLinks(existing, ruleLinks, word), word, userId)
  const base = [...existing, ...afterRules]

  if (!useAi) return { links: base, origin: 'rule', derivedFrom: null }

  const fetch = options.fetchPayload ?? defaultFetchPayload
  const payload = await fetch(word, vocabulary.slice(0, vocabularyHintLimit), uiLang)
  if (!payload) return { links: base, origin: 'rule', derivedFrom: null }

  const aiLinks: DerivedLink[] = payload.links.map((l) => ({
    ...l,
    source: 'ai',
    confidence: l.confidence ?? 0.8,
  }))

  // 语义来源优先级高于规则,会自动覆盖同键的规则连线
  const added = await persistLinks(mergeLinks(base, aiLinks, word), word, userId)

  if (note) {
    const motherWord = payload.derivedFrom?.trim()
    const mother = motherWord
      ? await db.notes
          .filter((n) => n.userId === userId && wordKey(n.word) === wordKey(motherWord))
          .first()
      : undefined
    await db.notes.update(note.id, {
      linkFetchedAt: new Date().toISOString(),
      ...(mother ? { derivedOf: mother.id } : {}),
    })
  }

  return {
    links: [...base, ...added],
    origin: 'ai',
    derivedFrom: payload.derivedFrom ?? null,
  }
}

async function defaultFetchPayload(
  word: string,
  vocabulary: string[],
  uiLang: string,
): Promise<WordLinksPayload | null> {
  // 动态 import:避免在首屏就把这段 prompt 逻辑打进主包
  const { fetchWordLinkPayload } = await import('@/api/word-links')
  const res = await fetchWordLinkPayload(word, vocabulary, uiLang)
  return res.payload
}
