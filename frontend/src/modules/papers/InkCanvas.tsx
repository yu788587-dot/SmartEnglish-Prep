/**
 * M29:试卷手写层(Canvas 笔迹)。
 *
 * 结构:
 * - createInkEngine:画布引擎(离屏缓存 + 脏区重绘;矢量 stroke 渲染;
 *   钢笔压感/荧光笔;整笔擦除)。挂到 canvas 上,由组件驱动。
 * - PaperPageViewport:整页视窗(缩放/平移手势 + 笔迹层;整卷视图用)。
 * - SegmentWindow:篇章窗口(页面裁剪窗口 + 笔迹;阅读视图用,同一页面坐标系)。
 * - renderCropDataUrl:页面原图 + 笔迹 → 合成裁剪图(判分上传与缩略图用)。
 *
 * 坐标口径:所有笔迹按页面归一化坐标(0–1)存储,与缩放/平移解耦;
 * 笔画几何计算在 utils/ink-geometry.ts(纯函数,可单测)。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { db, LOCAL_USER_ID, newId } from '@/db'
import type { InkStroke } from '@/db/types'
import {
  clampPan,
  doubleTapZoom,
  hitTestStroke,
  panBy,
  pinchTransform,
  pressureScale,
  simplifyPoints,
  strokeBounds,
  unionRect,
  wheelZoomFactor,
  zoomAt,
  HIGHLIGHTER_WIDTH,
  type NormRect,
  type ViewTransform,
} from '@/utils/ink-geometry'

export type InkToolChoice = 'browse' | 'pen' | 'highlighter' | 'eraser'

export interface InkSettings {
  tool: InkToolChoice
  color: string
  /** 钢笔线宽(归一化,相对页宽) */
  width: number
}

export const DEFAULT_INK_SETTINGS: InkSettings = { tool: 'browse', color: '#1f2328', width: 0.0035 }

export interface InkCommitInfo {
  kind: 'add' | 'erase' | 'clear'
  /** add: 新增笔迹;erase: 被删笔迹;clear: 清空前的全部笔迹 */
  strokes: InkStroke[]
  /** 提交后的整层笔迹(父层落库/压撤销栈用) */
  next: InkStroke[]
}

export type InkCommit = (info: InkCommitInfo) => void

/** 归一化坐标 → 画布表面 CSS px 的映射(整页 origin 0/scale=页宽;篇章窗口为裁剪窗口)。 */
export interface InkSurfaceMap {
  originX: number
  originY: number
  scaleX: number
  scaleY: number
  /** 基准页宽(CSS px):线宽换算用(篇章窗口 = 页宽 × 窗口缩放比) */
  pageWidthPx: number
}

/* ————— 画布引擎 ————— */

interface InkEngineOptions {
  strokes: readonly InkStroke[]
  ink: InkSettings
  surfaceW: number
  surfaceH: number
  map: InkSurfaceMap
  bitmapScale: number
  onCommit?: InkCommit
}

interface InkEngine {
  attach(el: HTMLCanvasElement | null): void
  update(o: InkEngineOptions): void
  requestRedraw(): void
  /** 事件坐标 → 画布表面 CSS px(与页面是否被 CSS 缩放无关) */
  localPoint(clientX: number, clientY: number): { x: number; y: number } | null
  beginStroke(tool: 'pen' | 'highlighter', x: number, y: number, pressure?: number): void
  extendStroke(x: number, y: number, pressure?: number): void
  finishStroke(): void
  cancelStroke(): void
  eraseAt(x: number, y: number): void
  flushErase(): void
}

