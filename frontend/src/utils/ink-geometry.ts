/**
 * M29:试卷笔迹几何与视图变换 —— 纯函数(可单测,不碰 DOM/canvas)。
 *
 * 坐标口径:笔迹按「页面归一化坐标」存储(x/y ∈ 0–1,页宽 = 1),
 * 与显示尺寸、缩放、平移全部解耦 —— 整卷视图与阅读视图共见同一份笔迹,
 * 判分裁剪也复用同一坐标系。线宽同样归一化(相对页宽)。
 *
 * 视图变换:t(p) = p × scale + (tx, ty),与 CSS `translate(tx,ty) scale(s)`
 * (transform-origin: 0 0)一致;平移/缩放矩阵由本模块统一计算,笔迹与页面图共用。
 */

import type { InkPoint, InkStroke } from '@/db/types'

/** 归一化矩形(值域 0–1;w/h 为宽高而非右下点)。 */
export interface NormRect {
  x: number
  y: number
  w: number
  h: number
}

export const MIN_SCALE = 0.5
export const MAX_SCALE = 4

/** 笔迹调色板(5 色):墨黑 / 蓝 / 橙 / 绿 / 红。 */
export const INK_COLORS = ['#1f2328', '#1d4ed8', '#c2410c', '#047857', '#b91c1c'] as const

/** 钢笔粗细三档(相对页宽归一化)。 */
export const INK_WIDTHS = [0.0022, 0.0035, 0.0055] as const

/** 荧光笔固定线宽(较粗、半透明)。 */
export const HIGHLIGHTER_WIDTH = 0.014

/** 橡皮命中容差(归一化;含整笔宽度的一半)。 */
export const ERASER_TOLERANCE = 0.006

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

export function distance(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx
  const dy = ay - by
  return Math.sqrt(dx * dx + dy * dy)
}

/** CSS 像素坐标 → 页面归一化坐标(越界收敛到 0–1,笔迹不出页)。 */
export function normalizePoint(px: number, py: number, w: number, h: number): { x: number; y: number } {
  if (w <= 0 || h <= 0) return { x: 0, y: 0 }
  return { x: clamp01(px / w), y: clamp01(py / h) }
}

function pointSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return distance(px, py, ax, ay)
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return distance(px, py, ax + t * dx, ay + t * dy)
}

/**
 * Ramer–Douglas–Peucker 抽稀:去掉近似共线的中间点(保端点、保角点)。
 * 容差为归一化单位(默认 ≈0.12% 页宽);压感值只随保留点带走。
 */
export function simplifyPoints(points: readonly InkPoint[], tolerance = 0.0012): InkPoint[] {
  if (points.length <= 2) return points.map((p) => ({ ...p }))
  const keep = new Array<boolean>(points.length).fill(false)
  keep[0] = true
  keep[points.length - 1] = true
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [start, end] = stack.pop()!
    let maxDist = -1
    let index = -1
    for (let i = start + 1; i < end; i++) {
      const d = pointSegmentDistance(
        points[i].x,
        points[i].y,
        points[start].x,
        points[start].y,
        points[end].x,
        points[end].y,
      )
      if (d > maxDist) {
        maxDist = d
        index = i
      }
    }
    if (maxDist > tolerance && index > 0) {
      keep[index] = true
      stack.push([start, index], [index, end])
    }
  }
  const out: InkPoint[] = []
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push({ ...points[i] })
  }
  return out
}

/** 压感 → 线宽系数(0.5 压感 = 1.0;0→0.6,1→1.4)。 */
export function pressureScale(p: number | undefined): number {
  const v = p === undefined || Number.isNaN(p) ? 0.5 : clamp01(p)
  return 0.6 + 0.8 * v
}

/** 单笔包围盒(外扩半线宽 + 少量余量,供脏区重绘)。 */
export function strokeBounds(stroke: InkStroke): NormRect {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of stroke.points) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 }
  const pad = (stroke.width * pressureScale(undefined) * 0.75 + 0.002) * 1.1
  return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 }
}

export function unionRect(a: NormRect, b: NormRect): NormRect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const right = Math.max(a.x + a.w, b.x + b.w)
  const bottom = Math.max(a.y + a.h, b.y + b.h)
  return { x, y, w: right - x, h: bottom - y }
}

