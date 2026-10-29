/**
 * M34:本地英文高频词表(词表门控 + 词形校验)。只读、不外传。
 *
 * 数据来源与许可(随仓库分发,须保留):
 * - hermitdave/FrequencyWords · `content/2018/en_50k.txt`,取前 20000 个纯字母词;
 * - **MIT License**,Copyright (c) 2016 Hermit Dave
 *   (https://github.com/hermitdave/FrequencyWords/blob/master/LICENSE);
 * - 生成物 `lexicon/en-words.json`:数组索引 + 1 = 词频排名(1 = 最高频)。
 *
 * 注意:该表是**字幕域**词频 —— 会话词排名高,学术/派生词(`automate`、`mobilize` 等)
 * 排名很低甚至缺失,所以词表只用于「门控与候选」,不做「必须命中」的硬校验;
 * 运行时再并上用户单词本(`Word` 表)的词,以覆盖用户实际在学的词。
 *
 * 按需动态 import → 独立 chunk,不进主包;首次调用后内存常驻。
 */

export interface Lexicon {
  /** 词是否在表内(`normalizeWord` 归一后比较) */
  has(word: string): boolean
  /** 词频排名(1 = 最高频);不在表内返回 `Number.POSITIVE_INFINITY` */
  rank(word: string): number
  /** 表内词数(含并入的用户生词) */
  size: number
  /** 全部归一化词(供编辑距离候选索引遍历;只读) */
  words(): Iterable<string>
}

/** 只留字母、转小写:词表比较用(去撇号/连字符/词尾标点)。 */
export function normalizeWord(raw: string): string {
  return raw.replace(/[^A-Za-z]/g, '').toLowerCase()
}

/** 用户生词本等外部补充词没有语料频次,给一个「最低频」哨兵排名 */
export const EXTRA_RANK = 1_000_000

/** 词表构造(纯函数,可单测)。 */
export function createLexicon(
  rankedWords: readonly string[],
  extra: Iterable<string> = [],
): Lexicon {
  const ranks = new Map<string, number>()
  rankedWords.forEach((w, i) => {
    if (!ranks.has(w)) ranks.set(w, i + 1)
  })
  for (const raw of extra) {
    const w = normalizeWord(raw)
    if (w && !ranks.has(w)) ranks.set(w, EXTRA_RANK)
  }
  return {
    has(word: string): boolean {
      const w = normalizeWord(word)
      return w !== '' && ranks.has(w)
    },
    rank(word: string): number {
      const w = normalizeWord(word)
      if (w === '') return Number.POSITIVE_INFINITY
      return ranks.get(w) ?? Number.POSITIVE_INFINITY
    },
    size: ranks.size,
    words(): Iterable<string> {
      return ranks.keys()
    },
  }
}

let lexiconPromise: Promise<Lexicon> | null = null

async function loadUserWords(): Promise<string[]> {
  try {
    const { db } = await import('@/db')
    const notes = await db.notes.toArray()
    return notes.map((n) => n.word)
  } catch {
    return [] // 无 IndexedDB 的环境(单测)或表不可用 → 只用内置词表
  }
}

async function loadLexicon(): Promise<Lexicon> {
  const [payload, userWords] = await Promise.all([
    import('./lexicon/en-words.json'),
    loadUserWords(),
  ])
  return createLexicon(payload.default.words, userWords)
}

/** 统一入口:内置词表 + 用户单词本。首次调用触发懒加载,之后内存常驻。 */
export function getLexicon(): Promise<Lexicon> {
  lexiconPromise ??= loadLexicon()
  return lexiconPromise
}

/** 清掉内存缓存(数据变更或测试用)。 */
export function resetLexiconCache(): void {
  lexiconPromise = null
}
