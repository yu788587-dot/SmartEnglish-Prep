import { describe, it, expect } from 'vitest'
import { mixToMono, planWindows, resampleLinear } from './audio'

describe('mixToMono', () => {
  it('双声道取均值', () => {
    const out = mixToMono([new Float32Array([1, 0]), new Float32Array([0, 1])], 2)
    expect(Array.from(out)).toEqual([0.5, 0.5])
  })

  it('单声道原样返回', () => {
    const mono = new Float32Array([0.1, 0.2])
    expect(mixToMono([mono], 2)).toBe(mono)
  })

  it('空声道返回空数组', () => {
    expect(mixToMono([], 10).length).toBe(0)
  })
})

describe('resampleLinear', () => {
  it('同采样率原样返回', () => {
    const input = new Float32Array([1, 2, 3])
    expect(resampleLinear(input, 16000, 16000)).toBe(input)
  })

  it('2:1 下采样取等距样点', () => {
    const out = resampleLinear(new Float32Array([0, 1, 2, 3]), 32000, 16000)
    expect(out.length).toBe(2)
    expect(Array.from(out)).toEqual([0, 2])
  })

  it('1:2 上采样做线性插值', () => {
    const out = resampleLinear(new Float32Array([0, 1]), 8000, 16000)
    expect(Array.from(out)).toEqual([0, 0.5, 1, 1])
  })

  it('空输入返回空数组', () => {
    expect(resampleLinear(new Float32Array(0), 44100, 16000).length).toBe(0)
  })
})

describe('planWindows', () => {
  it('空音频无窗口', () => {
    expect(planWindows(0)).toEqual([])
  })

  it('短于单窗时长:单窗口', () => {
    expect(planWindows(20)).toEqual([{ startS: 0, endS: 20 }])
    expect(planWindows(30)).toEqual([{ startS: 0, endS: 30 }])
  })

  it('60s:30s 窗 / 2s 重叠(步长 28s),末窗收口', () => {
    expect(planWindows(60)).toEqual([
      { startS: 0, endS: 30 },
      { startS: 28, endS: 58 },
      { startS: 56, endS: 60 },
    ])
  })

  it('相邻窗重叠恰为 2s', () => {
    const windows = planWindows(120)
    for (let i = 1; i < windows.length; i += 1) {
      expect(windows[i - 1].endS - windows[i].startS).toBeCloseTo(2, 5)
    }
  })
})