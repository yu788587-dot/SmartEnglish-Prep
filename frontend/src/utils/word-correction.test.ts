import { describe, it, expect } from 'vitest'
import {
  buildCandidateIndex,
  editDistanceWithin,
  findLexiconCandidate,
  isConfusableVariant,
  suggestLexiconCorrections,
} from './word-correction'
import { createLexicon } from './lexicon'

/** 小词表夹具:排名即频次(越靠前越高频)。 */
function fixture() {
  const words = ['receive', 'motivate', 'promote', 'world', 'remote', 'mobile', 'the', 'and']
  const lexicon = createLexicon(words)
  return { lexicon, index: buildCandidateIndex(lexicon.words()) }
}

describe('editDistanceWithin', () => {
  it('基本距离正确', () => {
    expect(editDistanceWithin('abc', 'abc', 2)).toBe(0)
    expect(editDistanceWithin('recelve', 'receive', 2)).toBe(1)
    expect(editDistanceWithin('worcl', 'world', 2)).toBe(2)
    expect(editDistanceWithin('abc', 'xyz', 2)).toBe(3)
  })

  it('超过 max 提前剪枝,返回 max+1', () => {
    expect(editDistanceWithin('abcdef', 'uvwxyz', 2)).toBe(3)
    expect(editDistanceWithin('a', 'abcdefgh', 2)).toBe(3)
  })
})

describe('isConfusableVariant', () => {
  it('易混结构替换可识别(rn↔m)', () => {
    expect(isConfusableVariant('corner', 'comer')).toBe(true) // rn→m
    expect(isConfusableVariant('comer', 'corner')).toBe(true) // 反向 m→rn
    expect(isConfusableVariant('converrn', 'convert')).toBe(false) // 非纯易混替换
    expect(isConfusableVariant('abc', 'abc')).toBe(false)
  })
})

describe('findLexiconCandidate', () => {
  it('低置信错字 → 词表候选(编辑距离 1)', () => {
    const { lexicon, index } = fixture()
    const c = findLexiconCandidate('recelve', lexicon, index)
    expect(c?.suggestion).toBe('receive')
    expect(c?.distance).toBe(1)
  })

  it('原词已在词表 → 不给建议(不改对词)', () => {
    const { lexicon, index } = fixture()
    expect(findLexiconCandidate('receive', lexicon, index)).toBeNull()
    expect(findLexiconCandidate('motivate', lexicon, index)).toBeNull()
  })

  it('带数字/标点的 token 归一后仍能纠错(m0tion→motion 类)', () => {
    const { lexicon, index } = fixture()
    const c = findLexiconCandidate('pr0mote', lexicon, index)
    expect(c?.suggestion).toBe('promote')
  })

  it('距离 2 + 非易混 + 低频候选 → 保守放弃;距离 1 不受此门控', () => {
    // 用户生词(extra)排名 = EXTRA_RANK(百万级),代表「词表内但无频次信息」
    const lexicon = createLexicon(['promote'], ['zzzqqqxxx'])
    const index = buildCandidateIndex(lexicon.words())
    // 'zzzqqqxy' → 'zzzqqqxxx':插入 + 替换 = 距离 2,非易混,低频 → 放弃
    expect(findLexiconCandidate('zzzqqqxy', lexicon, index)).toBeNull()
    // 'zzzqqqxx' → 'zzzqqqxxx':距离 1 → 采纳(距离 1 不过低频门控)
    expect(findLexiconCandidate('zzzqqqxx', lexicon, index)?.suggestion).toBe('zzzqqqxxx')
    // 对词不改
    expect(findLexiconCandidate('promote', lexicon, index)).toBeNull()
  })

  it('太短的 token 不参与(歧义太大)', () => {
    const { lexicon, index } = fixture()
    expect(findLexiconCandidate('ab', lexicon, index)).toBeNull()
    expect(findLexiconCandidate('th', lexicon, index)).toBeNull()
  })

  it('多候选取最优:同距离时高频优先', () => {
    const words = ['remote', 'remated'] // 都离 "remoted" 距离 1,remote 排名更高
    const lexicon = createLexicon(words)
    const index = buildCandidateIndex(lexicon.words())
    const c = findLexiconCandidate('remoted', lexicon, index)
    expect(c?.suggestion).toBe('remote')
  })
})

describe('suggestLexiconCorrections', () => {
  it('仅低置信行参与;高置信行给 0 条', () => {
    const { lexicon, index } = fixture()
    const lines = [
      { text: 'recelve the message', confidence: 55 },
      { text: 'receive the message', confidence: 92 },
    ]
    const out = suggestLexiconCorrections(lines, lexicon, index)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ lineIndex: 0, original: 'recelve', suggestion: 'receive', reason: 'lexicon' })
  })

  it('整页建议数封顶 maxSuggestions', () => {
    const { lexicon, index } = fixture()
    const lines = Array.from({ length: 10 }, (_, i) => ({
      text: `recelve motivate promote world ${i}`,
      confidence: 40,
    }))
    const out = suggestLexiconCorrections(lines, lexicon, index, { maxSuggestions: 5 })
    expect(out.length).toBeLessThanOrEqual(5)
  })

  it('中文/符号 token 不产建议', () => {
    const { lexicon, index } = fixture()
    const lines = [{ text: 'n. ①运动,移动 ②动作', confidence: 50 }]
    expect(suggestLexiconCorrections(lines, lexicon, index)).toEqual([])
  })
})
