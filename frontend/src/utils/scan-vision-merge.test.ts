import { describe, expect, it } from 'vitest'
import { prescreenEntries, suspectHeadword, type PrescreenedEntry } from './scan-vision-merge'
import type { ScanEntry } from '@/schemas/scan-vision'

function entry(overrides: Partial<ScanEntry> & { word: string }): ScanEntry {
  return {
    senses: [{ pos: 'n.', meaningZh: '评论' }],
    confidence: 'high',
    ...overrides,
  }
}

describe('suspectHeadword(水印/页码/品牌)', () => {
  it('命中品牌与页码', () => {
    expect(suspectHeadword('OPPO')).toBe(true)
    expect(suspectHeadword('19')).toBe(true)
    expect(suspectHeadword('MI 10')).toBe(true)
  })

  it('正常词头不误伤(罗马数字分支已删,防 civil/did 误伤)', () => {
    expect(suspectHeadword('comment')).toBe(false)
    expect(suspectHeadword('civil')).toBe(false)
    expect(suspectHeadword('go')).toBe(false) // 长度由 too-short 规则管,不算 suspect
    expect(suspectHeadword('iv')).toBe(false)
  })
})

describe('prescreenEntries(默认勾选规则)', () => {
  const existing = [{ word: 'comment' }]

  it('high/medium 且新词默认勾选', () => {
    const out = prescreenEntries(
      [
        [
          entry({ word: 'derive' }),
          entry({ word: 'expand', confidence: 'medium' }),
        ],
      ],
      existing,
    )
    expect(out.map((e) => e.checked)).toEqual([true, true])
  })

  it('已存在同名词默认不勾,标记 exists', () => {
    const out = prescreenEntries([[entry({ word: 'Comment' })]], existing)
    expect(out[0]).toMatchObject<Partial<PrescreenedEntry>>({ exists: true, checked: false, reason: 'exists' })
  })

  it('low 置信默认不勾', () => {
    const out = prescreenEntries([[entry({ word: 'fresh', confidence: 'low' })]], existing)
    expect(out[0]).toMatchObject({ checked: false, reason: 'low-confidence' })
  })

  it('归一后长度 < 3 默认不勾', () => {
    const out = prescreenEntries([[entry({ word: 'go' })]], existing)
    expect(out[0]).toMatchObject({ checked: false, reason: 'too-short' })
  })

  it('水印/品牌默认不勾', () => {
    const out = prescreenEntries([[entry({ word: 'OPPO', senses: [{ pos: 'n.', meaningZh: '误识别' }] })]], existing)
    expect(out[0]).toMatchObject({ checked: false, reason: 'suspect' })
  })

  it('跨页同名合并义项并记录来源页', () => {
    const out = prescreenEntries(
      [
        [entry({ word: 'comment', senses: [{ pos: 'n.', meaningZh: '评论' }] })],
        [entry({ word: 'comment', senses: [{ pos: 'n.', meaningZh: '评论' }, { pos: 'vt.', meaningZh: '评论' }] })],
      ],
      existing,
    )
    expect(out).toHaveLength(1)
    expect(out[0].entry.senses).toHaveLength(2)
    expect(out[0].mergedPages).toEqual([0, 1])
    expect(out[0].pageIndex).toBe(0)
  })

  it('失败页(undefined)被跳过', () => {
    const out = prescreenEntries([[entry({ word: 'derive' })], undefined], existing)
    expect(out).toHaveLength(1)
  })
})
