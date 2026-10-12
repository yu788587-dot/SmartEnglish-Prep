import { describe, it, expect } from 'vitest'
import {
  toGrayscale,
  otsuThreshold,
  boxBlur,
  divideByBackground,
  maxFilterGray,
  estimateBackground,
  binarize,
  downsampleBin,
  contentBBox,
  estimateSkew,
  rowInkProfile,
  median3,
  sharpen3,
  estimateNoiseLevel,
  contrastStretch,
  sauvolaBinarize,
  normalizeScale,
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

  it('M31 退化保护:墨迹 <2%(比值全挤在纸面尖峰)时纸面仍为白、墨迹为黑', () => {
    const n = 4000
    const gray = new Uint8ClampedArray(n).fill(255)
    const bg = new Uint8ClampedArray(n).fill(255)
    // 1% 的墨迹像素(ratio≈0.06):旧实现 2% 分位落在纸面尖峰 → lo≈hi → 整图压黑
    for (let i = 0; i < 40; i++) gray[i] = 16
    const flat = divideByBackground(gray, bg)
    expect(flat[2000]).toBeGreaterThan(240) // 纸面 → 白
    expect(flat[10]).toBeLessThan(30) // 墨迹 → 黑
  })
})

describe('maxFilterGray(M31)', () => {
  it('膨胀:孤立暗点被窗口内亮值替换', () => {
    const gray = new Uint8ClampedArray(25).fill(200)
    gray[12] = 50
    const out = maxFilterGray(gray, 5, 5, 1)
    expect(out[12]).toBe(200)
    expect(out[0]).toBe(200)
  })

  it('半径 0 时原样返回', () => {
    const gray = new Uint8ClampedArray([1, 2, 3, 4])
    const out = maxFilterGray(gray, 2, 2, 0)
    expect(Array.from(out)).toEqual([1, 2, 3, 4])
  })
})

describe('estimateBackground(M31)', () => {
  it('墨迹处背景取周围纸面值(去墨膨胀,不把深色墨混进背景)', () => {
    const w = 96
    const h = 96
    const gray = new Uint8ClampedArray(w * h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) gray[y * w + x] = 150 + Math.round((x / (w - 1)) * 100)
    }
    for (let y = 42; y < 54; y++) for (let x = 42; x < 54; x++) gray[y * w + x] = 30
    const bg = estimateBackground(gray, w, h)
    // 墨块中心处背景应贴近纸面亮度(≈198),而不是跌向墨迹 30
    expect(bg[48 * w + 48]).toBeGreaterThan(170)
  })

  it('均匀纸上背景≈纸面值,且尺寸与输入一致', () => {
    const gray = new Uint8ClampedArray(48 * 48).fill(230)
    const bg = estimateBackground(gray, 48, 48)
    expect(bg.length).toBe(48 * 48)
    expect(Math.abs(bg[24 * 48 + 24] - 230)).toBeLessThan(8)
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

  it('反向倾斜(-3°)同样可估计(M27 回归)', () => {
    const w = 120
    const h = 80
    const tan = Math.tan((-3 * Math.PI) / 180)
    const bin = makeBin(w, h, (x, y) => {
      for (const band of [20, 40, 60]) {
        const cy = band + x * tan
        if (Math.abs(y - cy) < 1.5) return 1
      }
      return 0
    })
    const est = estimateSkew(bin, 8, 0.5)
    expect(Math.abs(est + 3)).toBeLessThanOrEqual(1.0)
  })

  it('均匀墨面(无行结构)不再误报倾角(M27 置信门限)', () => {
    const bin = makeBin(100, 60, () => 1)
    expect(estimateSkew(bin, 8, 0.25)).toBe(0)
  })
})

/* ————— M27:预处理强化 ————— */

describe('median3(M27)', () => {
  it('去除孤立噪点', () => {
    const gray = new Uint8ClampedArray(25).fill(200)
    gray[12] = 0
    const out = median3(gray, 5, 5)
    expect(out[12]).toBe(200)
  })

  it('保留阶跃边缘', () => {
    const out = median3(new Uint8ClampedArray([0, 0, 0, 255, 255, 255]), 6, 1)
    expect(Array.from(out)).toEqual([0, 0, 0, 255, 255, 255])
  })
})

describe('sharpen3(M27)', () => {
  it('平坦区域不变', () => {
    const out = sharpen3(new Uint8ClampedArray(25).fill(128), 5, 5)
    expect(out[12]).toBe(128)
  })

  it('拉大边缘两侧差值', () => {
    const out = sharpen3(new Uint8ClampedArray([100, 100, 100, 150, 150, 150]), 6, 1, 0.5)
    expect(out[2]).toBeLessThan(100)
    expect(out[3]).toBeGreaterThan(150)
  })
})

describe('estimateNoiseLevel(M27/M31)', () => {
  it('干净图(含整块墨迹)接近 0', () => {
    const w = 30
    const h = 30
    const gray = new Uint8ClampedArray(w * h).fill(180)
    for (let y = 6; y < 24; y++) for (let x = 6; x < 24; x++) gray[y * w + x] = 40
    expect(estimateNoiseLevel(gray, w, h)).toBeLessThan(0.01)
  })

  it('椒盐噪点图超过阈值', () => {
    const w = 30
    const h = 30
    const gray = new Uint8ClampedArray(w * h).fill(200)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if ((x * 7 + y * 13) % 23 === 0) gray[y * w + x] = 20
      }
    }
    expect(estimateNoiseLevel(gray, w, h)).toBeGreaterThan(0.006)
  })

  it('细笔画(2px 线)不算噪点(M31 孤立性判据)', () => {
    const w = 30
    const h = 30
    const gray = new Uint8ClampedArray(w * h).fill(220)
    for (let y = 0; y < h; y++) {
      gray[y * w + 14] = 40
      gray[y * w + 15] = 40
    }
    expect(estimateNoiseLevel(gray, w, h)).toBeLessThan(0.01)
  })

  it('稀疏孤立脉冲点占比与墨迹无关地升高(M31)', () => {
    const w = 40
    const h = 40
    const gray = new Uint8ClampedArray(w * h).fill(220)
    let k = 0
    for (let y = 1; y < h - 1; y += 3) {
      for (let x = 1; x < w - 1; x += 3) {
        if (k++ % 9 === 0) gray[y * w + x] = 20
      }
    }
    expect(estimateNoiseLevel(gray, w, h)).toBeGreaterThan(0.08)
  })
})

