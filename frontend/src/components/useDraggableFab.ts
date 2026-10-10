/**
 * M23:AI 助教浮标 —— 可拖拽 / 贴边吸附 / 防遮挡 / 位置持久化。
 *
 * 只做一层抽象:事件绑定与状态都在本 hook,几何计算在 utils/fab-position(纯函数,可单测)。
 * 拖拽用 Pointer Events 手写实现,不引入拖拽库;拖动期用 transform 跟随(避免布局抖动),
 * 松手后用 transform 过渡完成吸附动画,动画结束再落位到 left/top(避免跳变)。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import {
  DRAG_THRESHOLD,
  FAB_POSITION_KEY,
  FAB_RESET_EVENT,
  SNAP_MS,
  clampFabPosition,
  defaultPlacement,
  edgeCandidates,
  parseStoredPlacement,
  placementToPosition,
  serializePlacement,
  snapToNearestSide,
  type FabPlacement,
  type FabSize,
  type Vec,
  type Viewport,
} from '@/utils/fab-position'

/** 视口内可交互元素:浮标让位时避开这些(含 antd 菜单/标签/单选等 role 型控件) */
const INTERACTIVE_SELECTOR =
  'button, a[href], input, textarea, select, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], .ant-menu-item, .ant-btn, .ant-select, .ant-slider, .ant-switch'

/** 视口尺寸取不到时的兜底(与 tutor.css 默认值一致的观感) */
const FALLBACK_SIZE: FabSize = { w: 96, h: 36 }

interface Options {
  /** 点击(非拖拽)时触发,用于打开助教抽屉 */
  onActivate: () => void
}

export interface DraggableFab {
  ref: RefObject<HTMLButtonElement>
  style: CSSProperties
  className: string
  onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerUp: (e: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerCancel: (e: ReactPointerEvent<HTMLButtonElement>) => void
  onClick: () => void
}

interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}

/** 用探针元素量安全区 env(safe-area-inset-*),取不到时为 0 */
function measureInsets(): Insets {
  if (typeof document === 'undefined') return { top: 0, right: 0, bottom: 0, left: 0 }
  const probe = document.createElement('div')
  probe.style.cssText = [
    'position:fixed',
    'top:0',
    'left:0',
    'width:0',
    'height:0',
    'visibility:hidden',
    'pointer-events:none',
    'padding-top:env(safe-area-inset-top)',
    'padding-right:env(safe-area-inset-right)',
    'padding-bottom:env(safe-area-inset-bottom)',
    'padding-left:env(safe-area-inset-left)',
  ].join(';')
  document.body.appendChild(probe)
  const cs = getComputedStyle(probe)
  const read = (v: string) => {
    const n = Number.parseFloat(v)
    return Number.isFinite(n) ? n : 0
  }
  const insets: Insets = {
    top: read(cs.paddingTop),
    right: read(cs.paddingRight),
    bottom: read(cs.paddingBottom),
    left: read(cs.paddingLeft),
  }
  probe.remove()
  return insets
}

/** 浮标中心/四角是否压住可交互元素(排除浮标自身) */
function isBlockedAt(pos: Vec, size: FabSize, self: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false
  const points: Vec[] = [
    { x: pos.x + size.w / 2, y: pos.y + size.h / 2 },
    { x: pos.x + 2, y: pos.y + 2 },
    { x: pos.x + size.w - 2, y: pos.y + 2 },
    { x: pos.x + 2, y: pos.y + size.h - 2 },
    { x: pos.x + size.w - 2, y: pos.y + size.h - 2 },
  ]
  for (const pt of points) {
    if (pt.x < 0 || pt.y < 0 || pt.x > window.innerWidth || pt.y > window.innerHeight) continue
    for (const node of document.elementsFromPoint(pt.x, pt.y)) {
      if (!(node instanceof HTMLElement)) continue
      if (self && (node === self || self.contains(node) || node.contains(self))) continue
      if (node.closest(INTERACTIVE_SELECTOR)) return true
    }
  }
  return false
}

function readStored(): FabPlacement | null {
  try {
    return parseStoredPlacement(window.localStorage.getItem(FAB_POSITION_KEY))
  } catch {
    return null
  }
}

