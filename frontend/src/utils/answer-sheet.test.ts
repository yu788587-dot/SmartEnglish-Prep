import { describe, expect, it } from 'vitest'
import {
  answerSheetForBackup,
  parseAnswersFromPages,
  parseAnswerItems,
  pickDefaultSheet,
  toAnswerItems,
  toHalfWidth,
} from './answer-sheet'
import type { AnswerSheet } from '@/db/types'

describe('toHalfWidth', () => {
  it('全角数字/字母/标点归一为半角', () => {
    expect(toHalfWidth('１．Ｂ')).toBe('1.B')
    expect(toHalfWidth('ＡＢＣ:１２３')).toBe('ABC:123')
  })

  it('全角空格归一', () => {
    expect(toHalfWidth('1\u3000B')).toBe('1 B')
  })
})

describe('parseAnswerItems', () => {
  it('题号 + 单字母(常见选择题答案)', () => {
    expect(parseAnswerItems('1. B')).toEqual([{ number: '1', answer: 'B', kind: 'mcq' }])
    expect(parseAnswerItems('2、C')[0]).toEqual({ number: '2', answer: 'C', kind: 'mcq' })
    expect(parseAnswerItems('3) A')[0]).toEqual({ number: '3', answer: 'A', kind: 'mcq' })
  })

  it('TRUE / FALSE / NOT GIVEN 推断为 tfng', () => {
    expect(parseAnswerItems('4. TRUE')[0].kind).toBe('tfng')
    expect(parseAnswerItems('5、not given')[0]).toEqual({
      number: '5',
      answer: 'not given',
      kind: 'tfng',
    })
  })

  it('剥离「答案 / Answer」标签', () => {
    expect(parseAnswerItems('3) 答案:C')[0].answer).toBe('C')
    expect(parseAnswerItems('6. Answer: D')[0].answer).toBe('D')
  })

  it('「第 N 题」写法', () => {
    expect(parseAnswerItems('第 7 题 D')[0]).toEqual({ number: '7', answer: 'D', kind: 'mcq' })
  })

  it('区间写法展开为逐题', () => {
    const items = parseAnswerItems('1-5 BCDAB')
    expect(items.map((i) => `${i.number}${i.answer}`)).toEqual(['1B', '2C', '3D', '4A', '5B'])
    expect(parseAnswerItems('6—8 ABC').map((i) => i.number)).toEqual(['6', '7', '8'])
  })

  it('区间字母数与范围不一致时不展开,按单行兜底', () => {
    const items = parseAnswerItems('1-3 XY')
    expect(items.length).toBe(1)
    expect(items[0].number).toBe('1')
    expect(items[0].answer).toBe('3 XY')
  })

  it('全角输入可解析', () => {
    expect(parseAnswerItems('１．Ｂ')[0]).toEqual({ number: '1', answer: 'B', kind: 'mcq' })
  })

  it('非答案行(标题/空行/无题号)被忽略', () => {
    const items = parseAnswerItems('参考答案\n\n答案:B\n词汇表\n1. C')
    expect(items).toEqual([{ number: '1', answer: 'C', kind: 'mcq' }])
  })

  it('多行混合解析', () => {
    const items = parseAnswerItems('1. A\n2. TRUE\n9-10 CD')
    expect(items.map((i) => i.number)).toEqual(['1', '2', '9', '10'])
  })

  it('长答案(填空/简答)保留原文', () => {
    expect(parseAnswerItems('11. the environment')[0].answer).toBe('the environment')
  })
})

describe('parseAnswersFromPages', () => {
  it('跨页按题号去重(先到先得)', () => {
    const items = parseAnswersFromPages(['1. A\n2. B', '2. C\n3. D'])
    expect(items.map((i) => `${i.number}${i.answer}`)).toEqual(['1A', '2B', '3D'])
  })

  it('同一页重复题号也只保留一条', () => {
    const items = parseAnswersFromPages(['1. A\n1. B'])
    expect(items.length).toBe(1)
    expect(items[0].answer).toBe('A')
  })

  it('空输入返回空数组', () => {
    expect(parseAnswersFromPages([])).toEqual([])
    expect(parseAnswersFromPages(['', '  \n '])).toEqual([])
  })
})

describe('toAnswerItems', () => {
  it('按序分配 id,保留题号/答案/题型', () => {
    let n = 0
    const items = toAnswerItems(
      [
        { number: '1', answer: 'A', kind: 'mcq' },
        { number: '2', answer: 'TRUE', kind: 'tfng' },
      ],
      () => `id-${++n}`,
    )
    expect(items).toEqual([
      { id: 'id-1', number: '1', answer: 'A', kind: 'mcq' },
      { id: 'id-2', number: '2', answer: 'TRUE', kind: 'tfng' },
    ])
  })
})

function makeSheet(over: Partial<AnswerSheet> = {}): AnswerSheet {
  return {
    id: 'a1',
    userId: 'local',
    title: '答案 A',
    examType: 'cet6',
    source: 'scan',
    createdAt: '2026-10-11T00:00:00.000Z',
    pages: [],
    items: [],
    ...over,
  }
}

describe('pickDefaultSheet', () => {
  it('优先取标记了 isDefault 的一份', () => {
    const older = makeSheet({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z', isDefault: true })
    const newer = makeSheet({ id: 'new', createdAt: '2026-10-01T00:00:00.000Z' })
    expect(pickDefaultSheet([newer, older])?.id).toBe('old')
  })

  it('未标记时取最新(createdAt 倒序)', () => {
    const older = makeSheet({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z' })
    const newer = makeSheet({ id: 'new', createdAt: '2026-10-01T00:00:00.000Z' })
    expect(pickDefaultSheet([older, newer])?.id).toBe('new')
  })

  it('空集合返回 undefined', () => {
    expect(pickDefaultSheet([])).toBeUndefined()
  })
})

describe('answerSheetForBackup', () => {
  it('剥离页图片 Blob,保留页结构与条目', () => {
    const sheet = makeSheet({
      paperId: 'p1',
      pages: [
        { index: 0, imageBlob: new Blob(['x']), blocks: [{ kind: 'passage', text: '1. A' }] },
        { index: 1, blocks: [{ kind: 'passage', text: '2. B' }] },
      ],
      items: [{ id: 'i1', number: '1', answer: 'A', kind: 'mcq' }],
    })
    const out = answerSheetForBackup(sheet)
    expect(out.pages.length).toBe(2)
    expect(out.pages[0].imageBlob).toBeUndefined()
    expect(out.pages[0].blocks[0].text).toBe('1. A')
    expect(out.pages[1].imageBlob).toBeUndefined()
    expect(out.items).toEqual(sheet.items)
    expect(out.paperId).toBe('p1')
  })

  it('剥离后 JSON 序列化不含 Blob 残渣', () => {
    const sheet = makeSheet({
      pages: [{ index: 0, imageBlob: new Blob(['x']), blocks: [] }],
    })
    const json = JSON.stringify(answerSheetForBackup(sheet))
    expect(json).not.toContain('"imageBlob"')
  })
})