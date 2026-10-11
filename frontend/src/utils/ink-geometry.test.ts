import { describe, expect, it } from 'vitest'
import type { InkStroke } from '@/db/types'
import {
  clampPan,
  clampScale,
  doubleTapZoom,
  hitTestStroke,
  MAX_SCALE,
  MIN_SCALE,
  normToScreen,
  normalizePoint,
  panBy,
  pinchTransform,
  pressureScale,
  screenToNorm,
  simplifyPoints,
  strokeBounds,
  wheelZoomFactor,
  zoomAt,
} from './ink-geometry'

function makeStroke(points: { x: number; y: number; p?: number }[], width = 0.004): InkStroke {
  return { id: 's1', tool: 'pen', color: '#000', width, points }
}

describe('simplifyPoints', () => {
  it('近似共线的直线抽稀为两端点', () => {
    const line = Array.from({ length: 100 }, (_, i) => ({ x: i / 200, y: i / 200 }))
    const out = simplifyPoints(line)
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({ x: 0, y: 0 })
    expect(out[out.length - 1]).toEqual(line[line.length - 1])
  })

  it('保留拐角点', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0 },
      { x: 0.5, y: 0.5 },
    ]
    expect(simplifyPoints(pts)).toHaveLength(3)
  })

  it('两点及以下原样返回(拷贝)', () => {
    const pts = [{ x: 0.1, y: 0.2, p: 0.7 }]
    const out = simplifyPoints(pts)
    expect(out).toEqual(pts)
    expect(out[0]).not.toBe(pts[0])
  })

  it('容差内的微小抖动被抹掉,压感随保留点带走', () => {
    const pts = [
      { x: 0, y: 0, p: 0.2 },
      { x: 0.25, y: 0.0002, p: 0.5 },
      { x: 0.5, y: 0, p: 0.8 },
    ]
    const out = simplifyPoints(pts)
    expect(out).toHaveLength(2)
    expect(out[1].p).toBe(0.8)
  })
})

describe('normalizePoint', () => {
  it('CSS 像素 → 归一化并收敛到页内', () => {
    expect(normalizePoint(150, 100, 300, 200)).toEqual({ x: 0.5, y: 0.5 })
    expect(normalizePoint(-20, 400, 300, 200)).toEqual({ x: 0, y: 1 })
  })

  it('零尺寸返回原点(防除零)', () => {
    expect(normalizePoint(10, 10, 0, 0)).toEqual({ x: 0, y: 0 })
  })
})

describe('strokeBounds / hitTestStroke', () => {
  it('包围盒外扩线宽余量', () => {
    const s = makeStroke([
      { x: 0.2, y: 0.3 },
      { x: 0.6, y: 0.3 },
    ])
    const b = strokeBounds(s)
    expect(b.x).toBeLessThan(0.2)
    expect(b.x + b.w).toBeGreaterThan(0.6)
    expect(b.w).toBeGreaterThan(0.4)
    expect(b.h).toBeGreaterThan(0)
  })

  it('单点笔迹(点按)包围盒为极小的方块', () => {
    const b = strokeBounds(makeStroke([{ x: 0.5, y: 0.5 }]))
    expect(b.w).toBeGreaterThan(0)
    expect(b.x).toBeLessThan(0.5)
  })

  it('橡皮命中:线上/近线命中,远处不命中', () => {
    const s = makeStroke([
      { x: 0.2, y: 0.5 },
      { x: 0.8, y: 0.5 },
    ])
    expect(hitTestStroke(s, 0.5, 0.5)).toBe(true)
    expect(hitTestStroke(s, 0.5, 0.506)).toBe(true)
    expect(hitTestStroke(s, 0.5, 0.9)).toBe(false)
    expect(hitTestStroke(s, 0.85, 0.5)).toBe(false)
  })

  it('单点笔迹命中按圆判定', () => {
    const s = makeStroke([{ x: 0.5, y: 0.5 }])
    expect(hitTestStroke(s, 0.502, 0.5)).toBe(true)
    expect(hitTestStroke(s, 0.6, 0.5)).toBe(false)
  })
})

