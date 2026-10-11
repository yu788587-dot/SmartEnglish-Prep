import { useRef, useState } from 'react'
import { Button, Popconfirm, Select, Spin, Typography, message } from 'antd'
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CompressOutlined,
  ExpandOutlined,
  EditOutlined,
  PlusOutlined,
  ScanOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db, LOCAL_USER_ID, newId } from '@/db'
import type { InkStroke, PaperPage, ReadingSegment, SegmentBox } from '@/db/types'
import type { NormRect } from '@/utils/ink-geometry'
import { analyzePageImage } from '@/utils/paper-layout'
import { SegmentWindow, type InkCommitInfo, type InkSettings } from './InkCanvas'
import BoxRectEditor from './BoxRectEditor'
import { useContentWidth, usePageImages } from './PaperWholeView'
import './papers.css'

export interface PaperReadingViewProps {
  paperId: string
  pages: readonly PaperPage[]
  /** 按 seq 排序后的篇目 */
  segments: readonly ReadingSegment[]
  ink: InkSettings
  getStrokes: (pageIndex: number) => readonly InkStroke[]
  onCommit: (pageIndex: number, info: InkCommitInfo) => void
}

function toBox(seg: ReadingSegment): NormRect {
  return { x: seg.box.x, y: seg.box.y, w: seg.box.w, h: seg.box.h }
}

function unionBox(a: SegmentBox, b: SegmentBox): SegmentBox {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const right = Math.max(a.x + a.w, b.x + b.w)
  const bottom = Math.max(a.y + a.h, b.y + b.h)
  return { page: a.page, x, y, w: right - x, h: bottom - y }
}

/**
 * M29:阅读视图 —— 试卷裁出的阅读篇目按序浏览(每篇一个页面裁剪窗口 + 笔迹层)。
 * 编辑模式:自动检测 / 拖框调整 / 新增 / 合并 / 拆分 / 上下移 / 删除。
 * 篇目为本地结构数据(readingSegments 表),不进 JSON 备份。
 */
