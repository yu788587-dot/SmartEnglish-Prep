import { describe, expect, it } from 'vitest'
import { assessPageQuality, laplacianVariance, toGrayData } from './scan-image'

/** 合成 RGBA:纯色 / 边缘方格,用于验证门禁阈值的取向。 */
function solidRgba(w: number, h: number, v: number): Uint8ClampedArray {
  return new Uint8ClampedArray(w * h * 4).fill(0).map((_, i) => (i % 4 === 3 ? 255 : v))
}

function checkerRgba(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const j = (y * w + x) * 4
      const v = (Math.floor(x / 2) + Math.floor(y / 2)) % 2 === 0 ? 30 : 220
      data[j] = v
      data[j + 1] = v
      data[j + 2] = v
      data[j + 3] = 255
    }
  }
  return data
}

describe('toGrayData / laplacianVariance', () => {
  it('纯色图拉普拉斯方差为 0(无边缘)', () => {
    const gray = toGrayData(solidRgba(16, 16, 128))
    expect(laplacianVariance(gray, 16, 16)).toBe(0)
  })

  it('方格边缘方差高(清晰)', () => {
    const gray = toGrayData(checkerRgba(64, 64))
    expect(laplacianVariance(gray, 64, 64)).toBeGreaterThan(1000)
  })
})

describe('assessPageQuality(门禁取向:只拦明显不可用页)', () => {
  it('清晰适中灰页通过', () => {
    const q = assessPageQuality(toGrayData(checkerRgba(64, 64)), 64, 64)
    expect(q.ok).toBe(true)
    expect(q.reasons).toEqual([])
  })

  it('全黑页拦下(too-dark + low-contrast)', () => {
    const gray = toGrayData(solidRgba(32, 32, 5))
    const q = assessPageQuality(gray, 32, 32)
    expect(q.ok).toBe(false)
    expect(q.reasons).toContain('too-dark')
    expect(q.reasons).toContain('low-contrast')
  })

  it('全白页拦下(too-bright + low-contrast)', () => {
    const gray = toGrayData(solidRgba(32, 32, 250))
    const q = assessPageQuality(gray, 32, 32)
    expect(q.ok).toBe(false)
    expect(q.reasons).toContain('too-bright')
  })

  it('模糊(无边缘)页拦下(blurry)', () => {
    // 均匀中灰 + 少量噪声仍方差不足;直接给纯灰
    const gray = toGrayData(solidRgba(48, 48, 150))
    const q = assessPageQuality(gray, 48, 48)
    expect(q.ok).toBe(false)
    expect(q.reasons).toContain('blurry')
  })
})