export function useDraggableFab({ onActivate }: Options): DraggableFab {
  const ref = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState<FabPlacement | null>(null)
  const [pos, setPos] = useState<Vec | null>(null)
  const [offset, setOffset] = useState<Vec>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [animating, setAnimating] = useState(false)

  const placementRef = useRef<FabPlacement | null>(null)
  const offsetRef = useRef<Vec>({ x: 0, y: 0 })
  const insetsRef = useRef<Insets>({ top: 0, right: 0, bottom: 0, left: 0 })
  const dragRef = useRef<{ id: number; startX: number; startY: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef(false)
  const snapTimerRef = useRef<number | undefined>(undefined)
  const scrollRafRef = useRef<number | undefined>(undefined)
  /** 展开态尺寸缓存(折叠时量不到胶囊宽度,见 size()) */
  const expandedSizeRef = useRef<FabSize | null>(null)

  const size = useCallback((): FabSize => {
    const el = ref.current
    if (!el) return expandedSizeRef.current ?? FALLBACK_SIZE
    // 折叠态量到的是圆点宽度,按它算贴边坐标会让展开后的胶囊溢出屏幕 ——
    // 因此记忆一次展开态尺寸,折叠时沿用它(拖动中一定是展开态,顺便刷新缓存)。
    if (el.classList.contains('is-collapsed') && expandedSizeRef.current) {
      return expandedSizeRef.current
    }
    const measured: FabSize = { w: el.offsetWidth, h: el.offsetHeight }
    if (measured.w > 0 && measured.h > 0) expandedSizeRef.current = measured
    return measured
  }, [])

  const viewport = useCallback((): Viewport => {
    const i = insetsRef.current
    return {
      w: window.innerWidth,
      h: window.innerHeight,
      insetTop: i.top,
      insetRight: i.right,
      insetBottom: i.bottom,
      insetLeft: i.left,
    }
  }, [])

  const updateOffset = useCallback((v: Vec) => {
    offsetRef.current = v
    setOffset(v)
  }, [])

  /** 落位并(可选)持久化 */
  const commit = useCallback(
    (next: FabPlacement, persist = true) => {
      placementRef.current = next
      setPlacement(next)
      setPos(placementToPosition(next, size(), viewport()))
      if (persist) {
        try {
          window.localStorage.setItem(FAB_POSITION_KEY, serializePlacement(next))
        } catch {
          // 隐私模式:忽略持久化失败,内存态仍生效
        }
      }
    },
    [size, viewport],
  )

  /** 沿贴边方向找第一个不遮挡可交互元素的空位 */
  const freePlacement = useCallback(
    (p: FabPlacement): FabPlacement => {
      const self = ref.current
      const s = size()
      for (const cand of edgeCandidates(p, s, viewport())) {
        if (!isBlockedAt(cand, s, self)) return { ...p, y: cand.y }
      }
      return p
    },
    [size, viewport],
  )

  /** 用 transform 动画移动到目标贴边位,结束后落到 left/top */
  const animateTo = useCallback(
    (target: FabPlacement) => {
      const from = placementRef.current ?? defaultPlacement(size(), viewport())
      const s = size()
      const vp = viewport()
      const base = placementToPosition(from, s, vp)
      const targetPos = placementToPosition(target, s, vp)
      const cur = { x: base.x + offsetRef.current.x, y: base.y + offsetRef.current.y }
      const delta = { x: targetPos.x - cur.x, y: targetPos.y - cur.y }
      if (Math.abs(delta.x) < 0.5 && Math.abs(delta.y) < 0.5) {
        commit(target)
        return
      }
      setAnimating(true)
      updateOffset({ x: offsetRef.current.x + delta.x, y: offsetRef.current.y + delta.y })
      window.clearTimeout(snapTimerRef.current)
      snapTimerRef.current = window.setTimeout(() => {
        setAnimating(false)
        updateOffset({ x: 0, y: 0 })
        commit(target)
      }, SNAP_MS)
    },
    [commit, size, updateOffset, viewport],
  )

  /** 拖动中被打断时,把未完成的吸附动画立即落位 */
  const settlePendingSnap = useCallback(() => {
    if (!animating) return
    window.clearTimeout(snapTimerRef.current)
    setAnimating(false)
    updateOffset({ x: 0, y: 0 })
    if (placementRef.current) commit(placementRef.current, false)
  }, [animating, commit, updateOffset])

  // 初始化:量安全区 + 读取持久化位置(首次不写回)
  useEffect(() => {
    insetsRef.current = measureInsets()
    const s = size()
    const vp = viewport()
    const stored = readStored()
    const next = stored
      ? { ...stored, y: clampFabPosition(placementToPosition(stored, s, vp), s, vp).y }
      : defaultPlacement(s, vp)
    commit(next, false)
  }, [commit, size, viewport])

  // resize:重新夹取纵向位置
  useEffect(() => {
    const onResize = () => {
      insetsRef.current = measureInsets()
      const p = placementRef.current
      if (!p) return
      const s = size()
      const vp = viewport()
      commit({ ...p, y: clampFabPosition(placementToPosition(p, s, vp), s, vp).y })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [commit, size, viewport])

  // 设置页「重置位置」
  useEffect(() => {
    const onReset = () => {
      window.clearTimeout(snapTimerRef.current)
      setAnimating(false)
      updateOffset({ x: 0, y: 0 })
      commit(defaultPlacement(size(), viewport()), false)
    }
    window.addEventListener(FAB_RESET_EVENT, onReset)
    return () => window.removeEventListener(FAB_RESET_EVENT, onReset)
  }, [commit, size, updateOffset, viewport])

  // 滚动时防遮挡:只针对用户已拖拽过的浮标,按 rAF 节流
  useEffect(() => {
    const onScroll = () => {
      if (scrollRafRef.current !== undefined) return
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = undefined
        const p = placementRef.current
        if (!p?.collapsed || dragRef.current) return
        const free = freePlacement(p)
        if (Math.round(free.y) !== Math.round(p.y)) animateTo(free)
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => window.removeEventListener('scroll', onScroll, { capture: true })
  }, [animateTo, freePlacement])

  // 卸载清理
  useEffect(
    () => () => {
      window.clearTimeout(snapTimerRef.current)
      if (scrollRafRef.current !== undefined) window.cancelAnimationFrame(scrollRafRef.current)
    },
    [],
  )

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      settlePendingSnap()
      suppressClickRef.current = false
      dragRef.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false }
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    [settlePendingSnap],
  )

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      const st = dragRef.current
      if (!st || st.id !== e.pointerId) return
      const dx = e.clientX - st.startX
      const dy = e.clientY - st.startY
      if (!st.moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
        st.moved = true
        setDragging(true)
      }
      const p = placementRef.current ?? defaultPlacement(size(), viewport())
      const s = size()
      const base = placementToPosition(p, s, viewport())
      const clamped = clampFabPosition({ x: base.x + dx, y: base.y + dy }, s, viewport())
      updateOffset({ x: clamped.x - base.x, y: clamped.y - base.y })
    },
    [size, updateOffset, viewport],
  )

  const finishDrag = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      const st = dragRef.current
      if (!st || st.id !== e.pointerId) return
      dragRef.current = null
      const el = e.currentTarget
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
      if (!st.moved) {
        setDragging(false)
        return // 位移不足 6px:视为点击,交给 onClick 打开抽屉
      }
      suppressClickRef.current = true
      setDragging(false)

      const p = placementRef.current ?? defaultPlacement(size(), viewport())
      const s = size()
      const vp = viewport()
      const base = placementToPosition(p, s, vp)
      const dropped = clampFabPosition(
        { x: base.x + offsetRef.current.x, y: base.y + offsetRef.current.y },
        s,
        vp,
      )
      // 吸附最近一侧,再沿边找空位(防遮挡)
      animateTo(freePlacement(snapToNearestSide(dropped, s, vp)))
    },
    [animateTo, freePlacement, size, viewport],
  )

  const onClick = useCallback(() => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    onActivate()
  }, [onActivate])

  const style: CSSProperties = pos
    ? {
        left: pos.x,
        top: pos.y,
        right: 'auto',
        bottom: 'auto',
        transform: `translate(${offset.x}px, ${offset.y}px)`,
      }
    : { transform: `translate(${offset.x}px, ${offset.y}px)` }

  const className = [
    dragging ? 'is-dragging' : '',
    animating ? 'is-snapping' : '',
    !dragging && placement?.collapsed ? 'is-collapsed' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return {
    ref,
    style,
    className,
    onPointerDown,
    onPointerMove,
    onPointerUp: finishDrag,
    onPointerCancel: finishDrag,
    onClick,
  }
}