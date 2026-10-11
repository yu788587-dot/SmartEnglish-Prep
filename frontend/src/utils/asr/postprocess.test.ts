import { describe, it, expect } from 'vitest'
import {
  fillMissingTimestamps,
  isNoiseSegment,
  mergeWindowSegments,
  normalizeAsrText,
  toCues,
} from './postprocess'

describe('normalizeAsrText', () => {
  it('折叠空白并清理标点前空格', () => {
    expect(normalizeAsrText('  Hello   world ,  OK  ')).toBe('Hello world, OK')
  })

  it('保留数字与连字符形态', () => {
    expect(normalizeAsrText('It’s 2026-10-11, well-known')).toBe('It’s 2026-10-11, well-known')
  })
})

describe('isNoiseSegment', () => {
  it('括号/方括号标注与纯符号视为噪声', () => {
    expect(isNoiseSegment('[BLANK_AUDIO]')).toBe(true)
    expect(isNoiseSegment('(music)')).toBe(true)
    expect(isNoiseSegment('♪♪')).toBe(true)
    expect(isNoiseSegment('...')).toBe(true)
    expect(isNoiseSegment('')).toBe(true)
  })

  it('正常文本与纯数字不是噪声', () => {
    expect(isNoiseSegment('Hello')).toBe(false)
    expect(isNoiseSegment('2026')).toBe(false)
  })
})

describe('fillMissingTimestamps', () => {
  it('已知时间戳换算为全局秒并钳制到窗口', () => {
    const out = fillMissingTimestamps(
      [
        { timestamp: [0, 2], text: ' a ' },
        { timestamp: [28, 35], text: 'b' },
      ],
      10,
      40,
    )
    expect(out).toEqual([
      { start: 10, end: 12, text: 'a' },
      { start: 38, end: 40, text: 'b' },
    ])
  })

  it('null 时间戳在前后边界间按长度比例分配', () => {
    const out = fillMissingTimestamps(
      [
        { timestamp: null, text: 'one two' },
        { timestamp: [5, 8], text: 'three' },
      ],
      10,
      40,
    )
    expect(out[0].start).toBe(10)
    expect(out[0].end).toBeCloseTo(15, 5)
    expect(out[1]).toEqual({ start: 15, end: 18, text: 'three' })
  })

  it('丢弃空文本段', () => {
    const out = fillMissingTimestamps(
      [
        { timestamp: [0, 1], text: '   ' },
        { timestamp: [1, 2], text: 'ok' },
      ],
      0,
      30,
    )
    expect(out).toEqual([{ start: 1, end: 2, text: 'ok' }])
  })
})

describe('mergeWindowSegments', () => {
  it('丢弃完全落在重叠区内的上一窗重复段', () => {
    const out = mergeWindowSegments([
      { startS: 0, segments: [{ start: 0, end: 5, text: 'A' }] },
      {
        startS: 28,
        segments: [
          { start: 28.4, end: 29.8, text: 'covered' },
          { start: 29.5, end: 31, text: 'B' },
        ],
      },
    ])
    expect(out.map((s) => s.text)).toEqual(['A', 'B'])
  })

  it('相邻重复文本去重、重叠段裁剪起点', () => {
    const out = mergeWindowSegments([
      {
        startS: 0,
        segments: [
          { start: 20, end: 29, text: 'Hello world' },
          { start: 29, end: 30, text: 'tail' },
        ],
      },
      {
        startS: 28,
        segments: [
          { start: 29, end: 31.5, text: 'Hello world' },
          { start: 29.5, end: 32, text: 'next' },
        ],
      },
    ])
    const texts = out.map((s) => s.text)
    expect(texts).toEqual(['Hello world', 'tail', 'next'])
    expect(out[2].start).toBeCloseTo(30, 5)
  })

  it('裁剪后不足 0.2s 的碎段丢弃', () => {
    const out = mergeWindowSegments([
      { startS: 0, segments: [{ start: 0, end: 10, text: 'A' }] },
      { startS: 8, segments: [{ start: 9.9, end: 10.15, text: 'B' }] },
    ])
    expect(out.map((s) => s.text)).toEqual(['A'])
  })
})

describe('toCues', () => {
  it('过滤噪声、排序、限制在音频时长内', () => {
    const cues = toCues(
      [
        { start: 3, end: 5, text: '(music)' },
        { start: 5, end: 8, text: ' Second line. ' },
        { start: 1, end: 2, text: 'first line' },
      ],
      60,
    )
    expect(cues.map((c) => c.text)).toEqual(['first line', 'Second line.'])
    expect(cues[0].start).toBe(1)
  })

  it('超出时长的段被收口,且保证 end > start', () => {
    const cues = toCues([{ start: 58, end: 59.8, text: 'late'}], 59)
    expect(cues[0].start).toBe(58)
    expect(cues[0].end).toBe(59)
  })
})