function drawStrokePx(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  map: (x: number, y: number) => { x: number; y: number },
  pageWidthPx: number,
  bitmapScale: number,
): void {
  const pts = stroke.points
  if (pts.length === 0) return
  const wPx = stroke.width * pageWidthPx * bitmapScale
  ctx.save()
  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = 0.3
    ctx.globalCompositeOperation = 'multiply'
    ctx.lineCap = 'butt'
    ctx.lineJoin = 'round'
  } else {
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
  }
  ctx.strokeStyle = stroke.color
  ctx.fillStyle = stroke.color

  if (pts.length === 1) {
    const p = map(pts[0].x, pts[0].y)
    ctx.beginPath()
    ctx.arc(p.x, p.y, Math.max(wPx / 2, 0.4), 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
    return
  }

  ctx.beginPath()
  const first = map(pts[0].x, pts[0].y)
  ctx.moveTo(first.x, first.y)
  if (stroke.tool === 'pen' && pts.length > 2) {
    // 中点二次平滑(钢笔)
    for (let i = 1; i < pts.length - 1; i++) {
      const a = map(pts[i].x, pts[i].y)
      const b = map(pts[i + 1].x, pts[i + 1].y)
      ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2)
    }
  } else {
    for (let i = 1; i < pts.length; i++) {
      const p = map(pts[i].x, pts[i].y)
      ctx.lineTo(p.x, p.y)
    }
  }
  const last = map(pts[pts.length - 1].x, pts[pts.length - 1].y)
  ctx.lineTo(last.x, last.y)
  if (stroke.tool === 'highlighter') {
    ctx.lineWidth = wPx
  } else {
    let sum = 0
    for (const p of pts) sum += pressureScale(p.p)
    ctx.lineWidth = Math.max((wPx * sum) / pts.length, 0.4)
  }
  ctx.stroke()
  ctx.restore()
}

