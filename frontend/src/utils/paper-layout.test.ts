import { describe, expect, it } from 'vitest'
import type { BinImage } from './image-preprocess'
import {
  clusterPassages,
  detectColumns,
  detectReadingSegments,
  detectTextLines,
} from './paper-layout'

function makePage(w: number, h: number): BinImage {
  return { w, h, data: new Uint8Array(w * h) }
}

function inkRect(img: BinImage, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) img.data[y * img.w + x] = 1
  }
}

/**
 * 在指定列区域铺若干文本行:行高 10、行距 20(≈1 倍行高的行间隙,接近真实排版)。
 * 返回下一行 y 起点。
 */
function addLines(img: BinImage, x0: number, x1: number, startY: number, count: number, pitch = 20): number {
  let y = startY
  for (let i = 0; i < count; i++) {
    inkRect(img, x0, y, x1, y + 9)
    y += pitch
  }
  return y
}

describe('detectColumns', () => {
  it('单栏页面检出 1 列', () => {
    const page = makePage(400, 600)
    addLines(page, 40, 360, 60, 12)
    const cols = detectColumns(page)
    expect(cols).toHaveLength(1)
    expect(cols[0].x0).toBeLessThan(60)
    expect(cols[0].x1).toBeGreaterThan(340)
  })

  it('双栏页面在宽沟谷处切分', () => {
    const page = makePage(400, 600)
    addLines(page, 40, 180, 60, 20)
    addLines(page, 230, 360, 60, 20)
    const cols = detectColumns(page)
    expect(cols).toHaveLength(2)
    expect(cols[0].x1).toBeLessThan(200)
    expect(cols[1].x0).toBeGreaterThan(210)
  })

  it('空白页返回空', () => {
    const page = makePage(400, 600)
    expect(detectColumns(page)).toEqual([])
  })
})

describe('detectTextLines', () => {
  it('行段检测与水平修剪', () => {
    const page = makePage(400, 600)
    addLines(page, 40, 360, 60, 3)
    const cols = detectColumns(page)
    const lines = detectTextLines(page, cols[0])
    expect(lines).toHaveLength(3)
    expect(lines[0].y0).toBe(60)
    expect(lines[1].y0).toBe(80)
    expect(lines[0].x0).toBeLessThan(50)
    expect(lines[0].x1).toBeGreaterThan(350)
  })

  it('行首缩进被修剪(单行左端点右移)', () => {
    const page = makePage(400, 600)
    inkRect(page, 40, 60, 360, 69)
    inkRect(page, 80, 80, 360, 89)
    const cols = detectColumns(page)
    const lines = detectTextLines(page, cols[0])
    expect(lines).toHaveLength(2)
    expect(lines[1].x0).toBeGreaterThan(60)
  })
})

describe('clusterPassages', () => {
  it('大间距切成 3 篇', () => {
    const page = makePage(400, 600)
    addLines(page, 40, 360, 60, 6)
    addLines(page, 40, 360, 220, 6)
    addLines(page, 40, 360, 380, 6)
    const cols = detectColumns(page)
    const lines = detectTextLines(page, cols[0])
    const boxes = clusterPassages(lines, page.w, page.h)
    expect(boxes).toHaveLength(3)
    // 归一化互不重叠且按阅读顺序
    expect(boxes[0].y).toBeLessThan(boxes[1].y)
    expect(boxes[1].y).toBeLessThan(boxes[2].y)
    expect(boxes[0].y + boxes[0].h).toBeLessThanOrEqual(boxes[1].y)
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.w).toBeLessThanOrEqual(1)
      expect(b.y + b.h).toBeLessThanOrEqual(1)
      expect(b.w).toBeGreaterThan(0.5)
    }
  })

  it('独立大字标题行断篇', () => {
    const page = makePage(400, 600)
    addLines(page, 40, 360, 60, 2)
    inkRect(page, 40, 140, 300, 153) // 标题:高 14(≥1.3×中位行高)
    addLines(page, 40, 360, 180, 3)
    const cols = detectColumns(page)
    const lines = detectTextLines(page, cols[0])
    const boxes = clusterPassages(lines, page.w, page.h)
    expect(boxes).toHaveLength(2)
  })

  it('行数过少整页视为单篇', () => {
    const lines = [
      { x0: 20, x1: 300, y0: 40, y1: 49 },
      { x0: 20, x1: 320, y0: 80, y1: 89 },
    ]
    expect(clusterPassages(lines, 400, 600)).toHaveLength(1)
  })

  it('空行集返回空', () => {
    expect(clusterPassages([], 400, 600)).toEqual([])
  })
})

describe('detectReadingSegments', () => {
  it('双栏多篇:按列 → 行 → 篇目输出', () => {
    const page = makePage(400, 600)
    addLines(page, 40, 180, 60, 4)
    addLines(page, 40, 180, 240, 4)
    addLines(page, 230, 360, 60, 6)
    const boxes = detectReadingSegments(page)
    expect(boxes.length).toBeGreaterThanOrEqual(3)
    // 左栏两篇在最前(y 小),右栏在后
    expect(boxes[0].x).toBeLessThan(0.5)
    expect(boxes[1].x).toBeLessThan(0.5)
    expect(boxes[2].x).toBeGreaterThan(0.5)
    expect(boxes[0].y).toBeLessThan(boxes[1].y)
  })

  it('空白页返回空数组', () => {
    expect(detectReadingSegments(makePage(400, 600))).toEqual([])
  })
})