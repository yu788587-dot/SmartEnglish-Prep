import { useEffect, useRef, useState } from 'react'
import { Button, Modal, Select, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { clamp01, type NormRect } from '@/utils/ink-geometry'
import './papers.css'

/** 最小可用矩形(归一化);小于此保存按钮不可用。 */
const MIN_SAVE_SIZE = 0.02
/** 角控制柄命中范围(归一化)。 */
const HANDLE_HIT = 0.05

type DragMode = 'create' | 'move' | 'resize' | null

function clampRect(r: NormRect): NormRect {
  const x = clamp01(r.x)
  const y = clamp01(r.y)
  const w = Math.max(0, Math.min(r.w, 1 - x))
  const h = Math.max(0, Math.min(r.h, 1 - y))
  return { x, y, w, h }
}

export interface BoxRectEditorProps {
  open: boolean
  title: string
  imageUrl?: string
  /** 页面基准尺寸(纵横比) */
  pageWidth: number
  pageHeight: number
  /** 初始矩形(归一化);null = 新建(从空白开始拖) */
  initial: NormRect | null
  onCancel: () => void
  onSave: (box: NormRect) => void
  /** 可选:页码切换(判分答题框在多页试卷上要选页) */
  pages?: { value: number; label: string }[]
  page?: number
  onPageChange?: (page: number) => void
}

/**
 * M29:裁剪矩形编辑器(阅读篇目框 / 判分答题框共用)。
 * 在页面图上拖动新建;拖角缩放;拖内部平移。保存值为 0–1 归一化矩形。
 */
export default function BoxRectEditor({
  open,
  title,
  imageUrl,
  pageWidth,
  pageHeight,
  initial,
  onCancel,
  onSave,
  pages,
  page,
  onPageChange,
}: BoxRectEditorProps) {
  const { t } = useTranslation()
  const containerRef = useRef<HTMLDivElement>(null)
  const [rect, setRect] = useState<NormRect | null>(initial)
  const dragRef = useRef<{
    mode: DragMode
    startX: number
    startY: number
    base: NormRect | null
    anchor: { x: number; y: number } | null
  }>({ mode: null, startX: 0, startY: 0, base: null, anchor: null })
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open && !wasOpen.current) setRect(initial)
    wasOpen.current = open
  }, [open, initial])

  function toNorm(clientX: number, clientY: number): { x: number; y: number } {
    const el = containerRef.current
    if (!el) return { x: 0, y: 0 }
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return { x: 0, y: 0 }
    return { x: clamp01((clientX - r.left) / r.width), y: clamp01((clientY - r.top) / r.height) }
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const el = containerRef.current
    if (!el) return
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略 */
    }
    const p = toNorm(e.clientX, e.clientY)
    const cur = rect
    if (cur && cur.w > 0 && cur.h > 0) {
      const corners = [
        { fx: cur.x, fy: cur.y, ax: cur.x + cur.w, ay: cur.y + cur.h },
        { fx: cur.x + cur.w, fy: cur.y, ax: cur.x, ay: cur.y + cur.h },
        { fx: cur.x, fy: cur.y + cur.h, ax: cur.x + cur.w, ay: cur.y },
        { fx: cur.x + cur.w, fy: cur.y + cur.h, ax: cur.x, ay: cur.y },
      ]
      const hit = corners.find((c) => Math.abs(c.fx - p.x) < HANDLE_HIT && Math.abs(c.fy - p.y) < HANDLE_HIT)
      if (hit) {
        dragRef.current = {
          mode: 'resize',
          startX: p.x,
          startY: p.y,
          base: cur,
          anchor: { x: hit.ax, y: hit.ay },
        }
        return
      }
      if (p.x >= cur.x && p.x <= cur.x + cur.w && p.y >= cur.y && p.y <= cur.y + cur.h) {
        dragRef.current = { mode: 'move', startX: p.x, startY: p.y, base: cur, anchor: null }
        return
      }
    }
    dragRef.current = { mode: 'create', startX: p.x, startY: p.y, base: null, anchor: null }
    setRect({ x: p.x, y: p.y, w: 0, h: 0 })
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current
    if (!d.mode) return
    const p = toNorm(e.clientX, e.clientY)
    if (d.mode === 'create') {
      const x = Math.min(d.startX, p.x)
      const y = Math.min(d.startY, p.y)
      setRect(clampRect({ x, y, w: Math.abs(p.x - d.startX), h: Math.abs(p.y - d.startY) }))
    } else if (d.mode === 'move' && d.base) {
      setRect(
        clampRect({
          x: d.base.x + (p.x - d.startX),
          y: d.base.y + (p.y - d.startY),
          w: d.base.w,
          h: d.base.h,
        }),
      )
    } else if (d.mode === 'resize' && d.anchor) {
      const x = Math.min(d.anchor.x, p.x)
      const y = Math.min(d.anchor.y, p.y)
      setRect(clampRect({ x, y, w: Math.abs(p.x - d.anchor.x), h: Math.abs(p.y - d.anchor.y) }))
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    dragRef.current = { mode: null, startX: 0, startY: 0, base: null, anchor: null }
    try {
      containerRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      /* 忽略 */
    }
  }

  const canSave = !!rect && rect.w >= MIN_SAVE_SIZE && rect.h >= MIN_SAVE_SIZE

  return (
    <Modal
      open={open}
      title={title}
      onCancel={onCancel}
      width={720}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          {t('papers.box.cancel')}
        </Button>,
        <Button
          key="save"
          type="primary"
          disabled={!canSave}
          data-box-save
          onClick={() => rect && onSave(rect)}
        >
          {t('papers.box.save')}
        </Button>,
      ]}
    >
      <Typography.Text type="secondary">{t('papers.box.hint')}</Typography.Text>
      {pages && pages.length > 1 && onPageChange && (
        <div className="papers-box-page">
          <span className="papers-box-page-label">{t('papers.box.page')}</span>
          <Select
            size="small"
            value={page ?? pages[0].value}
            style={{ width: 120 }}
            onChange={onPageChange}
            options={pages}
          />
        </div>
      )}
      <div
        ref={containerRef}
        className="papers-box-editor"
        style={{ aspectRatio: `${pageWidth} / ${pageHeight}` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {imageUrl && <img src={imageUrl} alt="" draggable={false} />}
        {rect && rect.w > 0 && rect.h > 0 && (
          <div
            className="papers-box-rect"
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.w * 100}%`,
              height: `${rect.h * 100}%`,
            }}
          >
            {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
              <span
                key={corner}
                className={`papers-box-handle is-${corner}`}
                style={{
                  left: corner.includes('w') ? 0 : '100%',
                  top: corner.includes('n') ? 0 : '100%',
                }}
              />
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}