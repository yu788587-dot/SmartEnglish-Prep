/**
 * M23:AI 助教浮标的位置几何 —— 全部纯函数,便于单测。
 *
 * 约定:
 * - 位置以「贴边布局」持久化({ side, y }),而不是 left/top 像素,
 *   窗口尺寸变化后仍能正确贴边;
 * - 视口安全区(env(safe-area-inset-*))由调用方量好后传入,本模块不做 DOM 访问。
 */

export const FAB_POSITION_KEY = 'sep.tutor-fab'
/** 设置页「重置位置」广播的事件名,hook 监听后回到默认位置 */
export const FAB_RESET_EVENT = 'sep.tutor-fab:reset'

/** 拖动位移小于该值(px)视为点击 */
export const DRAG_THRESHOLD = 6
/** 吸附/让位动画时长(ms),与 tutor.css 的 transition 保持一致 */
export const SNAP_MS = 160
/** 贴边留白(px) */
export const EDGE_GAP = 12

export type FabSide = 'left' | 'right'

export interface Vec {
  x: number
  y: number
}

export interface FabSize {
  w: number
  h: number
}

/** 视口与安全区(inset 均为 px,取不到时为 0) */
export interface Viewport {
  w: number
  h: number
  insetTop: number
  insetRight: number
  insetBottom: number
  insetLeft: number
}

/** 持久化的贴边布局:side 靠哪条边,y 为顶边距(视口坐标) */
export interface FabPlacement {
  side: FabSide
  /** 用户拖拽过之后收成圆点态;默认 false,保持改造前的胶囊外观 */
  collapsed: boolean
  y: number
}

function clampNum(v: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, v))
}

/** 允许的 y 范围(含安全区与贴边留白);视口过矮时退化为 min */
export function yRange(size: FabSize, vp: Viewport): { min: number; max: number } {
  return {
    min: vp.insetTop + EDGE_GAP,
    max: vp.h - vp.insetBottom - size.h - EDGE_GAP,
  }
}

/** 自由拖动时把位置夹在视口内(含安全区) */
export function clampFabPosition(pos: Vec, size: FabSize, vp: Viewport): Vec {
  const { min: minY, max: maxY } = yRange(size, vp)
  return {
    x: clampNum(pos.x, vp.insetLeft, vp.w - vp.insetRight - size.w),
    y: clampNum(pos.y, minY, maxY),
  }
}

/** 松手吸附:离哪条边近贴哪条边,纵向位置保留(夹取) */
export function snapToNearestSide(pos: Vec, size: FabSize, vp: Viewport): FabPlacement {
  const { min: minY, max: maxY } = yRange(size, vp)
  const side: FabSide = pos.x + size.w / 2 < vp.w / 2 ? 'left' : 'right'
  return { side, y: clampNum(pos.y, minY, maxY), collapsed: true }
}

/** 贴边布局 → 视口坐标 */
export function placementToPosition(p: FabPlacement, size: FabSize, vp: Viewport): Vec {
  const { min: minY, max: maxY } = yRange(size, vp)
  const x = p.side === 'left' ? vp.insetLeft + EDGE_GAP : vp.w - vp.insetRight - size.w - EDGE_GAP
  return { x, y: clampNum(p.y, minY, maxY) }
}

/** 默认位置:右下角(与改造前的观感一致) */
export function defaultPlacement(size: FabSize, vp: Viewport): FabPlacement {
  const { max: maxY } = yRange(size, vp)
  return { side: 'right', y: maxY, collapsed: false }
}

/** 解析 localStorage;非法数据一律回退 null(调用方改用默认位置) */
export function parseStoredPlacement(raw: string | null): FabPlacement | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<FabPlacement>
    if (v.side !== 'left' && v.side !== 'right') return null
    if (typeof v.y !== 'number' || !Number.isFinite(v.y)) return null
    return { side: v.side, y: v.y, collapsed: v.collapsed === true }
  } catch {
    return null
  }
}

export function serializePlacement(p: FabPlacement): string {
  return JSON.stringify({ side: p.side, y: Math.round(p.y), collapsed: p.collapsed })
}

/** 清除持久化位置并广播复位事件(设置页「重置位置」入口调用) */
export function resetFabPosition(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(FAB_POSITION_KEY)
  } catch {
    // 隐私模式下 localStorage 可能不可写:忽略,内存态仍会复位
  }
  window.dispatchEvent(new Event(FAB_RESET_EVENT))
}

/**
 * 贴边候选位:从当前 y 出发沿边上下交替搜索(近的先、远的后),
 * 供 hook 用 elementsFromPoint 逐个探测遮挡,取第一个可用位。
 */
export function edgeCandidates(
  p: FabPlacement,
  size: FabSize,
  vp: Viewport,
  step = 24,
  limit = 48,
): Vec[] {
  const { min: minY, max: maxY } = yRange(size, vp)
  const startY = clampNum(p.y, minY, maxY)
  const out: Vec[] = [placementToPosition({ ...p, y: startY }, size, vp)]
  const seen = new Set<number>([Math.round(startY)])
  for (let k = 1; out.length < limit; k += 1) {
    const probes = [startY + k * step, startY - k * step]
    for (const probe of probes) {
      const y = clampNum(probe, minY, maxY)
      const key = Math.round(y)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(placementToPosition({ ...p, y }, size, vp))
      if (out.length >= limit) break
    }
    if (startY + k * step > maxY && startY - k * step < minY) break
  }
  return out
}