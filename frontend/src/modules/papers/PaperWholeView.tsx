import { useCallback, useEffect, useRef, useState } from 'react'
import { Slider, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type { InkStroke, PaperBlock, PaperPage } from '@/db/types'
import {
  clampPan,
  zoomAt,
  MAX_SCALE,
  MIN_SCALE,
  type ViewTransform,
} from '@/utils/ink-geometry'
import {
  PaperPageViewport,
  type InkCommitInfo,
  type InkSettings,
} from './InkCanvas'
import './papers.css'

const DEFAULT_BROWSE: InkSettings = { tool: 'browse', color: '#1f2328', width: 0.0035 }

/** 页面图片 objectURL + 原图尺寸(纵横比推算用)。阅读视图/判分缩略图共用。 */
export function usePageImages(pages: readonly PaperPage[]) {
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [sizes, setSizes] = useState<Record<string, { w: number; h: number }>>({})
  useEffect(() => {
    const next: Record<string, string> = {}
    for (const page of pages) {
      if (page.imageBlob) next[String(page.index)] = URL.createObjectURL(page.imageBlob)
    }
    setUrls(next)
    let cancelled = false
    const collected: Record<string, { w: number; h: number }> = {}
    const entries = Object.entries(next)
    if (entries.length === 0) {
      setSizes({})
    } else {
      let pending = entries.length
      for (const [key, url] of entries) {
        const img = new Image()
        img.onload = () => {
          if (cancelled) return
          collected[key] = {
            w: img.naturalWidth > 0 ? img.naturalWidth : 1000,
            h: img.naturalHeight > 0 ? img.naturalHeight : 1414,
          }
          if (--pending === 0) setSizes({ ...collected })
        }
        img.onerror = () => {
          if (cancelled) return
          collected[key] = { w: 1000, h: 1414 }
          if (--pending === 0) setSizes({ ...collected })
        }
        img.src = url
      }
    }
    return () => {
      cancelled = true
      for (const url of Object.values(next)) URL.revokeObjectURL(url)
    }
  }, [pages])
  return { urls, sizes }
}

/** 容器内容宽(减去卡片左右 padding 24px×2)。阅读视图共用。 */
export function useContentWidth(rootRef: React.RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => setWidth(Math.max(240, el.clientWidth - 48))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [rootRef])
  return width
}

/** 无图页面(文本块):量出自身高度,供视窗与笔迹层定尺寸。 */
function MeasuredBlocks({ blocks, onSize }: { blocks: readonly PaperBlock[]; onSize: (h: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const report = () => onSize(el.scrollHeight)
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [onSize])
  return (
    <div ref={ref} className="papers-vp-blocks">
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} />
      ))}
    </div>
  )
}

export interface WholeViewInk {
  settings: InkSettings
  readOnly?: boolean
  /** 页面 → 该页笔迹(同一页面坐标系;阅读视图共见) */
  getStrokes: (pageIndex: number) => readonly InkStroke[]
  onCommit: (pageIndex: number, info: InkCommitInfo) => void
}

export interface PaperWholeViewProps {
  pages: readonly PaperPage[]
  /** 底部说明(如「切到切分视图作答」);不传则不渲染 */
  hint?: string
  /** 是否显示缩放条 + 手势(默认开启,0.5–4×) */
  zoomable?: boolean
  /** M29:笔迹层(传则每页可手写;不传为纯查看) */
  ink?: WholeViewInk
}

const FALLBACK_PAGE = { w: 1000, h: 1414 }

/**
 * 整卷查看(M28 抽出为公共组件;M29 升级为手势视窗 + 手写层):
 * 分页渲染扫描原图(滚轮/双指/双击缩放、放大后拖拽平移)或文本块。
 * 试卷页与答案页共用,保证「与试卷显示模块一样」。
 */
