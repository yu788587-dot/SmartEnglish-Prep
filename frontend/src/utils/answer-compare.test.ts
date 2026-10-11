import { describe, expect, it } from 'vitest'
import {
  canonicalForm,
  compareAnswer,
  normalizeAnswer,
  parseEquivalenceGroups,
  tidyRecognized,
  DEFAULT_EQUIVALENCE_GROUPS,
} from './answer-compare'

describe('normalizeAnswer', () => {
  it('去首尾空白、转小写', () => {
    expect(normalizeAnswer('  TRUE  ')).toBe('true')
    expect(normalizeAnswer('Well')).toBe('well')
  })

  it('全角转半角', () => {
    expect(normalizeAnswer('Ｂ')).toBe('b')
    expect(normalizeAnswer('２５')).toBe('25')
  })

  it('去空白/连字符/标点', () => {
    expect(normalizeAnswer('NOT GIVEN')).toBe('notgiven')
    expect(normalizeAnswer('well-known')).toBe('wellknown')
    expect(normalizeAnswer('apple, banana.')).toBe('applebanana')
  })

  it('中文与数字保留', () => {
    expect(normalizeAnswer(' 答案： 25 ')).toBe('答案25')
  })
})

describe('parseEquivalenceGroups', () => {
  it('解析 "A=B" 与 "A=B=C" 并归一化', () => {
    expect(parseEquivalenceGroups(['T=TRUE', 'colour=color=COLOUR'])).toEqual([
      ['t', 'true'],
      ['colour', 'color'],
    ])
  })

  it('单项忽略、空项忽略、去重', () => {
    expect(parseEquivalenceGroups(['T', 'T=T', '', 'A=B=B'])).toEqual([['a', 'b']])
  })

  it('上限 50 组', () => {
    const many = Array.from({ length: 60 }, (_, i) => `x${i}=y${i}`)
    expect(parseEquivalenceGroups(many)).toHaveLength(50)
  })
})

describe('canonicalForm', () => {
  it('组内成员映射到规范形', () => {
    expect(canonicalForm('true', DEFAULT_EQUIVALENCE_GROUPS)).toBe('t')
    expect(canonicalForm('notgiven', DEFAULT_EQUIVALENCE_GROUPS)).toBe('ng')
    expect(canonicalForm('xyz', DEFAULT_EQUIVALENCE_GROUPS)).toBe('xyz')
  })
})

describe('compareAnswer', () => {
  it('大小写/空格/连字符/全半角归一后相等', () => {
    expect(compareAnswer('  b ', 'B')).toBe(true)
    expect(compareAnswer('ＮＯＴ　ＧＩＶＥＮ', 'NOT GIVEN')).toBe(true)
    expect(compareAnswer('well known', 'well-known')).toBe(true)
  })

  it('内置等价词:T/TRUE、F/FALSE、NG/NOT GIVEN、Y/YES、N/NO', () => {
    expect(compareAnswer('T', 'TRUE')).toBe(true)
    expect(compareAnswer('TRUE', 'T')).toBe(true)
    expect(compareAnswer('NG', 'NOT GIVEN')).toBe(true)
    expect(compareAnswer('F', 'FALSE')).toBe(true)
    expect(compareAnswer('Y', 'YES')).toBe(true)
    expect(compareAnswer('N', 'NO')).toBe(true)
    expect(compareAnswer('T', 'F')).toBe(false)
  })

  it('自定义等价词组生效且可关(不传则不同)', () => {
    expect(compareAnswer('colour', 'color')).toBe(false)
    expect(compareAnswer('colour', 'color', { equivalents: ['colour=color'] })).toBe(true)
  })

  it('空答案一律判错', () => {
    expect(compareAnswer('', 'A')).toBe(false)
    expect(compareAnswer('   ', 'A')).toBe(false)
    expect(compareAnswer('A', '')).toBe(false)
  })

  it('选择题单字母与填空题整串', () => {
    expect(compareAnswer('c', 'C')).toBe(true)
    expect(compareAnswer('the sun', 'the-sun')).toBe(true)
    expect(compareAnswer('the sun', 'sun')).toBe(false)
  })
})

describe('tidyRecognized', () => {
  it('折叠空白与换行', () => {
    expect(tidyRecognized('  B \n')).toBe('B')
    expect(tidyRecognized('the\n  sun')).toBe('the sun')
  })
})