function createInkEngine(): InkEngine {
  let opts: InkEngineOptions | null = null
  let canvas: HTMLCanvasElement | null = null
  let offscreen: HTMLCanvasElement | null = null
  let raf = 0
  let live: InkStroke | null = null
  let liveBounds: NormRect | null = null
  let pendingEraseIds = new Set<string>()
  let pendingEraseStrokes: InkStroke[] = []

  function mapper(): (x: number, y: number) => { x: number; y: number } {
    const o = opts!
    const bs = o.bitmapScale
    const m = o.map
    return (x, y) => ({ x: (x - m.originX) * m.scaleX * bs, y: (y - m.originY) * m.scaleY * bs })
  }

  function toNorm(cx: number, cy: number): { x: number; y: number } {
    const o = opts!
    return { x: o.map.originX + cx / o.map.scaleX, y: o.map.originY + cy / o.map.scaleY }
  }

  function visibleStrokes(): InkStroke[] {
    const o = opts!
    return o.strokes.filter((s) => !pendingEraseIds.has(s.id))
  }

  function syncSizes(): void {
    if (!canvas || !opts) return
    const w = Math.max(1, Math.round(opts.surfaceW * opts.bitmapScale))
    const h = Math.max(1, Math.round(opts.surfaceH * opts.bitmapScale))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    if (!offscreen) offscreen = document.createElement('canvas')
    if (offscreen.width !== w || offscreen.height !== h) {
      offscreen.width = w
      offscreen.height = h
    }
  }

  function fullRedraw(): void {
    if (!canvas || !opts) return
    syncSizes()
    const ctx = canvas.getContext('2d')
    const off = offscreen!.getContext('2d')
    if (!ctx || !off) return
    off.setTransform(1, 0, 0, 1, 0, 0)
    off.clearRect(0, 0, offscreen!.width, offscreen!.height)
    const map = mapper()
    for (const s of visibleStrokes()) drawStrokePx(off, s, map, opts.map.pageWidthPx, opts.bitmapScale)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(offscreen!, 0, 0)
    if (live) drawStrokePx(ctx, live, map, opts.map.pageWidthPx, opts.bitmapScale)
  }

  /** 脏区重绘:区域内从离屏缓存回填 + 叠加当前 live 笔画。 */
  function regionRedraw(bounds: NormRect | null): void {
    if (!canvas || !offscreen || !opts) return
    if (!bounds || bounds.w <= 0 || bounds.h <= 0) {
      fullRedraw()
      return
    }
    syncSizes()
    const map = mapper()
    const a = map(bounds.x, bounds.y)
    const b = map(bounds.x + bounds.w, bounds.y + bounds.h)
    const x = Math.max(0, Math.floor(a.x) - 2)
    const y = Math.max(0, Math.floor(a.y) - 2)
    const right = Math.min(canvas.width, Math.ceil(b.x) + 2)
    const bottom = Math.min(canvas.height, Math.ceil(b.y) + 2)
    const w = right - x
    const h = bottom - y
    if (w <= 0 || h <= 0) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(x, y, w, h)
    ctx.drawImage(offscreen, x, y, w, h, x, y, w, h)
    if (live) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(x, y, w, h)
      ctx.clip()
      drawStrokePx(ctx, live, map, opts.map.pageWidthPx, opts.bitmapScale)
      ctx.restore()
    }
  }

  return {
    attach(el) {
      canvas = el
      if (el) fullRedraw()
    },
    update(o) {
      opts = o
    },
    requestRedraw() {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        fullRedraw()
      })
    },
    localPoint(clientX, clientY) {
      if (!canvas || !opts) return null
      const r = canvas.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return null
      return {
        x: (clientX - r.left) * (opts.surfaceW / r.width),
        y: (clientY - r.top) * (opts.surfaceH / r.height),
      }
    },
    beginStroke(tool, x, y, pressure) {
      if (!opts) return
      const norm = toNorm(x, y)
      live = {
        id: newId(),
        tool,
        color: opts.ink.color,
        width: tool === 'highlighter' ? HIGHLIGHTER_WIDTH : opts.ink.width,
        points: [{ x: norm.x, y: norm.y, ...(pressure !== undefined ? { p: pressure } : {}) }],
      }
      liveBounds = strokeBounds(live)
      regionRedraw(liveBounds)
    },
    extendStroke(x, y, pressure) {
      if (!live) return
      const norm = toNorm(x, y)
      const last = live.points[live.points.length - 1]
      live.points.push({ x: norm.x, y: norm.y, ...(pressure !== undefined ? { p: pressure } : {}) })
      const prev = liveBounds
      const pb = { x: Math.min(last.x, norm.x), y: Math.min(last.y, norm.y), w: Math.abs(norm.x - last.x), h: Math.abs(norm.y - last.y) }
      liveBounds = prev ? unionRect(prev, pb) : strokeBounds(live)
      regionRedraw(liveBounds)
    },
    finishStroke() {
      if (!live || !opts) return
      const stroke: InkStroke = { ...live, points: simplifyPoints(live.points) }
      const bounds = liveBounds
      live = null
      liveBounds = null
      const off = offscreen?.getContext('2d')
      if (off) {
        drawStrokePx(off, stroke, mapper(), opts.map.pageWidthPx, opts.bitmapScale)
        regionRedraw(bounds)
      } else {
        fullRedraw()
      }
      opts.onCommit?.({ kind: 'add', strokes: [stroke], next: [...opts.strokes, stroke] })
    },
    cancelStroke() {
      if (!live) return
      const bounds = liveBounds
      live = null
      liveBounds = null
      regionRedraw(bounds)
    },
    eraseAt(x, y) {
      if (!opts) return
      const norm = toNorm(x, y)
      const hits = visibleStrokes().filter((s) => hitTestStroke(s, norm.x, norm.y))
      if (hits.length === 0) return
      for (const s of hits) {
        pendingEraseIds.add(s.id)
        pendingEraseStrokes.push(s)
      }
      fullRedraw()
    },
    flushErase() {
      if (!opts || pendingEraseIds.size === 0) return
      const removed = pendingEraseStrokes
      const ids = pendingEraseIds
      pendingEraseIds = new Set()
      pendingEraseStrokes = []
      const next = opts.strokes.filter((s) => !ids.has(s.id))
      opts.onCommit?.({ kind: 'erase', strokes: removed, next })
    },
  }
}

function useInkEngine(o: InkEngineOptions): InkEngine {
  const ref = useRef<InkEngine | null>(null)
  if (!ref.current) ref.current = createInkEngine()
  const engine = ref.current
  engine.update(o)
  useEffect(() => {
    engine.requestRedraw()
  }, [engine, o.strokes, o.map, o.bitmapScale, o.surfaceW, o.surfaceH])
  return engine
}

/* ————— 裁剪合成(判分上传 / 缩略图) ————— */

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image load failed'))
    img.src = url
  })
}

export interface CropRenderOptions {
  imageUrl?: string
  box: NormRect
  /** 页面基准显示尺寸(线宽与纵横比换算) */
  pageWidth: number
  pageHeight: number
  strokes: readonly InkStroke[]
  /** 输出最长边上限(px,默认 1200) */
  maxPx?: number
  quality?: number
}

