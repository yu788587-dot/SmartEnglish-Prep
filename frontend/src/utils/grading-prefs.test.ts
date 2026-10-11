import { describe, expect, it } from 'vitest'
import {
  clampGradingPrefs,
  DEFAULT_GRADING_PREFS,
  parseGradingPrefs,
} from './grading-prefs'

describe('clampGradingPrefs', () => {
  it('缺省/非法值回退默认(云端默认关)', () => {
    expect(clampGradingPrefs(null)).toEqual(DEFAULT_GRADING_PREFS)
    expect(clampGradingPrefs({ cloudEnabled: 'yes' as unknown as boolean }).cloudEnabled).toBe(false)
  })

  it('visionModel 去空白、限长', () => {
    expect(clampGradingPrefs({ visionModel: '  gpt-4o-mini  ' }).visionModel).toBe('gpt-4o-mini')
    expect(clampGradingPrefs({ visionModel: 'x'.repeat(500) }).visionModel).toHaveLength(120)
  })

  it('equivalents 过滤空项、限 50 条、逐条 trim', () => {
    const prefs = clampGradingPrefs({
      equivalents: [' T=TRUE ', '', '  ', 'colour=color', ...Array.from({ length: 60 }, (_, i) => `x${i}=y${i}`)],
    })
    expect(prefs.equivalents).toHaveLength(50)
    expect(prefs.equivalents[0]).toBe('T=TRUE')
    expect(prefs.equivalents[1]).toBe('colour=color')
  })

  it('非数组 equivalents 回退空数组', () => {
    expect(clampGradingPrefs({ equivalents: 'T=TRUE' as unknown as string[] }).equivalents).toEqual([])
  })
})

describe('parseGradingPrefs', () => {
  it('空值与损坏 JSON 回退默认', () => {
    expect(parseGradingPrefs(null)).toEqual(DEFAULT_GRADING_PREFS)
    expect(parseGradingPrefs('{invalid')).toEqual(DEFAULT_GRADING_PREFS)
  })

  it('合法 JSON 解析并收敛', () => {
    const prefs = parseGradingPrefs(
      JSON.stringify({ cloudEnabled: true, visionModel: ' qwen-vl-max ', equivalents: ['T=TRUE'] }),
    )
    expect(prefs).toEqual({ cloudEnabled: true, visionModel: 'qwen-vl-max', equivalents: ['T=TRUE'] })
  })
})