import { describe, it, expect } from 'vitest'
import {
  estimateTokens,
  estimateMessagesTokens,
  fitMessages,
  compressDropped,
  buildBudgetedMessages,
} from './context-budget'

describe('estimateTokens', () => {
  it('CJK ≈ 1 token/字', () => {
    expect(estimateTokens('你好世界')).toBe(4)
  })

  it('拉丁 ≈ 1 token/4 字符', () => {
    expect(estimateTokens('abcdefgh')).toBe(2) // 8 chars / 4
    expect(estimateTokens('abc')).toBe(1)
  })

  it('混合按类累计', () => {
    // 你好(2) + ' ab'(3 → ceil(3/4)=1)
    expect(estimateTokens('你好 ab')).toBe(3)
  })

  it('空串为 0', () => {
    expect(estimateTokens('')).toBe(0)
  })
})

describe('estimateMessagesTokens', () => {
  it('每条加 4 开销', () => {
    const msgs = [
      { role: 'user' as const, content: 'abcdefgh' }, // 2 + 4
      { role: 'assistant' as const, content: '你好' }, // 2 + 4
    ]
    expect(estimateMessagesTokens(msgs)).toBe(12)
  })

  it('空数组为 0', () => {
    expect(estimateMessagesTokens([])).toBe(0)
  })
})

describe('fitMessages', () => {
  const mk = (content: string) => ({ role: 'user' as const, content })

  it('预算内全部保留', () => {
    const msgs = [mk('abcd'), mk('efgh')]
    const { kept, dropped } = fitMessages(msgs, 100)
    expect(kept).toEqual(msgs)
    expect(dropped).toEqual([])
  })

  it('预算外裁旧保新', () => {
    const msgs = [mk('a'.repeat(100)), mk('b'.repeat(100)), mk('new'), mk('newest')]
    const { kept, dropped } = fitMessages(msgs, 40)
    expect(kept[kept.length - 1].content).toBe('newest')
    expect(kept.length).toBeGreaterThanOrEqual(2)
    expect(dropped[0].content.startsWith('aaa')).toBe(true)
    // kept + dropped = 原始集合
    expect(kept.length + dropped.length).toBe(msgs.length)
  })

  it('至少保底 2 条(即使超预算)', () => {
    const msgs = [mk('x'.repeat(500)), mk('y'.repeat(500))]
    const { kept } = fitMessages(msgs, 10)
    expect(kept.length).toBe(2)
    expect(kept[1].content.startsWith('yyy')).toBe(true)
  })

  it('空数组不崩溃', () => {
    const { kept, dropped } = fitMessages([], 100)
    expect(kept).toEqual([])
    expect(dropped).toEqual([])
  })
})

describe('compressDropped', () => {
  it('拼接角色前缀摘要', () => {
    const summary = compressDropped([
      { role: 'user', content: 'what is tense' },
      { role: 'assistant', content: 'Tense is a grammatical category.' },
    ])
    expect(summary).toContain('【早期对话摘要】')
    expect(summary).toContain('用户: what is tense')
    expect(summary).toContain('助手: Tense is a grammatical category.')
  })

  it('超长消息截断到 120 字符加省略号', () => {
    const summary = compressDropped([{ role: 'user', content: 'z'.repeat(300) }])
    expect(summary).toContain('…')
    const line = summary.split('\n').find((l) => l.startsWith('用户'))!
    expect(line.length).toBeLessThan(140)
  })

  it('最多 8 条', () => {
    const dropped = Array.from({ length: 12 }, (_, i) => ({
      role: 'user' as const,
      content: `msg ${i}`,
    }))
    const summary = compressDropped(dropped)
    const lines = summary.split('\n').filter((l) => l.startsWith('用户'))
    expect(lines.length).toBe(8)
  })

  it('空数组返回空串', () => {
    expect(compressDropped([])).toBe('')
  })
})

describe('buildBudgetedMessages', () => {
  it('system 在首,超预算时插入摘要', () => {
    const history = [
      { role: 'user' as const, content: 'a'.repeat(200) },
      { role: 'assistant' as const, content: 'b'.repeat(200) },
      { role: 'user' as const, content: 'current question' },
    ]
    const out = buildBudgetedMessages('You are a tutor.', history, 60)
    expect(out[0].role).toBe('system')
    expect(out[0].content).toBe('You are a tutor.')
    // 摘要存在(旧消息被裁)
    const hasSummary = out.some((m) => m.content.includes('【早期对话摘要】'))
    expect(hasSummary).toBe(true)
    // 最后一条是当前问题
    expect(out[out.length - 1].content).toBe('current question')
  })

  it('预算充足时不加摘要', () => {
    const history = [
      { role: 'user' as const, content: 'hi' },
      { role: 'assistant' as const, content: 'hello' },
    ]
    const out = buildBudgetedMessages('sys', history, 10000)
    expect(out.length).toBe(3)
    expect(out.some((m) => m.content.includes('【早期对话摘要】'))).toBe(false)
  })
})
