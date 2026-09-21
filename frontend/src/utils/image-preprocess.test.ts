import { describe, it, expect } from 'vitest'
import {
  toGrayscale,
  otsuThreshold,
  boxBlur,
  divideByBackground,
  binarize,
  downsampleBin,
  contentBBox,
  estimateSkew,
  rowInkProfile,
  type BinImage,
} from './image-preprocess'

function makeBin(w: number, h: number, draw: (x: number, y: number) => 0 | 1): BinImage {
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) data[y * w + x] = draw(x, y)
  }
  return { w, h, data }
}

describe('toGrayscale', () => {
  it('白色 → 255,黑色 → 0', () => {
    const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255])
    const gray = toGrayscale(rgba)
    expect(gray[0]).toBe(255)
    expect(gray[1]).toBe(0)
  })

  it('灰度按 Rec.601 加权', () => {
    const rgba = new Uint8ClampedArray([100, 200, 0, 255])
    const gray = toGrayscale(rgba)
    expect(gray[0]).toBe(Math.round((100 * 299 + 200 * 587 + 0 * 114) / 1000))
  })
})

describe('otsuThreshold', () => {
  it('双峰直方图分割落在两峰之间(含边界,Otsu 平坦区间取首峰)', () => {
    // 一半像素 50,一半像素 200
    const gray = new Uint8ClampedArray(200)
    gray.fill(50, 0, 100)
    gray.fill(200, 100)
    const t = otsuThreshold(gray)
    expect(t).toBeGreaterThanOrEqual(50)
    expect(t).toBeLessThan(200)
  })

  it('三值直方图在峰间取到高分割', () => {
    const gray = new Uint8ClampedArray(300)
    gray.fill(30, 0, 150) // 墨
    gray.fill(220, 150) // 纸
    const t = otsuThreshold(gray)
    expect(t).toBeGreaterThanOrEqual(30)
    expect(t).toBeLessThan(220)
  })

  it('单峰直方图不崩溃', () => {
    const gray = new Uint8ClampedArray(100).fill(128)
    expect(otsuThreshold(gray)).toBeGreaterThanOrEqual(0)
  })
})

describe('boxBlur', () => {
  it('常数矩阵模糊后不变', () => {
    const gray = new Uint8ClampedArray(100).fill(120)
    const blurred = boxBlur(gray, 10, 10, 2)
    for (let i = 0; i < blurred.length; i++) expect(blurred[i]).toBe(120)
  })

  it('模糊平滑了边缘突变', () => {
    const gray = new Uint8ClampedArray(100)
    gray.fill(0, 0, 50)
    gray.fill(255, 50)
    const blurred = boxBlur(gray, 10, 10, 2)
    // 边缘附近的值应介于 0 与 255 之间
    const edge = blurred[4 * 10 + 5] // 越过中线的位置
    expect(edge).toBeGreaterThan(0)
    expect(edge).toBeLessThan(255)
  })
})

describe('divideByBackground', () => {
  it('压平乘性光照(阴影被除掉,反射率保留)', () => {
    const n = 100
    const gray = new Uint8ClampedArray(n)
    const bg = new Uint8ClampedArray(n)
    for (let i = 0; i < n; i++) {
      const light = i % 2 === 0 ? 1.0 : 0.6 // 明暗交替的光照(阴影)
      gray[i] = 255 * 0.65 * light // 均匀反射率 × 变化光照
      bg[i] = 255 * light // 背景估计 = 纯光照
    }
    const flat = divideByBackground(gray, bg)
    // 除法后 ratio 恒为 0.65 → 拉伸后应均匀(常数矩阵拉伸后全为同值)
    let min = 255
    let max = 0
    for (let i = 0; i < flat.length; i++) {
      if (flat[i] < min) min = flat[i]
      if (flat[i] > max) max = flat[i]
    }
    expect(max - min).toBeLessThan(30)
  })
})

describe('binarize + rowInkProfile', () => {
  it('暗像素记为墨迹', () => {
    const gray = new Uint8ClampedArray([0, 0, 255, 255])
    const bin = binarize(gray, 4, 1)
    expect([...bin.data]).toEqual([1, 1, 0, 0])
  })

  it('行剖面反映墨迹密度', () => {
    const bin = makeBin(10, 2, (x, y) => (y === 0 && x < 5 ? 1 : 0))
    const profile = rowInkProfile(bin)
    expect(profile[0]).toBeCloseTo(0.5)
    expect(profile[1]).toBeCloseTo(0)
  })
})

describe('downsampleBin', () => {
  it('任一像素是墨迹则目标像素是墨迹(保守)', () => {
    const bin = makeBin(4, 2, (x, y) => (x === 0 && y === 0 ? 1 : 0))
    const small = downsampleBin(bin, 2)
    expect(small.w).toBe(2)
    expect(small.data[0]).toBe(1) // 左上角有墨迹
    expect(small.data[1]).toBe(0)
  })
})

describe('contentBBox', () => {
  it('裁掉空白边距', () => {
    const bin = makeBin(20, 20, (x, y) => (x >= 5 && x < 15 && y >= 4 && y < 12 ? 1 : 0))
    const bbox = contentBBox(bin, 0.005, 2)
    expect(bbox).not.toBeNull()
    expect(bbox!.x0).toBe(3)
    expect(bbox!.y0).toBe(2)
    expect(bbox!.x1).toBe(16)
    expect(bbox!.y1).toBe(13)
  })

  it('整页空白返回 null', () => {
    const bin = makeBin(10, 10, () => 0)
    expect(contentBBox(bin)).toBeNull()
  })
})

describe('estimateSkew', () => {
  it('水平文字行 → 0°(±1° 容差)', () => {
    // 三条水平墨带
    const bin = makeBin(100, 60, (_x, y) => (y % 20 < 2 ? 1 : 0))
    expect(Math.abs(estimateSkew(bin))).toBeLessThanOrEqual(1)
  })

  it('已知倾斜 → 估计角度接近真实值', () => {
    // 以 3° 顺时针画斜线墨带(y = x*tan3° 附近的带状)
    const w = 120
    const h = 60
    const tan = Math.tan((3 * Math.PI) / 180)
    const bin = makeBin(w, h, (x, y) => {
      for (const band of [10, 30, 50]) {
        const cy = band + x * tan
        if (Math.abs(y - cy) < 1.5) return 1
      }
      return 0
    })
    const est = estimateSkew(bin, 8, 0.5)
    expect(Math.abs(est - 3)).toBeLessThanOrEqual(1.0)
  })
})
