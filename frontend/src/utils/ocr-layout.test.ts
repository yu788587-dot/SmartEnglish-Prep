import { describe, it, expect } from 'vitest'
import {
  extractHeadwords,
  findColumnSplit,
  reorderForReading,
  type LayoutBox,
  type LayoutLine,
} from './ocr-layout'

const PAGE_W = 1000

function box(x0: number, y0: number, x1: number, y1: number): LayoutBox {
  return { x0, y0, x1, y1 }
}

/** 双栏页:左栏 x 50–480、右栏 x 560–990,两栏各 4 行且 y 完全重叠 */
function twoColumnPage(): LayoutLine[] {
  const out: LayoutLine[] = []
  for (const y of [100, 140, 180, 220]) {
    out.push({ text: `L${y}`, bbox: box(50, y, 480, y + 20), confidence: 90 })
    out.push({ text: `R${y}`, bbox: box(560, y, 990, y + 20), confidence: 90 })
  }
  return out
}

describe('findColumnSplit', () => {
  it('双栏页能找到装订缝(落在两栏水平间隙内)', () => {
    const split = findColumnSplit(twoColumnPage(), PAGE_W)
    expect(split).not.toBeNull()
    expect(split as number).toBeGreaterThanOrEqual(480)
    expect(split as number).toBeLessThanOrEqual(560)
  })

  it('单栏页返回 null(不改动引擎阅读序)', () => {
    const single: LayoutLine[] = [100, 140, 180, 220, 260, 300].map((y) => ({
      text: `L${y}`,
      bbox: box(50, y, 480, y + 20),
      confidence: 90,
    }))
    expect(findColumnSplit(single, PAGE_W)).toBeNull()
  })

  it('行数太少不下结论', () => {
    expect(findColumnSplit(twoColumnPage().slice(0, 4), PAGE_W)).toBeNull()
  })

  it('两栏竖直范围几乎不重叠(上下两块)不算双栏', () => {
    const blocks: LayoutLine[] = [
      ...[100, 130, 160].map((y) => ({ text: `a${y}`, bbox: box(50, y, 480, y + 20), confidence: 90 })),
      ...[900, 930, 960].map((y) => ({ text: `b${y}`, bbox: box(560, y, 990, y + 20), confidence: 90 })),
    ]
    expect(findColumnSplit(blocks, PAGE_W)).toBeNull()
  })

  it('x 分组但水平没有分隔(跨栏长行)不算双栏', () => {
    const wide: LayoutLine[] = [100, 140, 180].flatMap((y) => [
      { text: `a${y}`, bbox: box(50, y, 900, y + 20), confidence: 90 },
      { text: `b${y}`, bbox: box(360, y + 40, 940, y + 60), confidence: 90 },
    ])
    expect(findColumnSplit(wide, PAGE_W)).toBeNull()
  })
})

describe('reorderForReading', () => {
  it('双栏:先左栏后右栏,栏内按 y 自上而下', () => {
    const lines = twoColumnPage()
    const ordered = reorderForReading(lines, PAGE_W).map((l) => l.text)
    expect(ordered).toEqual(['L100', 'L140', 'L180', 'L220', 'R100', 'R140', 'R180', 'R220'])
  })

  it('单栏:原样返回(不做 y 排序,保留引擎顺序)', () => {
    const lines: LayoutLine[] = [
      { text: 'second', bbox: box(50, 200, 480, 220), confidence: 90 },
      { text: 'first', bbox: box(50, 100, 480, 120), confidence: 90 },
      { text: 'third', bbox: box(50, 300, 480, 320), confidence: 90 },
    ]
    expect(reorderForReading(lines, PAGE_W).map((l) => l.text)).toEqual([
      'second',
      'first',
      'third',
    ])
  })
})

describe('extractHeadwords', () => {
  const page: LayoutLine[] = [
    { text: 'motion /ˈməʊʃn/', bbox: box(50, 100, 480, 130), confidence: 88 },
    { text: 'n. 运动,移动', bbox: box(140, 140, 480, 160), confidence: 80 },
    { text: 'vt. 促进,宣传', bbox: box(140, 180, 480, 200), confidence: 80 },
    { text: 'a. 偏远的', bbox: box(140, 220, 480, 240), confidence: 80 },
    { text: '3) 词根 mot', bbox: box(50, 260, 480, 290), confidence: 70 },
    { text: 'ab', bbox: box(50, 300, 480, 330), confidence: 70 },
  ]

  it('只认「行首 + 明显大字号」的词,正文与题号行被排除', () => {
    const found = extractHeadwords(page, { pageWidth: PAGE_W })
    expect(found.map((h) => h.normalized)).toEqual(['motion'])
    expect(found[0].heightRatio).toBeCloseTo(1.2, 3)
  })

  it('词表命中加分(isKnown 参与打分,不做硬门控)', () => {
    const known = extractHeadwords(page, { pageWidth: PAGE_W, isKnown: () => true })
    const unknown = extractHeadwords(page, { pageWidth: PAGE_W })
    expect(known[0].score - unknown[0].score).toBeCloseTo(0.2, 6)
  })

  it('同一归一化词只报一次(保留首个)', () => {
    const dup: LayoutLine[] = [
      { text: 'remote', bbox: box(50, 100, 480, 130), confidence: 88 },
      { text: 'Remote', bbox: box(50, 200, 480, 230), confidence: 88 },
      { text: 'body one', bbox: box(140, 260, 480, 280), confidence: 80 },
      { text: 'body two', bbox: box(140, 300, 480, 320), confidence: 80 },
      { text: 'body three', bbox: box(140, 340, 480, 360), confidence: 80 },
    ]
    expect(extractHeadwords(dup, { pageWidth: PAGE_W }).map((h) => h.normalized)).toEqual(['remote'])
  })

  it('行数太少或全部同高时给空结果', () => {
    expect(extractHeadwords(page.slice(0, 2), { pageWidth: PAGE_W })).toEqual([])
    const flat: LayoutLine[] = [100, 140, 180, 220].map((y) => ({
      text: `word${y}`,
      bbox: box(50, y, 480, y + 20),
      confidence: 90,
    }))
    expect(extractHeadwords(flat, { pageWidth: PAGE_W })).toEqual([])
  })
})