export default function PaperWholeView({ pages, hint, zoomable = true, ink }: PaperWholeViewProps) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  const contentW = useContentWidth(rootRef)
  const { urls, sizes } = usePageImages(pages)

  const [scale, setScale] = useState(1)
  const [pans, setPans] = useState<Record<string, { tx: number; ty: number }>>({})
  const [maxVh, setMaxVh] = useState(() =>
    typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.82) : 720,
  )

  useEffect(() => {
    const onResize = () => setMaxVh(Math.round(window.innerHeight * 0.82))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const refs = useRef({ scale, pans, sizes, contentW, maxVh })
  refs.current = { scale, pans, sizes, contentW, maxVh }

  const heightFor = useCallback((pageIndex: number): number => {
    const r = refs.current
    const size = r.sizes[String(pageIndex)]
    if (!size) return FALLBACK_PAGE.h * (r.contentW / FALLBACK_PAGE.w)
    return (r.contentW * size.h) / size.w
  }, [])

  const handlePageTransform = useCallback((pageIndex: number, next: ViewTransform) => {
    const r = refs.current
    const prevScale = r.scale
    setPans((prev) => {
      const out: Record<string, { tx: number; ty: number }> = { ...prev }
      out[String(pageIndex)] = { tx: next.tx, ty: next.ty }
      if (next.scale !== prevScale) {
        for (const page of pages) {
          const i = page.index
          if (i === pageIndex) continue
          const h = heightFor(i)
          const vh = next.scale > 1 ? Math.min(h * next.scale, r.maxVh) : h * next.scale
          const cur: ViewTransform = {
            scale: prevScale,
            tx: prev[String(i)]?.tx ?? 0,
            ty: prev[String(i)]?.ty ?? 0,
          }
          const clamped = clampPan(
            zoomAt(cur, next.scale, r.contentW / 2, vh / 2),
            r.contentW,
            vh,
            r.contentW,
            h,
          )
          out[String(i)] = { tx: clamped.tx, ty: clamped.ty }
        }
      }
      return out
    })
    if (next.scale !== prevScale) setScale(next.scale)
  }, [pages, heightFor])

  const applyScale = useCallback(
    (next: number) => {
      const r = refs.current
      setPans((prev) => {
        const out: Record<string, { tx: number; ty: number }> = { ...prev }
        for (const page of pages) {
          const i = page.index
          const h = heightFor(i)
          const vh = next > 1 ? Math.min(h * next, r.maxVh) : h * next
          const cur: ViewTransform = {
            scale: r.scale,
            tx: prev[String(i)]?.tx ?? 0,
            ty: prev[String(i)]?.ty ?? 0,
          }
          const clamped = clampPan(
            zoomAt(cur, next, r.contentW / 2, vh / 2),
            r.contentW,
            vh,
            r.contentW,
            h,
          )
          out[String(i)] = { tx: clamped.tx, ty: clamped.ty }
        }
        return out
      })
      setScale(next)
    },
    [pages, heightFor],
  )

  const [textHeights, setTextHeights] = useState<Record<number, number>>({})

  const onTextMeasured = useCallback((pageIndex: number, h: number) => {
    setTextHeights((prev) =>
      Math.abs((prev[pageIndex] ?? 0) - h) < 1 ? prev : { ...prev, [pageIndex]: h },
    )
  }, [])

  return (
    <div className="papers-whole" ref={rootRef}>
      {zoomable && (
        <div className="papers-zoom">
          <span className="papers-zoom-label">{t('papers.work.zoom')}</span>
          <Slider
            min={MIN_SCALE}
            max={MAX_SCALE}
            step={0.1}
            value={Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))}
            onChange={(v) => applyScale(v)}
            style={{ width: 140 }}
            tooltip={{ formatter: (v) => `${Math.round((v ?? 1) * 100)}%` }}
          />
          <span className="papers-zoom-value">{Math.round(scale * 100)}%</span>
          <span className="papers-zoom-hint">{t('papers.work.gestureHint')}</span>
        </div>
      )}
      {contentW > 0 &&
        pages.map((page) => {
          const imageUrl = urls[String(page.index)]
          const height = imageUrl
            ? heightFor(page.index)
            : (textHeights[page.index] ?? FALLBACK_PAGE.h * (contentW / FALLBACK_PAGE.w))
          const pan = pans[String(page.index)]
          const transform: ViewTransform = {
            scale,
            tx: pan?.tx ?? 0,
            ty: pan?.ty ?? 0,
          }
          return (
            <section key={page.index} className="papers-page-card">
              <div className="papers-page-label">{t('papers.work.pageLabel', { n: page.index + 1 })}</div>
              <PaperPageViewport
                width={contentW}
                height={height}
                imageUrl={imageUrl}
                strokes={ink ? ink.getStrokes(page.index) : []}
                ink={ink ? ink.settings : DEFAULT_BROWSE}
                readOnly={!ink || ink.readOnly}
                transform={transform}
                onTransformChange={(t2) => handlePageTransform(page.index, t2)}
                onCommit={ink ? (info) => ink.onCommit(page.index, info) : undefined}
                maxViewportHeight={maxVh}
              >
                <MeasuredBlocks
                  blocks={page.blocks}
                  onSize={(h) => onTextMeasured(page.index, h)}
                />
              </PaperPageViewport>
            </section>
          )
        })}
      {hint && (
        <Typography.Text type="secondary" className="papers-whole-hint">
          {hint}
        </Typography.Text>
      )}
    </div>
  )
}

/** 卷面块渲染:标题/说明/篇章/题干/图片占位。切分视图亦复用。 */
export function BlockView({ block }: { block: PaperBlock }) {
  switch (block.kind) {
    case 'heading':
      return <h3 className="papers-block-heading">{block.text}</h3>
    case 'instructions':
      return <p className="papers-block-instructions">{block.text}</p>
    case 'passage':
      return <p className="papers-block-passage">{block.text}</p>
    case 'question':
      return <p className="papers-block-question">{block.text}</p>
    case 'image':
      return <p className="papers-block-image">[图]</p>
    default:
      return <p>{block.text}</p>
  }
}