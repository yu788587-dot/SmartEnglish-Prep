import { describe, it, expect } from 'vitest'
import {
  EDGE_GAP,
  clampFabPosition,
  defaultPlacement,
  edgeCandidates,
  parseStoredPlacement,
  placementToPosition,
  serializePlacement,
  snapToNearestSide,
  yRange,
  type FabSize,
  type Viewport,
} from './fab-position'

const SIZE: FabSize = { w: 96, h: 36 }
const VP: Viewport = { w: 800, h: 600, insetTop: 0, insetRight: 0, insetBottom: 0, insetLeft: 0 }

describe('clampFabPosition', () => {
  it('越界位置被夹回视口内(含贴边留白)', () => {
    expect(clampFabPosition({ x: -50, y: -50 }, SIZE, VP)).toEqual({
      x: 0,
      y: EDGE_GAP,
    })
    expect(clampFabPosition({ x: 9999, y: 9999 }, SIZE, VP)).toEqual({
      x: VP.w - SIZE.w,
      y: VP.h - SIZE.h - EDGE_GAP,
    })
  })

  it('安全区 inset 参与夹取', () => {
    const vp: Viewport = { w: 400, h: 800, insetTop: 24, insetRight: 0, insetBottom: 34, insetLeft: 0 }
    const r = yRange(SIZE, vp)
    expect(r.min).toBe(24 + EDGE_GAP)
    expect(r.max).toBe(800 - 34 - 36 - EDGE_GAP)
    expect(clampFabPosition({ x: 0, y: 0 }, SIZE, vp).y).toBe(24 + EDGE_GAP)
  })

  it('视口比浮标还矮时不抛错,退化为 min', () => {
    const tiny: Viewport = { w: 100, h: 20, insetTop: 0, insetRight: 0, insetBottom: 0, insetLeft: 0 }
    expect(() => clampFabPosition({ x: 0, y: 0 }, SIZE, tiny)).not.toThrow()
    expect(clampFabPosition({ x: 0, y: 100 }, SIZE, tiny).y).toBe(EDGE_GAP)
  })
})

describe('snapToNearestSide', () => {
  it('靠左半边吸左边、靠右半边吸右边,并标记收拢', () => {
    const left = snapToNearestSide({ x: 100, y: 200 }, SIZE, VP)
    expect(left).toEqual({ side: 'left', y: 200, collapsed: true })
    const right = snapToNearestSide({ x: 500, y: 200 }, SIZE, VP)
    expect(right).toEqual({ side: 'right', y: 200, collapsed: true })
  })

  it('吸附时纵向越界同样夹取', () => {
    expect(snapToNearestSide({ x: 700, y: 9999 }, SIZE, VP).y).toBe(VP.h - SIZE.h - EDGE_GAP)
  })
})

describe('placementToPosition / defaultPlacement', () => {
  it('左右贴边坐标 = 边距 + 留白', () => {
    expect(placementToPosition({ side: 'left', y: 100, collapsed: true }, SIZE, VP).x).toBe(EDGE_GAP)
    expect(placementToPosition({ side: 'right', y: 100, collapsed: true }, SIZE, VP).x).toBe(
      VP.w - SIZE.w - EDGE_GAP,
    )
  })

  it('默认位置为右下角且不收拢(保持原胶囊观感)', () => {
    const d = defaultPlacement(SIZE, VP)
    expect(d).toEqual({ side: 'right', y: VP.h - SIZE.h - EDGE_GAP, collapsed: false })
  })
})

describe('持久化解析', () => {
  it('往返一致(取整)', () => {
    const p = { side: 'left' as const, y: 123.6, collapsed: true }
    expect(parseStoredPlacement(serializePlacement(p))).toEqual({
      side: 'left',
      y: 124,
      collapsed: true,
    })
  })

  it('非法数据一律回退 null', () => {
    expect(parseStoredPlacement(null)).toBeNull()
    expect(parseStoredPlacement('not json')).toBeNull()
    expect(parseStoredPlacement('{"side":"top","y":1}')).toBeNull()
    expect(parseStoredPlacement('{"side":"left","y":"1"}')).toBeNull()
    expect(parseStoredPlacement('{"side":"left","y":NaN}')).toBeNull()
  })

  it('缺省 collapsed 视为 false', () => {
    expect(parseStoredPlacement('{"side":"left","y":10}')).toEqual({
      side: 'left',
      y: 10,
      collapsed: false,
    })
  })
})

describe('edgeCandidates', () => {
  it('首位是原位,后续按距离由近到远、全部在允许范围内', () => {
    const base = { side: 'right' as const, y: 300, collapsed: true }
    const list = edgeCandidates(base, SIZE, VP, 24, 8)
    expect(list).toHaveLength(8)
    expect(list[0].y).toBe(300)
    expect(list[1].y).toBe(324)
    expect(list[2].y).toBe(276)
    expect(list[3].y).toBe(348)
    const { min, max } = yRange(SIZE, VP)
    for (const p of list) {
      expect(p.y).toBeGreaterThanOrEqual(min)
      expect(p.y).toBeLessThanOrEqual(max)
      expect(p.x).toBe(placementToPosition(base, SIZE, VP).x)
    }
  })

  it('到边界后不再产生重复候选,也不会死循环', () => {
    const nearBottom = { side: 'left' as const, y: VP.h - SIZE.h - EDGE_GAP, collapsed: true }
    const list = edgeCandidates(nearBottom, SIZE, VP, 24, 48)
    const keys = list.map((p) => Math.round(p.y))
    expect(new Set(keys).size).toBe(keys.length)
    expect(list.length).toBeLessThan(48)
  })
})