function intersects(a: NormRect, b: NormRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

/** 页面原图 + 笔迹 → 裁剪合成图(dataURL,JPEG)。 */
export async function renderCropDataUrl(o: CropRenderOptions): Promise<string> {
  const baseW = Math.max(1, o.box.w * o.pageWidth)
  const baseH = Math.max(1, o.box.h * o.pageHeight)
  const max = o.maxPx ?? 1200
  const k = Math.min(1, max / Math.max(baseW, baseH))
  const w = Math.max(2, Math.round(baseW * k))
  const h = Math.max(2, Math.round(baseH * k))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas unavailable')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  if (o.imageUrl) {
    const img = await loadImage(o.imageUrl)
    const sf = w / baseW
    ctx.drawImage(
      img,
      o.box.x * o.pageWidth * sf,
      o.box.y * o.pageHeight * sf,
      baseW * sf,
      baseH * sf,
      0,
      0,
      w,
      h,
    )
  }
  const sf = w / baseW
  const map = (x: number, y: number) => ({
    x: (x - o.box.x) * o.pageWidth * sf,
    y: (y - o.box.y) * o.pageHeight * sf,
  })
  for (const s of o.strokes) {
    if (!intersects(strokeBounds(s), o.box)) continue
    drawStrokePx(ctx, s, map, o.pageWidth * sf, 1)
  }
  return canvas.toDataURL('image/jpeg', o.quality ?? 0.85)
}

/* ————— 整页视窗(整卷视图) ————— */

interface GestureState {
  kind: 'pan' | 'pinch' | 'scroll'
  startTransform: ViewTransform
  x: number
  y: number
  dist: number
}

export interface PaperPageViewportProps {
  /** 页面在 scale=1 时的显示尺寸(CSS px) */
  width: number
  height: number
  imageUrl?: string
  /** 无图页面(文本块)内容 */
  children?: ReactNode
  strokes: readonly InkStroke[]
  ink: InkSettings
  readOnly?: boolean
  transform: ViewTransform
  onTransformChange: (t: ViewTransform) => void
  onCommit?: InkCommit
  /** 缩放后的视窗最大高度(px;scale=1 不裁剪整页) */
  maxViewportHeight: number
}

