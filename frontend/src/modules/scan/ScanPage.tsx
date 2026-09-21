import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Button, Checkbox, Input, Popconfirm, Progress, Select, Typography, message } from 'antd'
import {
  CameraOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  ImportOutlined,
  ReloadOutlined,
  SaveOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db, LOCAL_USER_ID, newId } from '@/db'
import type { ScanBatch } from '@/db/types'
import { DEFAULT_PREPROCESS, type PreprocessOptions, preprocessImageFile } from '@/utils/image-preprocess'
import { LOW_CONFIDENCE, recognizePage } from '@/utils/ocr'
import { buildScanImport, type ScanTarget } from '@/utils/scan-import'
import { runImport } from '@/utils/import-job'
import './scan.css'

interface PageState {
  id: string
  name: string
  /** 预处理后的图(送 OCR 与落库) */
  blob: Blob
  previewUrl: string
  status: 'pending' | 'processing' | 'done' | 'error'
  /** 0–1;OCR 进度 */
  progress: number
  confidence: number | null
  /** 整页全文;校对以 editedText 为准 */
  rawText: string
  editedText: string
  /** 逐行片段置信度;低于 LOW_CONFIDENCE 的水洗提示 */
  lowSegments: string[]
}

const TARGET_OPTIONS: { value: ScanTarget }[] = [
  { value: 'words' },
  { value: 'paper' },
  { value: 'subtitle' },
]