export default function PaperReadingView({
  paperId,
  pages,
  segments,
  ink,
  getStrokes,
  onCommit,
}: PaperReadingViewProps) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  const contentW = useContentWidth(rootRef)
  const { urls, sizes } = usePageImages(pages)

  const [detecting, setDetecting] = useState(false)
  const [editing, setEditing] = useState(false)
  const [adjusting, setAdjusting] = useState<ReadingSegment | null>(null)
  const [addPage, setAddPage] = useState(0)
  const [addOpen, setAddOpen] = useState(false)

  function heightFor(pageIndex: number): number {
    const size = sizes[String(pageIndex)]
    const w = contentW || 640
    if (!size) return w * 1.414
    return (w * size.h) / size.w
  }

  /** 按当前库内 seq 重排为 1..n(所有结构操作后调用,DB 权威)。 */
  async function renumberAll(): Promise<void> {
    await db.transaction('rw', db.readingSegments, async () => {
      const rows = await db.readingSegments.where('paperId').equals(paperId).toArray()
      rows.sort((a, b) => a.seq - b.seq)
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].seq !== i + 1) await db.readingSegments.update(rows[i].id, { seq: i + 1 })
      }
    })
  }

  async function runDetect() {
    if (detecting) return
    setDetecting(true)
    try {
      const boxes: { page: number; box: SegmentBox }[] = []
      let missing = 0
      for (const page of pages) {
        if (!page.imageBlob) {
          missing += 1
          continue
        }
        const detected = await analyzePageImage(page.imageBlob)
        for (const b of detected) {
          boxes.push({
            page: page.index,
            box: { page: page.index, x: b.x, y: b.y, w: b.w, h: b.h },
          })
        }
      }
      const now = new Date().toISOString()
      await db.transaction('rw', db.readingSegments, async () => {
        await db.readingSegments.where('paperId').equals(paperId).delete()
        let seq = 1
        for (const item of boxes) {
          await db.readingSegments.put({
            id: newId(),
            userId: LOCAL_USER_ID,
            paperId,
            seq: seq++,
            box: item.box,
            source: 'auto',
            createdAt: now,
          })
        }
      })
      if (boxes.length === 0) message.info(t('papers.read.detectEmpty'))
      else message.success(t('papers.read.detected', { n: boxes.length }))
      if (missing > 0) message.warning(t('papers.read.imageMissing', { n: missing }))
    } finally {
      setDetecting(false)
    }
  }

  async function saveAdjusted(box: NormRect) {
    if (!adjusting) return
    await db.readingSegments.update(adjusting.id, {
      box: { page: adjusting.box.page, ...box },
      source: 'manual',
    })
    setAdjusting(null)
  }

  async function addSegment(box: NormRect) {
    const maxSeq = segments.reduce((m, s) => Math.max(m, s.seq), 0)
    await db.readingSegments.put({
      id: newId(),
      userId: LOCAL_USER_ID,
      paperId,
      seq: maxSeq + 1,
      box: { page: addPage, ...box },
      source: 'manual',
      createdAt: new Date().toISOString(),
    })
    setAddOpen(false)
  }

  async function removeSegment(id: string) {
    await db.readingSegments.delete(id)
    await renumberAll()
  }

  async function move(index: number, dir: -1 | 1) {
    const target = index + dir
    if (target < 0 || target >= segments.length) return
    const a = segments[index]
    const b = segments[target]
    await db.transaction('rw', db.readingSegments, async () => {
      await db.readingSegments.update(a.id, { seq: b.seq })
      await db.readingSegments.update(b.id, { seq: a.seq })
    })
    await renumberAll()
  }

  async function mergeWithPrev(index: number) {
    if (index === 0) return
    const cur = segments[index]
    const prev = segments[index - 1]
    if (cur.box.page !== prev.box.page) {
      message.warning(t('papers.read.mergeCrossPage'))
      return
    }
    const merged = unionBox(prev.box, cur.box)
    await db.transaction('rw', db.readingSegments, async () => {
      await db.readingSegments.update(prev.id, { box: merged, source: 'manual' })
      await db.readingSegments.delete(cur.id)
    })
    await renumberAll()
  }

  async function splitSegment(seg: ReadingSegment) {
    const half = seg.box.h / 2
    const lower: SegmentBox = {
      page: seg.box.page,
      x: seg.box.x,
      y: seg.box.y + half,
      w: seg.box.w,
      h: half,
    }
    await db.transaction('rw', db.readingSegments, async () => {
      await db.readingSegments.update(seg.id, { box: { ...seg.box, h: half }, source: 'manual' })
      await db.readingSegments.put({
        id: newId(),
        userId: LOCAL_USER_ID,
        paperId,
        seq: seg.seq + 0.5,
        box: lower,
        source: 'manual',
        createdAt: new Date().toISOString(),
      })
    })
    await renumberAll()
  }

  return (
    <div className="papers-reading" ref={rootRef}>
      <div className="papers-reading-head">
        <span className="papers-reading-count">{t('papers.read.count', { n: segments.length })}</span>
        {segments.length > 0 ? (
          <Popconfirm title={t('papers.read.detectConfirm')} onConfirm={() => void runDetect()}>
            <Button size="small" icon={<ScanOutlined />} loading={detecting} data-read-action="detect">
              {detecting ? t('papers.read.detecting') : t('papers.read.detect')}
            </Button>
          </Popconfirm>
        ) : (
          <Button
            size="small"
            icon={<ScanOutlined />}
            loading={detecting}
            data-read-action="detect"
            onClick={() => void runDetect()}
          >
            {detecting ? t('papers.read.detecting') : t('papers.read.detect')}
          </Button>
        )}
        <Button size="small" data-read-action="edit" onClick={() => setEditing((e) => !e)}>
          {editing ? t('papers.read.editDone') : t('papers.read.edit')}
        </Button>
        {editing && (
          <span className="papers-reading-add">
            <Select
              size="small"
              value={addPage}
              style={{ width: 104 }}
              onChange={setAddPage}
              options={pages.map((p) => ({
                value: p.index,
                label: t('papers.work.pageLabel', { n: p.index + 1 }),
              }))}
            />
            <Button
              size="small"
              icon={<PlusOutlined />}
              data-read-action="add"
              onClick={() => setAddOpen(true)}
            >
              {t('papers.read.add')}
            </Button>
          </span>
        )}
      </div>

      {segments.length === 0 && (
        <div className="papers-reading-empty">
          {detecting ? <Spin /> : <Typography.Text type="secondary">{t('papers.read.empty')}</Typography.Text>}
        </div>
      )}

      <div className="papers-seg-list">
        {contentW > 0 &&
          segments.map((seg, i) => (
            <article className="papers-seg-card" key={seg.id} data-seg-index={i}>
              <header className="papers-seg-head">
                <span className="papers-seg-num">{i + 1}</span>
                <span className="papers-seg-page">
                  {t('papers.work.pageLabel', { n: seg.box.page + 1 })}
                </span>
                <span className="papers-seg-actions">
                  {editing && (
                    <>
                      <Button
                        size="small"
                        icon={<ExpandOutlined />}
                        title={t('papers.read.adjust')}
                        aria-label={t('papers.read.adjust')}
                        onClick={() => setAdjusting(seg)}
                      />
                      <Button
                        size="small"
                        icon={<ArrowUpOutlined />}
                        disabled={i === 0}
                        title={t('papers.read.moveUp')}
                        aria-label={t('papers.read.moveUp')}
                        onClick={() => void move(i, -1)}
                      />
                      <Button
                        size="small"
                        icon={<ArrowDownOutlined />}
                        disabled={i === segments.length - 1}
                        title={t('papers.read.moveDown')}
                        aria-label={t('papers.read.moveDown')}
                        onClick={() => void move(i, 1)}
                      />
                      <Button
                        size="small"
                        icon={<CompressOutlined />}
                        disabled={i === 0}
                        title={t('papers.read.merge')}
                        aria-label={t('papers.read.merge')}
                        onClick={() => void mergeWithPrev(i)}
                      />
                      <Button
                        size="small"
                        icon={<EditOutlined />}
                        title={t('papers.read.split')}
                        aria-label={t('papers.read.split')}
                        onClick={() => void splitSegment(seg)}
                      />
                      <Popconfirm
                        title={t('papers.read.removeConfirm')}
                        onConfirm={() => void removeSegment(seg.id)}
                      >
                        <Button size="small" danger data-seg-remove>
                          {t('papers.read.remove')}
                        </Button>
                      </Popconfirm>
                    </>
                  )}
                </span>
              </header>
              <SegmentWindow
                box={toBox(seg)}
                pageWidth={contentW}
                pageHeight={heightFor(seg.box.page)}
                imageUrl={urls[String(seg.box.page)]}
                strokes={getStrokes(seg.box.page)}
                ink={ink}
                onCommit={(info) => onCommit(seg.box.page, info)}
                winWidth={contentW}
              />
            </article>
          ))}
        {segments.length === 0 && editing && (
          <Typography.Text type="secondary" className="papers-reading-hint">
            {t('papers.read.addHint')}
          </Typography.Text>
        )}
      </div>

      <BoxRectEditor
        open={adjusting !== null}
        title={t('papers.box.titleSegment')}
        imageUrl={adjusting ? urls[String(adjusting.box.page)] : undefined}
        pageWidth={contentW || 640}
        pageHeight={adjusting ? heightFor(adjusting.box.page) : 900}
        initial={adjusting ? toBox(adjusting) : null}
        onCancel={() => setAdjusting(null)}
        onSave={(box) => void saveAdjusted(box)}
      />
      <BoxRectEditor
        open={addOpen}
        title={t('papers.box.titleNewSegment')}
        imageUrl={urls[String(addPage)]}
        pageWidth={contentW || 640}
        pageHeight={heightFor(addPage)}
        initial={null}
        onCancel={() => setAddOpen(false)}
        onSave={(box) => void addSegment(box)}
      />
    </div>
  )
}