export function PaperPageViewport({
  width,
  height,
  imageUrl,
  children,
  strokes,
  ink,
  readOnly = false,
  transform,
  onTransformChange,
  onCommit,
  maxViewportHeight,
}: PaperPageViewportProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const pointersRef = useRef(new Map<number, { type: string; x: number; y: number; at: number }>())
  const gestureRef = useRef<GestureState | null>(null)
  const drawPointerRef = useRef<number | null>(null)
  const drawModeRef = useRef<'draw' | 'erase' | null>(null)
  const lastPenAtRef = useRef(0)
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null)

  const viewportH =
    transform.scale > 1 ? Math.min(height * transform.scale, maxViewportHeight) : height * transform.scale

  const map = useMemo<InkSurfaceMap>(
    () => ({ originX: 0, originY: 0, scaleX: width, scaleY: height, pageWidthPx: width }),
    [width, height],
  )

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const [bitmapScale, setBitmapScale] = useState(dpr)
  useEffect(() => {
    const step = Math.min(2, Math.max(1, Math.round(transform.scale * 10) / 10))
    const target = dpr * step
    const id = window.setTimeout(() => setBitmapScale(target), 120)
    return () => window.clearTimeout(id)
  }, [transform.scale, dpr])

  const engine = useInkEngine({
    strokes,
    ink,
    surfaceW: width,
    surfaceH: height,
    map,
    bitmapScale,
    onCommit: readOnly ? undefined : onCommit,
  })
  const attachCanvas = useCallback((el: HTMLCanvasElement | null) => engine.attach(el), [engine])

  // 视口收敛:缩放/视窗变化后把平移拉回合法范围(相等即不再触发,避免死循环)
  useEffect(() => {
    const c = clampPan(transform, width, viewportH, width, height)
    if (c.tx !== transform.tx || c.ty !== transform.ty || c.scale !== transform.scale) {
      onTransformChange(c)
    }
  }, [transform, viewportH, width, height, onTransformChange])

  const refs = useRef({ transform, viewportH, width, height, maxViewportHeight, ink, readOnly, onCommit })
  refs.current = { transform, viewportH, width, height, maxViewportHeight, ink, readOnly, onCommit }

  const applyTransform = useCallback(
    (t: ViewTransform) => {
      const r = refs.current
      onTransformChange(clampPan(t, r.width, r.viewportH, r.width, r.height))
    },
    [onTransformChange],
  )

  // 滚轮缩放(ctrl/⌘ + 滚轮;普通滚轮交给页面滚动),需 native 监听以 preventDefault
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const t = refs.current.transform
      const factor = wheelZoomFactor(e.deltaY)
      applyTransform(zoomAt(t, t.scale * factor, e.clientX - r.left, e.clientY - r.top))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [applyTransform])

  const canDraw = !readOnly && !!onCommit && ink.tool !== 'browse'

  function touchList() {
    return [...pointersRef.current.values()].filter((p) => p.type === 'touch')
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const el = viewportRef.current
    if (!el) return
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* 某些环境不支持捕获:不致命 */
    }
    pointersRef.current.set(e.pointerId, { type: e.pointerType, x: e.clientX, y: e.clientY, at: Date.now() })
    if (e.pointerType === 'pen') lastPenAtRef.current = Date.now()

    const touches = touchList()
    if (touches.length >= 2) {
      // 双指:取消当前笔画,进入捏合
      engine.cancelStroke()
      drawPointerRef.current = null
      drawModeRef.current = null
      const [a, b] = touches
      gestureRef.current = {
        kind: 'pinch',
        startTransform: refs.current.transform,
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        dist: Math.hypot(a.x - b.x, a.y - b.y),
      }
      return
    }

    // 手掌误触:笔活跃或刚离开时忽略触摸
    const penActive = [...pointersRef.current.values()].some((p) => p.type === 'pen')
    if (e.pointerType === 'touch' && (penActive || Date.now() - lastPenAtRef.current < 700)) {
      return
    }

    if (canDraw && !readOnly) {
      const p = engine.localPoint(e.clientX, e.clientY)
      if (p) {
        if (ink.tool === 'eraser') {
          drawPointerRef.current = e.pointerId
          drawModeRef.current = 'erase'
          engine.eraseAt(p.x, p.y)
        } else {
          drawPointerRef.current = e.pointerId
          drawModeRef.current = 'draw'
          engine.beginStroke(
            ink.tool === 'highlighter' ? 'highlighter' : 'pen',
            p.x,
            p.y,
            e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined,
          )
        }
        return
      }
    }

    // 平移:仅放大后生效;1× 时触摸做页面滚动穿透
    gestureRef.current = {
      kind: refs.current.transform.scale > 1 ? 'pan' : 'scroll',
      startTransform: refs.current.transform,
      x: e.clientX,
      y: e.clientY,
      dist: 0,
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const rec = pointersRef.current.get(e.pointerId)
    if (rec) {
      rec.x = e.clientX
      rec.y = e.clientY
    }
    const g = gestureRef.current
    if (g?.kind === 'pinch') {
      const touches = touchList()
      if (touches.length >= 2) {
        const [a, b] = touches
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        const dist = Math.hypot(a.x - b.x, a.y - b.y)
        const r = refs.current
        const factor = g.dist > 0 ? dist / g.dist : 1
        const startMid = { x: g.x, y: g.y }
        const viewportRect = viewportRef.current?.getBoundingClientRect()
        const localMid = viewportRect
          ? { x: mid.x - viewportRect.left, y: mid.y - viewportRect.top }
          : mid
        const localStartMid = viewportRect
          ? { x: startMid.x - viewportRect.left, y: startMid.y - viewportRect.top }
          : startMid
        applyTransform(
          pinchTransform(g.startTransform, localStartMid, localMid, factor, r.width, r.height),
        )
      }
      return
    }
    if (g && (g.kind === 'pan' || g.kind === 'scroll')) {
      if (g.kind === 'scroll') {
        window.scrollBy(0, -(e.clientY - g.y))
        g.y = e.clientY
      } else {
        applyTransform(panBy(g.startTransform, e.clientX - g.x, e.clientY - g.y))
      }
      return
    }
    if (drawPointerRef.current === e.pointerId) {
      const native = e.nativeEvent
      const points: { x: number; y: number; pressure: number }[] = []
      if (typeof native.getCoalescedEvents === 'function') {
        for (const ce of native.getCoalescedEvents()) {
          points.push({ x: ce.clientX, y: ce.clientY, pressure: ce.pressure })
        }
      }
      if (points.length === 0) points.push({ x: e.clientX, y: e.clientY, pressure: e.pressure })
      for (const pt of points) {
        const p = engine.localPoint(pt.x, pt.y)
        if (!p) continue
        if (drawModeRef.current === 'erase') engine.eraseAt(p.x, p.y)
        else engine.extendStroke(p.x, p.y, pt.pressure > 0 ? pt.pressure : undefined)
      }
    }
  }

  function finishPointer(e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const start = pointersRef.current.get(e.pointerId)
    pointersRef.current.delete(e.pointerId)
    if (drawPointerRef.current === e.pointerId) {
      if (drawModeRef.current === 'erase') engine.flushErase()
      else if (!cancelled) engine.finishStroke()
      else engine.cancelStroke()
      drawPointerRef.current = null
      drawModeRef.current = null
    }
    const g = gestureRef.current
    if (g) {
      const touches = touchList()
      if (g.kind === 'pinch' && touches.length === 1) {
        gestureRef.current = {
          kind: refs.current.transform.scale > 1 ? 'pan' : 'scroll',
          startTransform: refs.current.transform,
          x: touches[0].x,
          y: touches[0].y,
          dist: 0,
        }
      } else if (touches.length === 0) {
        gestureRef.current = null
      }
    }
    // 双击/双指双击缩放:轻点且无拖动
    if (!cancelled && e.pointerType === 'touch' && start && drawModeRef.current === null) {
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y)
      if (moved < 24) {
        const now = Date.now()
        const last = lastTapRef.current
        if (last && now - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 32) {
          const r = refs.current
          const rect = viewportRef.current?.getBoundingClientRect()
          const ax = rect ? e.clientX - rect.left : e.clientX
          const ay = rect ? e.clientY - rect.top : e.clientY
          applyTransform(doubleTapZoom(r.transform, r.width, r.viewportH, r.width, r.height, ax, ay))
          lastTapRef.current = null
        } else {
          lastTapRef.current = { t: now, x: e.clientX, y: e.clientY }
        }
      }
    }
  }

  function onDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    const r = refs.current
    const rect = viewportRef.current?.getBoundingClientRect()
    const ax = rect ? e.clientX - rect.left : e.clientX
    const ay = rect ? e.clientY - rect.top : e.clientY
    applyTransform(doubleTapZoom(r.transform, r.width, r.viewportH, r.width, r.height, ax, ay))
  }

  return (
    <div
      ref={viewportRef}
      className={`papers-vp${ink.tool !== 'browse' && !readOnly ? ' is-ink' : ''}${
        ink.tool === 'eraser' && !readOnly ? ' is-eraser' : ''
      }`}
      style={{ height: viewportH }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
      onDoubleClick={onDoubleClick}
    >
      <div
        className="papers-vp-stage"
        style={{
          width,
          height,
          transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})`,
        }}
      >
        {imageUrl ? (
          <img className="papers-vp-img" src={imageUrl} alt="" draggable={false} />
        ) : (
          <div className="papers-vp-text" style={{ width, height }}>
            {children}
          </div>
        )}
        <canvas ref={attachCanvas} className="papers-ink" style={{ width, height }} />
      </div>
    </div>
  )
}

/* ————— 篇章窗口(阅读视图:同一页面坐标系的裁剪视窗) ————— */

export interface SegmentWindowProps {
  box: NormRect
  pageWidth: number
  pageHeight: number
  imageUrl?: string
  strokes: readonly InkStroke[]
  ink: InkSettings
  readOnly?: boolean
  onCommit?: InkCommit
  /** 窗口显示宽(CSS px) */
  winWidth: number
}

export function SegmentWindow({
  box,
  pageWidth,
  pageHeight,
  imageUrl,
  strokes,
  ink,
  readOnly = false,
  onCommit,
  winWidth,
}: SegmentWindowProps) {
  const sf = winWidth / (box.w * pageWidth)
  const winH = Math.max(24, box.h * pageHeight * sf)
  const imgW = pageWidth * sf
  const imgH = pageHeight * sf

  const map = useMemo<InkSurfaceMap>(
    () => ({
      originX: box.x,
      originY: box.y,
      scaleX: sf * pageWidth,
      scaleY: sf * pageHeight,
      pageWidthPx: sf * pageWidth,
    }),
    [box.x, box.y, sf, pageWidth, pageHeight],
  )

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const engine = useInkEngine({
    strokes,
    ink,
    surfaceW: winWidth,
    surfaceH: winH,
    map,
    bitmapScale: dpr,
    onCommit: readOnly ? undefined : onCommit,
  })
  const attachCanvas = useCallback((el: HTMLCanvasElement | null) => engine.attach(el), [engine])

  const pointersRef = useRef<Map<number, { mode: 'draw' | 'erase' }>>(new Map())

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (readOnly || !onCommit || ink.tool === 'browse') return
    const p = engine.localPoint(e.clientX, e.clientY)
    if (!p) return
    const el = e.currentTarget
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略 */
    }
    if (ink.tool === 'eraser') {
      pointersRef.current.set(e.pointerId, { mode: 'erase' })
      engine.eraseAt(p.x, p.y)
    } else {
      pointersRef.current.set(e.pointerId, { mode: 'draw' })
      engine.beginStroke(
        ink.tool === 'highlighter' ? 'highlighter' : 'pen',
        p.x,
        p.y,
        e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined,
      )
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const rec = pointersRef.current.get(e.pointerId)
    if (!rec) return
    const p = engine.localPoint(e.clientX, e.clientY)
    if (!p) return
    if (rec.mode === 'erase') engine.eraseAt(p.x, p.y)
    else engine.extendStroke(p.x, p.y, e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined)
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const rec = pointersRef.current.get(e.pointerId)
    if (!rec) return
    pointersRef.current.delete(e.pointerId)
    if (rec.mode === 'erase') engine.flushErase()
    else engine.finishStroke()
  }

  return (
    <div
      className="papers-seg-window"
      style={{ width: winWidth, height: winH }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {imageUrl && (
        <img
          className="papers-seg-img"
          src={imageUrl}
          alt=""
          draggable={false}
          style={{ width: imgW, height: imgH, left: -box.x * imgW, top: -box.y * imgH }}
        />
      )}
      <canvas ref={attachCanvas} className="papers-ink" style={{ width: winWidth, height: winH }} />
    </div>
  )
}

/* ————— 笔迹图层状态(加载 / 提交 / 撤销重做 / 防抖落库) ————— */

interface InkOp {
  layerKey: string
  kind: InkCommitInfo['kind']
  /** add: 新增;erase: 被删;clear: 清空前的全部(撤销时恢复) */
  strokes: InkStroke[]
}

const HISTORY_CAP = 60

function layerKeyOf(pageIndex: number): string {
  return `page:${pageIndex}`
}

function applyOp(layers: Record<string, InkStroke[]>, op: InkOp): Record<string, InkStroke[]> {
  const cur = layers[op.layerKey] ?? []
  let next: InkStroke[]
  if (op.kind === 'add') {
    const ids = new Set(cur.map((s) => s.id))
    next = [...cur, ...op.strokes.filter((s) => !ids.has(s.id))]
  } else if (op.kind === 'erase') {
    const ids = new Set(op.strokes.map((s) => s.id))
    next = cur.filter((s) => !ids.has(s.id))
  } else {
    next = []
  }
  return { ...layers, [op.layerKey]: next }
}

function inverseOp(op: InkOp): InkOp {
  if (op.kind === 'add') return { layerKey: op.layerKey, kind: 'erase', strokes: op.strokes }
  return { layerKey: op.layerKey, kind: 'add', strokes: op.strokes }
}

export interface InkLayersApi {
  ready: boolean
  getStrokes: (pageIndex: number) => readonly InkStroke[]
  commit: (pageIndex: number, info: InkCommitInfo) => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  /** 是否有任何笔迹(清空按钮可用性) */
  hasInk: boolean
  /** 清空全部页(一次提交,可撤销) */
  clearAll: (pageCount: number) => void
}

/**
 * 试卷笔迹图层:按页加载/合并本地 Dexie,提交后防抖落库(离开页面前强制冲刷)。
 * 撤销/重做栈只存操作(矢量数据小),上限 60 步。
 */
export function useInkLayers(paperId: string): InkLayersApi {
  const [layers, setLayers] = useState<Record<string, InkStroke[]>>({})
  const [ready, setReady] = useState(false)
  const [undoStack, setUndoStack] = useState<InkOp[][]>([])
  const [redoStack, setRedoStack] = useState<InkOp[][]>([])

  const layersRef = useRef(layers)
  layersRef.current = layers
  const idsRef = useRef<Record<string, string>>({})
  const dirtyRef = useRef(new Set<string>())

  useEffect(() => {
    let cancelled = false
    setReady(false)
    void (async () => {
      const rows = await db.inkLayers.where('paperId').equals(paperId).toArray()
      if (cancelled) return
      const next: Record<string, InkStroke[]> = {}
      for (const row of rows) {
        next[row.layerKey] = row.strokes
        idsRef.current[row.layerKey] = row.id
      }
      setLayers(next)
      setUndoStack([])
      setRedoStack([])
      setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [paperId])

  const flush = useCallback(async () => {
    const keys = [...dirtyRef.current]
    if (keys.length === 0) return
    dirtyRef.current.clear()
    const now = new Date().toISOString()
    for (const key of keys) {
      const strokes = layersRef.current[key] ?? []
      const id = idsRef.current[key] ?? newId()
      idsRef.current[key] = id
      await db.inkLayers.put({
        id,
        userId: LOCAL_USER_ID,
        paperId,
        layerKey: key,
        strokes,
        updatedAt: now,
      })
    }
  }, [paperId])

  const flushRef = useRef(flush)
  flushRef.current = flush
  useEffect(
    () => () => {
      void flushRef.current()
    },
    [],
  )

  useEffect(() => {
    if (!ready || dirtyRef.current.size === 0) return
    const timer = window.setTimeout(() => {
      void flush()
    }, 600)
    return () => window.clearTimeout(timer)
  }, [layers, ready, flush])

  const applyAndTrack = useCallback((ops: InkOp[]) => {
    setLayers((prev) => {
      let next = prev
      for (const op of ops) next = applyOp(next, op)
      return next
    })
    for (const op of ops) dirtyRef.current.add(op.layerKey)
  }, [])

  const commit = useCallback(
    (pageIndex: number, info: InkCommitInfo) => {
      const op: InkOp = {
        layerKey: layerKeyOf(pageIndex),
        kind: info.kind,
        strokes: info.strokes,
      }
      applyAndTrack([op])
      setUndoStack((prev) => {
        const next = [...prev, [op]]
        return next.length > HISTORY_CAP ? next.slice(next.length - HISTORY_CAP) : next
      })
      setRedoStack([])
    },
    [applyAndTrack],
  )

  const undo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev
      const entry = prev[prev.length - 1]
      applyAndTrack(entry.map(inverseOp))
      setRedoStack((r) => [...r, entry])
      return prev.slice(0, -1)
    })
  }, [applyAndTrack])

  const redo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev
      const entry = prev[prev.length - 1]
      applyAndTrack(entry)
      setUndoStack((u) => [...u, entry])
      return prev.slice(0, -1)
    })
  }, [applyAndTrack])

  const clearAll = useCallback(
    (pageCount: number) => {
      const ops: InkOp[] = []
      for (let i = 0; i < pageCount; i++) {
        const key = layerKeyOf(i)
        const strokes = layersRef.current[key] ?? []
        if (strokes.length === 0) continue
        ops.push({ layerKey: key, kind: 'clear', strokes: [...strokes] })
      }
      if (ops.length === 0) return
      applyAndTrack(ops)
      setUndoStack((prev) => {
        const next = [...prev, ops]
        return next.length > HISTORY_CAP ? next.slice(next.length - HISTORY_CAP) : next
      })
      setRedoStack([])
    },
    [applyAndTrack],
  )

  const getStrokes = useCallback(
    (pageIndex: number): readonly InkStroke[] => layers[layerKeyOf(pageIndex)] ?? [],
    [layers],
  )

  return {
    ready,
    getStrokes,
    commit,
    undo,
    redo,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    hasInk: Object.values(layers).some((s) => s.length > 0),
    clearAll,
  }
}