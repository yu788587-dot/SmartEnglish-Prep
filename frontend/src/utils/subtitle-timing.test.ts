import { describe, it, expect } from 'vitest'
import { estimateWordTimings, activeWordCount, splitTokens } from './subtitle-timing'

describe('estimateWordTimings', () => {
  it('按词长比例分配英文句', () => {
    const result = estimateWordTimings({ start: 0, end: 4, text: 'Hello world' })
    expect(result).not.toBeNull()
    expect(result!.length).toBe(2)
    // Hello = 5 chars, world = 5 chars → equal split
    expect(result![0].word).toBe('Hello')
    expect(result![0].start).toBe(0)
    expect(result![0].end).toBeCloseTo(2, 5)
    expect(result![1].word).toBe('world')
    expect(result![1].start).toBeCloseTo(2, 5)
    expect(result![1].end).toBeCloseTo(4, 5)
  })

  it('短词占比小、长词占比大', () => {
    const result = estimateWordTimings({ start: 0, end: 9, text: 'I love vocabulary' })
    expect(result).not.toBeNull()
    expect(result!.length).toBe(3)
    // I=1, love=4, vocabulary=10 → total=15
    // I gets 9*(1/15)=0.6s, love gets 9*(4/15)=2.4s, vocabulary gets 9*(10/15)=6s
    expect(result![0].end).toBeCloseTo(0.6, 5)
    expect(result![1].end).toBeCloseTo(3.0, 5)
    expect(result![2].end).toBeCloseTo(9.0, 5)
  })

  it('单字句返回一个跨满全长的窗口', () => {
    const result = estimateWordTimings({ start: 5, end: 8, text: 'Yes' })
    expect(result).not.toBeNull()
    expect(result!.length).toBe(1)
    expect(result![0].word).toBe('Yes')
    expect(result![0].start).toBe(5)
    expect(result![0].end).toBe(8)
  })

  it('start 为 null 时返回 null', () => {
    expect(estimateWordTimings({ start: null, end: 4, text: 'Hello' })).toBeNull()
  })

  it('end 为 null 时返回 null', () => {
    expect(estimateWordTimings({ start: 0, end: null, text: 'Hello' })).toBeNull()
  })

  it('时长 <= 0 时返回 null', () => {
    expect(estimateWordTimings({ start: 3, end: 3, text: 'Hello' })).toBeNull()
    expect(estimateWordTimings({ start: 5, end: 3, text: 'Hello' })).toBeNull()
  })

  it('空文本返回 null', () => {
    expect(estimateWordTimings({ start: 0, end: 4, text: '' })).toBeNull()
    expect(estimateWordTimings({ start: 0, end: 4, text: '   ' })).toBeNull()
  })

  it('CJK 文本逐字拆分', () => {
    const result = estimateWordTimings({ start: 0, end: 3, text: '你好世界' })
    expect(result).not.toBeNull()
    expect(result!.length).toBe(4)
    expect(result![0].word).toBe('你')
    expect(result![1].word).toBe('好')
    // 每字 3/4 = 0.75s
    expect(result![0].end).toBeCloseTo(0.75, 5)
    expect(result![1].end).toBeCloseTo(1.5, 5)
    expect(result![3].end).toBeCloseTo(3.0, 5)
  })

  it('时间窗口连续且覆盖整个句子', () => {
    const result = estimateWordTimings({ start: 10, end: 20, text: 'one two three' })
    expect(result).not.toBeNull()
    // 第一个词的 start = 句子 start
    expect(result![0].start).toBe(10)
    // 最后一个词的 end = 句子 end
    expect(result![result!.length - 1].end).toBeCloseTo(20, 5)
    // 相邻词的时间窗口首尾相连
    for (let i = 0; i < result!.length - 1; i++) {
      expect(result![i].end).toBeCloseTo(result![i + 1].start, 5)
    }
  })
})

describe('activeWordCount', () => {
  const timings = [
    { word: 'a', start: 0, end: 1 },
    { word: 'b', start: 1, end: 2 },
    { word: 'c', start: 2, end: 3 },
  ]

  it('时间在第一个词之前 → 0', () => {
    expect(activeWordCount(timings, -1)).toBe(0)
    expect(activeWordCount(timings, 0)).toBe(1) // exactly at start → counted
  })

  it('时间在中间 → 部分高亮', () => {
    expect(activeWordCount(timings, 0.5)).toBe(1)
    expect(activeWordCount(timings, 1.5)).toBe(2)
    expect(activeWordCount(timings, 2.5)).toBe(3)
  })

  it('时间超过最后一个词 → 全部高亮', () => {
    expect(activeWordCount(timings, 3)).toBe(3)
    expect(activeWordCount(timings, 100)).toBe(3)
  })

  it('空数组 → 0', () => {
    expect(activeWordCount([], 5)).toBe(0)
  })
})

describe('splitTokens', () => {
  it('英文按空白拆词', () => {
    expect(splitTokens('Hello world')).toEqual(['Hello', 'world'])
    expect(splitTokens('  one   two  ')).toEqual(['one', 'two'])
  })

  it('空字符串返回空数组', () => {
    expect(splitTokens('')).toEqual([])
    expect(splitTokens('   ')).toEqual([])
  })

  it('CJK 逐字拆分', () => {
    expect(splitTokens('你好世界')).toEqual(['你', '好', '世', '界'])
  })

  it('标点不参与拆分', () => {
    const tokens = splitTokens('Hello, world!')
    expect(tokens).toEqual(['Hello', 'world'])
  })
})