export default function ScanPage() {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [pages, setPages] = useState<PageState[]>([])
  const [preprocess, setPreprocess] = useState<PreprocessOptions>(DEFAULT_PREPROCESS)
  const [target, setTarget] = useState<ScanTarget>('words')
  const [importing, setImporting] = useState(false)
  const [savedBatchId, setSavedBatchId] = useState<string | null>(null)
  const captureRef = useRef<HTMLInputElement | null>(null)

  const recentBatches = useLiveQuery(
    async () =>
      (await db.scanBatches.toArray()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [],
  )

  // 回收预览 URL
  useEffect(() => {
    return () => {
      for (const p of pages) URL.revokeObjectURL(p.previewUrl)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function patchPage(id: string, patch: Partial<PageState>) {
    setPages((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  }

  /** 加入图片:立即预处理(去阴影/纠偏/裁边),缩略图预览。 */
  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    const incoming = [...files]
    for (const file of incoming) {
      const tempId = newId()
      setPages((prev) => [
        ...prev,
        {
          id: tempId,
          name: file.name,
          blob: file, // 占位;预处理完成后替换
          previewUrl: URL.createObjectURL(file),
          status: 'processing',
          progress: 0,
          confidence: null,
          rawText: '',
          editedText: '',
          lowSegments: [],
        },
      ])
      try {
        const blob = await preprocessImageFile(file, preprocess)
        setPages((prev) =>
          prev.map((p) => {
            if (p.id !== tempId) return p
            URL.revokeObjectURL(p.previewUrl)
            return {
              ...p,
              blob,
              status: 'pending',
              // 预处理完成,换用处理后的预览
              previewUrl: URL.createObjectURL(blob),
            }
          }),
        )
      } catch {
        patchPage(tempId, { status: 'error' })
      }
    }
  }

  /** 单页 OCR;顺序执行避免 worker 竞争。 */
  async function runOcr(pageId: string) {
    const page = pages.find((p) => p.id === pageId)
    if (!page) return
    patchPage(pageId, { status: 'processing', progress: 0 })
    try {
      const result = await recognizePage(page.blob, (progress) => patchPage(pageId, { progress }))
      const low = result.segments.filter((s) => s.confidence < LOW_CONFIDENCE).map((s) => s.text)
      patchPage(pageId, {
        status: 'done',
        progress: 1,
        confidence: result.confidence,
        rawText: result.text,
        editedText: result.text,
        lowSegments: low,
      })
    } catch {
      patchPage(pageId, { status: 'error' })
      message.error(t('scan.ocrFailed'))
    }
  }

  async function runAllPending() {
    for (const page of pages.filter((p) => p.status === 'pending')) {
      await runOcr(page.id)
    }
  }

  function removePage(pageId: string) {
    setPages((prev) => {
      const target = prev.find((p) => p.id === pageId)
      if (target) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((p) => p.id !== pageId)
    })
  }

  /** 把当前会话页集合固化为 ScanBatch 行(importedAs=null,导入后再更新)。 */
  async function ensureSavedBatch(): Promise<ScanBatch | null> {
    const ready = pages.filter((p) => p.status === 'done')
    if (ready.length === 0) {
      message.warning(t('scan.needOcr'))
      return null
    }
    if (savedBatchId) {
      const existing = await db.scanBatches.get(savedBatchId)
      if (existing) {
        const updated: ScanBatch = {
          ...existing,
          title: title.trim() || existing.title,
          pages: ready.map((p) => ({
            id: p.id,
            imageBlob: p.blob,
            rawText: p.rawText,
            editedText: p.editedText,
            confidence: Math.round(p.confidence ?? 0),
            engine: 'tesseract.js',
            createdAt: new Date().toISOString(),
          })),
        }
        await db.scanBatches.put(updated)
        return updated
      }
    }
    const batch: ScanBatch = {
      id: newId(),
      userId: LOCAL_USER_ID,
      title: title.trim() || t('scan.defaultTitle'),
      pages: ready.map((p) => ({
        id: p.id,
        imageBlob: p.blob,
        rawText: p.rawText,
        editedText: p.editedText,
        confidence: Math.round(p.confidence ?? 0),
        engine: 'tesseract.js',
        createdAt: new Date().toISOString(),
      })),
      createdAt: new Date().toISOString(),
      importedAs: null,
    }
    await db.scanBatches.put(batch)
    setSavedBatchId(batch.id)
    return batch
  }

  /** 批量确认:走导入撤销框架(runImport 单事务 + before 快照)。 */
  async function doImport(batch?: ScanBatch) {
    setImporting(true)
    try {
      const theBatch = batch ?? (await ensureSavedBatch())
      if (!theBatch) return
      // words 目标需要现有词条以跳过同名行
      const existingWords = target === 'words' ? await db.notes.toArray() : []
      const build = buildScanImport(theBatch, target, new Date().toISOString(), existingWords)
      if (target === 'words') {
        const dataRows = build.writes.filter((w) => w.table === 'notes').length
        if (dataRows === 0) {
          message.warning(t('scan.noWords'))
          return
        }
      }
      const outcome = await runImport({ kind: 'scan', label: build.label, writes: build.writes })
      message.success(
        `${t('scan.importDone')} · ${t('scan.importCounts', {
          created: outcome.created,
          updated: outcome.updated,
        })} · ${t('scan.undoHint', { seconds: 30 * 60 })}`,
        6,
      )
      // 从会话流导入后清空画布
      if (!batch) {
        for (const p of pages) URL.revokeObjectURL(p.previewUrl)
        setPages([])
        setSavedBatchId(null)
      }
    } catch (e) {
      message.error(`${t('scan.importFailed')}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setImporting(false)
    }
  }

  async function deleteBatch(batchId: string) {
    await db.scanBatches.delete(batchId)
  }

  const busy = useMemo(() => pages.some((p) => p.status === 'processing'), [pages])
  const doneCount = pages.filter((p) => p.status === 'done').length

  return (
    <div className="scan-page">
      <Typography.Title level={2} style={{ fontFamily: 'var(--font-serif)' }}>
        {t('scan.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ maxWidth: '56ch' }}>
        {t('scan.subtitle')}
      </Typography.Paragraph>

      {/* 采集区 */}
      <div className="scan-capture">
        <Input
          placeholder={t('scan.titlePlaceholder')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          style={{ maxWidth: 360, marginRight: 12 }}
        />
        <Button
          type="primary"
          icon={<CameraOutlined />}
          onClick={() => captureRef.current?.click()}
          disabled={busy}
        >
          {t('scan.capture')}
        </Button>
        <input
          ref={captureRef}
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          hidden
          onChange={(e) => {
            void addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <div className="scan-preprocess-toggles">
          <span className="scan-toggle-label">{t('scan.preprocess')}</span>
          {(
            [
              ['shadow', t('scan.shadow')],
              ['deskew', t('scan.deskew')],
              ['crop', t('scan.crop')],
            ] as const
          ).map(([key, label]) => (
            <Checkbox
              key={key}
              checked={preprocess[key]}
              onChange={(e) => setPreprocess((prev) => ({ ...prev, [key]: e.target.checked }))}
            >
              {label}
            </Checkbox>
          ))}
        </div>
      </div>

      {/* 页面卡片 */}
      {pages.length > 0 && (
        <section className="scan-pages">
          {pages.map((p) => (
            <div key={p.id} className={`scan-page-card is-${p.status}`}>
              <div className="scan-page-thumb">
                <img src={p.previewUrl} alt={p.name} />
              </div>
              <div className="scan-page-main">
                <div className="scan-page-head">
                  <span className="scan-page-name">{p.name}</span>
                  {p.status === 'done' && p.confidence !== null && (
                    <span className={`scan-conf${p.confidence < LOW_CONFIDENCE ? ' is-low' : ''}`}>
                      {t('scan.confidence', { n: Math.round(p.confidence) })}
                    </span>
                  )}
                  <Button size="small" icon={<ReloadOutlined />} onClick={() => void runOcr(p.id)} disabled={busy}>
                    {t('scan.rerun')}
                  </Button>
                  <Popconfirm title={t('scan.removePageConfirm')} onConfirm={() => removePage(p.id)}>
                    <Button size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </div>
                {p.status === 'processing' && <Progress percent={Math.round(p.progress * 100)} size="small" />}
                {p.status === 'pending' && (
                  <Typography.Text type="secondary">{t('scan.pending')}</Typography.Text>
                )}
                {p.status === 'error' && (
                  <Typography.Text type="danger">{t('scan.pageError')}</Typography.Text>
                )}
                {p.lowSegments.length > 0 && (
                  <div className="scan-low-segments">
                    <WarningOutlined style={{ color: 'var(--walnut-deep)' }} />
                    <span>{t('scan.lowConfidenceHint')}</span>
                    <div className="scan-low-chips">
                      {p.lowSegments.slice(0, 6).map((seg, i) => (
                        <span key={i} className="scan-low-chip">
                          {seg}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {p.status === 'done' && (
                  <textarea
                    className="scan-proof"
                    value={p.editedText}
                    onChange={(e) => patchPage(p.id, { editedText: e.target.value })}
                    rows={4}
                    placeholder={t('scan.proofPlaceholder')}
                  />
                )}
              </div>
            </div>
          ))}
        </section>
      )}

      {/* 批量操作 */}
      {pages.length > 0 && (
        <div className="scan-actions">
          <Button onClick={() => void runAllPending()} disabled={busy || doneCount === pages.length}>
            {t('scan.ocrAll')}
          </Button>
          <Button icon={<SaveOutlined />} onClick={() => void ensureSavedBatch()} disabled={busy}>
            {t('scan.saveBatch')}
          </Button>
          <Select<ScanTarget>
            value={target}
            onChange={setTarget}
            style={{ width: 130 }}
            options={TARGET_OPTIONS.map((o) => ({ ...o, label: t(`scan.target.${o.value}`) }))}
          />
          <Button
            type="primary"
            icon={<ImportOutlined />}
            loading={importing}
            onClick={() => void doImport()}
            disabled={busy || doneCount === 0}
          >
            {t('scan.import')}
          </Button>
          <span className="scan-count">
            {t('scan.pageCount', { done: doneCount, total: pages.length })}
          </span>
        </div>
      )}

      {/* 历史批次 */}
      {recentBatches && recentBatches.length > 0 && (
        <section style={{ marginTop: 32 }}>
          <div className="section-label">{t('scan.batches')}</div>
          {recentBatches.map((b) => (
            <div key={b.id} className="scan-batch-row">
              <span className="scan-batch-title">{b.title}</span>
              <span className="scan-leader" aria-hidden />
              <span className="scan-batch-meta">
                <span>
                  {b.pages.length} {t('scan.pages')}
                </span>
                <span className={`scan-imported-as${b.importedAs ? ' is-done' : ''}`}>
                  {b.importedAs ? t(`scan.target.${b.importedAs}`) : t('scan.notImported')}
                </span>
                {!b.importedAs && (
                  <>
                    <Select<ScanTarget>
                      size="small"
                      value={target}
                      onChange={setTarget}
                      style={{ width: 110 }}
                      options={TARGET_OPTIONS.map((o) => ({ ...o, label: t(`scan.target.${o.value}`) }))}
                    />
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<ImportOutlined />}
                      loading={importing}
                      onClick={() => void doImport(b)}
                    >
                      {t('scan.import')}
                    </Button>
                  </>
                )}
                {b.importedAs && (
                  <span className="scan-imported-badge">
                    <CheckCircleOutlined /> {t('scan.importedBadge')}
                  </span>
                )}
                <Popconfirm title={t('scan.deleteBatchConfirm')} onConfirm={() => void deleteBatch(b.id)}>
                  <Button size="small" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              </span>
            </div>
          ))}
        </section>
      )}

      <Typography.Paragraph type="secondary" className="scan-hint">
        {t('scan.hint')}
      </Typography.Paragraph>
    </div>
  )
}