describe('contrastStretch(M27)', () => {
  it('低对比范围拉满到 0–255', () => {
    const gray = new Uint8ClampedArray(1000)
    for (let i = 0; i < 1000; i++) gray[i] = 100 + (i % 40)
    const out = contrastStretch(gray, 0.02, 0.98)
    let min = 255
    let max = 0
    for (const v of out) {
      if (v < min) min = v
      if (v > max) max = v
    }
    expect(min).toBeLessThanOrEqual(5)
    expect(max).toBeGreaterThanOrEqual(250)
  })
})

describe('sauvolaBinarize(M27)', () => {
  it('渐变背景上的深色块都被判为墨迹(全局 Otsu 做不到)', () => {
    const w = 90
    const h = 30
    const gray = new Uint8ClampedArray(w * h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        gray[y * w + x] = Math.round(130 + (110 * x) / (w - 1))
      }
    }
    for (let y = 8; y < 14; y++) {
      for (let x = 6; x < 16; x++) gray[y * w + x] = 60
      for (let x = 70; x < 80; x++) gray[y * w + x] = 120
    }
    const bin = sauvolaBinarize(gray, w, h, { window: 15, k: 0.34 })
    expect(bin.data[10 * w + 10]).toBe(1)
    expect(bin.data[10 * w + 75]).toBe(1)
    expect(bin.data[2 * w + 45]).toBe(0)
  })
})

describe('normalizeScale(M27)', () => {
  it('小图放大到短边 ≥1000', () => {
    expect(normalizeScale(600, 1200)).toBeCloseTo(1.667, 2)
  })

  it('超大图收缩到长边 1800', () => {
    expect(normalizeScale(3000, 4000)).toBeCloseTo(0.45, 3)
  })

  it('合规尺寸不变', () => {
    expect(normalizeScale(1240, 1754)).toBe(1)
  })

  it('放大时不超过长边硬上限', () => {
    const s = normalizeScale(400, 900)
    expect(Math.max(400, 900) * s).toBeLessThanOrEqual(2200)
  })
})