export function boundsOfStrokes(strokes: readonly InkStroke[]): NormRect | null {
  let out: NormRect | null = null
  for (const s of strokes) {
    out = out === null ? strokeBounds(s) : unionRect(out, strokeBounds(s))
  }
  return out
}

/** 橡皮命中:点到折线距离 ≤ 半线宽 + 容差;单点笔迹(点按)按圆判定。 */
export function hitTestStroke(
  stroke: InkStroke,
  x: number,
  y: number,
  tolerance = ERASER_TOLERANCE,
): boolean {
  const reach = stroke.width / 2 + tolerance
  const pts = stroke.points
  if (pts.length === 0) return false
  if (pts.length === 1) return distance(x, y, pts[0].x, pts[0].y) <= reach
  for (let i = 1; i < pts.length; i++) {
    if (pointSegmentDistance(x, y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= reach) {
      return true
    }
  }
  return false
}

/* ————— 视图变换(translate + scale,origin 0 0) ————— */

export interface ViewTransform {
  scale: number
  tx: number
  ty: number
}

export const IDENTITY_TRANSFORM: ViewTransform = { scale: 1, tx: 0, ty: 0 }

export function clampScale(s: number): number {
  return s < MIN_SCALE ? MIN_SCALE : s > MAX_SCALE ? MAX_SCALE : s
}

/** 以屏幕锚点缩放:锚点下的内容点保持不动。 */
export function zoomAt(t: ViewTransform, nextScale: number, ax: number, ay: number): ViewTransform {
  const scale = clampScale(nextScale)
  const k = scale / t.scale
  return { scale, tx: ax - (ax - t.tx) * k, ty: ay - (ay - t.ty) * k }
}

export function panBy(t: ViewTransform, dx: number, dy: number): ViewTransform {
  return { scale: t.scale, tx: t.tx + dx, ty: t.ty + dy }
}

/**
 * 平移收敛:内容小于视口时居中;大于视口时不允许露出视口外的空白边。
 */
export function clampPan(
  t: ViewTransform,
  viewW: number,
  viewH: number,
  contentW: number,
  contentH: number,
): ViewTransform {
  const cw = contentW * t.scale
  const ch = contentH * t.scale
  const tx = cw <= viewW ? (viewW - cw) / 2 : Math.min(0, Math.max(viewW - cw, t.tx))
  const ty = ch <= viewH ? (viewH - ch) / 2 : Math.min(0, Math.max(viewH - ch, t.ty))
  return { scale: t.scale, tx, ty }
}

export function normToScreen(
  t: ViewTransform,
  contentW: number,
  contentH: number,
  x: number,
  y: number,
): { x: number; y: number } {
  return { x: t.tx + x * contentW * t.scale, y: t.ty + y * contentH * t.scale }
}

export function screenToNorm(
  t: ViewTransform,
  contentW: number,
  contentH: number,
  sx: number,
  sy: number,
): { x: number; y: number } {
  return { x: (sx - t.tx) / t.scale / contentW, y: (sy - t.ty) / t.scale / contentH }
}

/** 滚轮 → 缩放系数(向上滚放大,指数曲线,约占一档 ~±10%)。 */
export function wheelZoomFactor(deltaY: number): number {
  return Math.exp(-deltaY * 0.0015)
}

/** 双击/双击缩放:以点击点为锚,1× ↔ 2× 切换,并收敛平移。 */
export function doubleTapZoom(
  t: ViewTransform,
  viewW: number,
  viewH: number,
  contentW: number,
  contentH: number,
  ax: number,
  ay: number,
): ViewTransform {
  const next = t.scale >= 1.5 ? 1 : 2
  return clampPan(zoomAt(t, next, ax, ay), viewW, viewH, contentW, contentH)
}

/** 双指捏合:起点中点下的内容点跟住当前中点,再按视口收敛。 */
export function pinchTransform(
  start: ViewTransform,
  startMid: { x: number; y: number },
  currentMid: { x: number; y: number },
  factor: number,
  contentW: number,
  contentH: number,
): ViewTransform {
  const scale = clampScale(start.scale * factor)
  const anchor = screenToNorm(start, contentW, contentH, startMid.x, startMid.y)
  return {
    scale,
    tx: currentMid.x - anchor.x * contentW * scale,
    ty: currentMid.y - anchor.y * contentH * scale,
  }
}