describe('pressureScale', () => {
  it('缺省压感 = 1.0;0→0.6,1→1.4;越界收敛', () => {
    expect(pressureScale(undefined)).toBeCloseTo(1)
    expect(pressureScale(0)).toBeCloseTo(0.6)
    expect(pressureScale(1)).toBeCloseTo(1.4)
    expect(pressureScale(3)).toBeCloseTo(1.4)
    expect(pressureScale(-1)).toBeCloseTo(0.6)
  })
})

describe('视图变换', () => {
  it('clampScale 收敛到 0.5–4', () => {
    expect(clampScale(0.1)).toBe(MIN_SCALE)
    expect(clampScale(9)).toBe(MAX_SCALE)
    expect(clampScale(1.5)).toBe(1.5)
  })

  it('zoomAt:锚点下的内容点保持不动', () => {
    const t = { scale: 1, tx: 0, ty: 0 }
    const ax = 120
    const ay = 80
    const before = screenToNorm(t, 600, 800, ax, ay)
    const next = zoomAt(t, 2, ax, ay)
    const after = screenToNorm(next, 600, 800, ax, ay)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
    expect(next.scale).toBe(2)
  })

  it('zoomAt 超出上限时钳制(锚点不变式在钳制后仍成立)', () => {
    const t = { scale: 3.5, tx: -10, ty: 0 }
    const next = zoomAt(t, 8, 100, 50)
    expect(next.scale).toBe(MAX_SCALE)
    const before = screenToNorm(t, 500, 500, 100, 50)
    const after = screenToNorm(next, 500, 500, 100, 50)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
  })

  it('clampPan:内容小于视口居中;大于视口不露白边', () => {
    const small = clampPan({ scale: 1, tx: 999, ty: -999 }, 600, 400, 400, 200)
    expect(small.tx).toBe(100)
    expect(small.ty).toBe(100)

    const big = clampPan({ scale: 2, tx: 999, ty: -999 }, 600, 400, 400, 200)
    expect(big.tx).toBe(0)
    expect(big.ty).toBe(400 - 400)
  })

  it('normToScreen / screenToNorm 互为逆变换', () => {
    const t = { scale: 1.7, tx: -33, ty: 21 }
    const s = normToScreen(t, 640, 900, 0.37, 0.62)
    const back = screenToNorm(t, 640, 900, s.x, s.y)
    expect(back.x).toBeCloseTo(0.37)
    expect(back.y).toBeCloseTo(0.62)
  })

  it('doubleTapZoom:1×↔2× 切换并以点击点为锚', () => {
    const t = { scale: 1, tx: 0, ty: 0 }
    const z = doubleTapZoom(t, 600, 400, 600, 400, 300, 200)
    expect(z.scale).toBe(2)
    const back = doubleTapZoom(z, 600, 400, 600, 400, 300, 200)
    expect(back.scale).toBe(1)
    // 1× 时内容与视口同尺寸 → 居中
    expect(back.tx).toBe(0)
    expect(back.ty).toBe(0)
  })

  it('pinchTransform:中点内容点跟住手势;缩放钳制到上限', () => {
    const start = { scale: 1, tx: 0, ty: 0 }
    const anchor = { x: 100, y: 100 }
    const moved = { x: 130, y: 90 }
    const next = pinchTransform(start, anchor, moved, 2, 600, 400)
    const after = screenToNorm(next, 600, 400, moved.x, moved.y)
    const before = screenToNorm(start, 600, 400, anchor.x, anchor.y)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)

    const huge = pinchTransform(start, anchor, anchor, 100, 600, 400)
    expect(huge.scale).toBe(MAX_SCALE)
  })

  it('panBy 只改变平移量', () => {
    const t = panBy({ scale: 1.5, tx: 10, ty: 20 }, -5, 7)
    expect(t).toEqual({ scale: 1.5, tx: 5, ty: 27 })
  })

  it('wheelZoomFactor:向上滚放大、向下滚缩小', () => {
    expect(wheelZoomFactor(-100)).toBeGreaterThan(1)
    expect(wheelZoomFactor(100)).toBeLessThan(1)
    expect(wheelZoomFactor(0)).toBe(1)
  })
})