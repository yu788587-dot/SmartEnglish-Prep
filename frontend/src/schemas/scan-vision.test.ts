import { describe, expect, it } from 'vitest'
import { normalizeHeadword, normalizePageEntries, scanPageSchema, type ScanEntry } from './scan-vision'

function entry(overrides: Partial<ScanEntry> & { word: string }): ScanEntry {
  return {
    senses: [{ pos: 'n.', meaningZh: '评论' }],
    confidence: 'high',
    ...overrides,
  }
}

describe('scanPageSchema', () => {
  it('合法词条通过', () => {
    expect(
      scanPageSchema.safeParse({ entries: [entry({ word: 'comment', phonetic: '/ˈkɒment/' })] }).success,
    ).toBe(true)
  })

  it('senses 为空 / 超长 word 被拒绝', () => {
    expect(scanPageSchema.safeParse({ entries: [{ word: 'x', senses: [], confidence: 'high' }] }).success).toBe(false)
    expect(scanPageSchema.safeParse({ entries: [entry({ word: 'a'.repeat(61) })] }).success).toBe(false)
  })

  it('超过 40 条的整页被拒绝', () => {
    expect(scanPageSchema.safeParse({ entries: Array.from({ length: 41 }, () => entry({ word: 'w' })) }).success).toBe(
      false,
    )
  })
})

describe('normalizeHeadword', () => {
  it('只留字母/连字符/斜杠,剥上标序号', () => {
    expect(normalizeHeadword('1comment²')).toBe('comment')
    expect(normalizeHeadword('mobilize/-ise')).toBe('mobilize/-ise')
    expect(normalizeHeadword(' word ')).toBe('word')
    expect(normalizeHeadword('评论')).toBe('')
    // 残留单字母不在此拦截(纯字符过滤),由预筛的 too-short 规则兜住
    expect(normalizeHeadword('评论 n.')).toBe('n')
  })

  it('连压缩为单连字符', () => {
    expect(normalizeHeadword('well--known')).toBe('well-known')
  })
})

describe('normalizePageEntries', () => {
  it('去控制字符 + 剥音标斜杠', () => {
    const [out] = normalizePageEntries([
      entry({ word: 'com\u0000ment ', phonetic: '/ˈkɒment/', senses: [{ pos: ' n. ', meaningZh: ' 评论\u200b ' }] }),
    ])
    expect(out.word).toBe('com\u0000ment'.replace('\u0000', ''))
    expect(out.phonetic).toBe('ˈkɒment')
    expect(out.senses[0].meaningZh).toBe('评论')
  })

  it('清洗后 word / senses 为空的整条丢弃', () => {
    expect(normalizePageEntries([entry({ word: '123' })])).toEqual([])
    expect(
      normalizePageEntries([entry({ word: 'ok', senses: [{ pos: '', meaningZh: '' }] })]),
    ).toEqual([])
  })

  it('按 normalizeWord 去重并合并义项(≤5)', () => {
    const out = normalizePageEntries([
      entry({ word: 'Comment', senses: [{ pos: 'n.', meaningZh: '评论' }, { pos: 'vt.', meaningZh: '评论' }] }),
      entry({ word: 'comment', senses: [{ pos: 'n.', meaningZh: '评论' }, { pos: 'vi.', meaningZh: '写评论' }] }),
    ])
    expect(out).toHaveLength(1)
    expect(out[0].word).toBe('Comment') // 先到先得,不改写用户可见原文
    expect(out[0].senses).toHaveLength(3)
  })

  it('义项超过 5 条截断', () => {
    const out = normalizePageEntries([
      entry({
        word: 'set',
        senses: Array.from({ length: 8 }, (_, i) => ({ pos: 'n.', meaningZh: `义${i}` })),
      }),
    ])
    expect(out[0].senses).toHaveLength(5)
  })
})
