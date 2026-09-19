import { describe, expect, it } from 'vitest'
import { mergeLinks, ruleBasedLinks, rankOf, stemVariants } from './word-links'
import type { WordLink } from '@/db/types'

/**
 * 只测纯函数,不碰 IndexedDB——保持 CI 无需浏览器环境。
 *
 * 重点守住两条底线:
 *   1. 兜底规则能把常见的派生族连起来(需求里点名的 derive → derivation / derivative)
 *   2. 兜底规则足够保守,不会把无关词串成一张密网
 *   3. 自动来源永不覆盖用户手工标注
 */

describe('stemVariants', () => {
  it('去掉哑音 e,使 derive 与 derivation 落在同一词干', () => {
    expect(stemVariants('derive')).toContain('deriv')
    expect(stemVariants('derivation')).toContain('deriv')
  })

  it('把词尾 y 变 i,使 happy 与 happiness 落在同一词干', () => {
    expect(stemVariants('happy')).toContain('happi')
    expect(stemVariants('happiness')).toContain('happi')
  })

  it('剥离最长匹配的后缀,而不是最短的', () => {
    // derivation 若被 'ion' 截掉会剩下 derivati,与 derive 对不上
    expect(stemVariants('derivation')).toContain('deriv')
    expect(stemVariants('derivation')).not.toContain('derivati')
  })

  it('大小写与首尾空白不影响归一化', () => {
    expect(stemVariants('  Derive ')[0]).toBe('derive')
  })

  it('空词返回空数组', () => {
    expect(stemVariants('   ')).toEqual([])
  })
})

describe('ruleBasedLinks', () => {
  it('把 derive / derivation / derivative 连成一族', () => {
    const vocab = ['derive', 'derivation', 'derivative']
    const links = ruleBasedLinks('derive', vocab)

    const targets = links.map((l) => l.word.toLowerCase()).sort()
    expect(targets).toEqual(['derivation', 'derivative'])
    expect(links.every((l) => l.relation === 'derivative')).toBe(true)
    expect(links.every((l) => l.source === 'rule')).toBe(true)
  })

  it('规则连线共享词干可追溯', () => {
    const links = ruleBasedLinks('derive', ['derive', 'derivation'])
    expect(links[0].sharedStem).toBe('deriv')
  })

  it('规则来源置信度低于 AI 来源', () => {
    const links = ruleBasedLinks('derive', ['derive', 'derivation'])
    expect(links[0].confidence).toBeLessThan(0.8)
  })

  it('不把单词连到自己', () => {
    const links = ruleBasedLinks('derive', ['derive', 'derivation'])
    expect(links.some((l) => l.word.toLowerCase() === 'derive')).toBe(false)
  })

  it('不把词干过短的判定为同源(防止误连)', () => {
    // 'der' 只有 3 个字符,低于阈值,不应产生连线
    const links = ruleBasedLinks('derive', ['derive', 'dermatology'])
    expect(links).toEqual([])
  })

  it('无关词之间不产生连线', () => {
    expect(ruleBasedLinks('house', ['derive', 'derivation'])).toEqual([])
  })

  it('目标词过短时直接放弃规则判定', () => {
    expect(ruleBasedLinks('at', ['cat', 'bat'])).toEqual([])
  })
})

/** 造一条已入库的关系记录 */
function linkRow(
  id: string,
  fromWord: string,
  toWord: string,
  source: WordLink['source'],
): WordLink {
  return {
    id,
    userId: 'local',
    fromWord,
    toWord,
    relation: 'derivative',
    source,
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('rankOf', () => {
  it('manual > ai > rule', () => {
    expect(rankOf('manual')).toBeGreaterThan(rankOf('ai'))
    expect(rankOf('ai')).toBeGreaterThan(rankOf('rule'))
  })

  it('未知来源排最低', () => {
    expect(rankOf(undefined)).toBe(0)
  })
})

describe('mergeLinks', () => {
  const incoming = [{ word: 'derivation', relation: 'derivative' as const, source: 'rule' as const }]

  it('库中无同键记录时全部新增', () => {
    expect(mergeLinks([], incoming, 'derive')).toHaveLength(1)
  })

  it('同键已有记录时跳过,不重复入库', () => {
    const existing = [linkRow('a', 'derive', 'derivation', 'rule')]
    expect(mergeLinks(existing, incoming, 'derive')).toEqual([])
  })

  it('AI 来源可以覆盖规则来源', () => {
    const existing = [linkRow('a', 'derive', 'derivation', 'rule')]
    const ai = [{ word: 'derivation', relation: 'derivative' as const, source: 'ai' as const }]
    expect(mergeLinks(existing, ai, 'derive')).toHaveLength(1)
  })

  it('AI 来源不得覆盖手工标注', () => {
    const existing = [linkRow('a', 'derive', 'derivation', 'manual')]
    const ai = [{ word: 'derivation', relation: 'derivative' as const, source: 'ai' as const }]
    expect(mergeLinks(existing, ai, 'derive')).toEqual([])
  })

  it('同一批内重复按来源择优,只留一条', () => {
    const batch = [
      { word: 'derivation', relation: 'derivative' as const, source: 'rule' as const },
      { word: 'derivation', relation: 'derivative' as const, source: 'ai' as const },
    ]
    const out = mergeLinks([], batch, 'derive')
    expect(out).toHaveLength(1)
    expect(out[0].source).toBe('ai')
  })

  it('不同关系类型视为不同的边', () => {
    const existing = [linkRow('a', 'derive', 'derivation', 'rule')]
    const syn = [{ word: 'derivation', relation: 'synonym' as const, source: 'rule' as const }]
    expect(mergeLinks(existing, syn, 'derive')).toHaveLength(1)
  })
})
