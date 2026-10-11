import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Input, Progress, Select, Typography, message } from 'antd'
import {
  ArrowLeftOutlined,
  DeleteOutlined,
  PictureOutlined,
  ReloadOutlined,
  SaveOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { LOCAL_USER_ID, newId } from '@/db'
import type { AnswerSheet, ExamType, PaperPage } from '@/db/types'
import { DEFAULT_PREPROCESS, preprocessImageFile } from '@/utils/image-preprocess'
import { LOW_CONFIDENCE, recognizePage } from '@/utils/ocr'
import { cleanOcrText } from '@/utils/ocr-postprocess'
import { parseAnswersFromPages, toAnswerItems } from '@/utils/answer-sheet'
import { runImport } from '@/utils/import-job'
import { useCurrentDomain } from '@/stores/domain'
import { defaultExamTypeOfDomain, domainExamTypes, domainPath } from '@/utils/exam-domain'
// 校对页的页卡样式与扫描页同源(避免复制一份 CSS)
import '../scan/scan.css'
import './papers.css'

interface PageState {
  id: string
  name: string
  /** 预处理后的图(送 OCR 与落库) */
  blob: Blob
  previewUrl: string
  status: 'pending' | 'processing' | 'done' | 'error'
  progress: number
  confidence: number | null
  rawText: string
  editedText: string
  /** 低置信行的文本(提示重点校对) */
  lowLines: string[]
}

/**
 * M28 路②:相册 / 文件导入答案。
 * 复用扫描链路(预处理 → OCR → 校对),校对后解析为结构化答案条目,
 * 保存走导入撤销框架(30 分钟可在「数据」页撤销)。图片仅存本地设备。
 */
export default function AnswerImportPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const domain = useCurrentDomain()
  const [title, setTitle] = useState('')
  const [examType, setExamType] = useState<ExamType>(() => defaultExamTypeOfDomain(domain))
  const [pages, setPages] = useState<PageState[]>([])
  const [importing, setImporting] = useState(false)
  const albumRef = useRef<HTMLInputElement | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  /** 来源:相册按钮 = album,文件按钮 = file(答案的来源统计用) */
  const sourceRef = useRef<'album' | 'file'>('album')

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

  /** 加入图片:预处理(去阴影/纠偏/裁边 + 短边归一)→ 缩略图。 */
  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    for (const file of [...files]) {
      if (!file.type.startsWith('image/')) {
        message.warning(t('answers.import.imageOnly', { name: file.name }))
        continue
      }
      const tempId = newId()
      const originalUrl = URL.createObjectURL(file)
      setPages((prev) => [
        ...prev,
        {
          id: tempId,
          name: file.name,
          blob: file,
          previewUrl: originalUrl,
          status: 'processing',
          progress: 0,
          confidence: null,
          rawText: '',
          editedText: '',
          lowLines: [],
        },
      ])
      try {
        const blob = await preprocessImageFile(file, DEFAULT_PREPROCESS)
        setPages((prev) =>
          prev.map((p) => {
            if (p.id !== tempId) return p
            URL.revokeObjectURL(p.previewUrl)
            return { ...p, blob, status: 'pending', previewUrl: URL.createObjectURL(blob) }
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
      const result = await recognizePage(page.blob, {
        onProgress: (progress) => patchPage(pageId, { progress }),
      })
      const cleaned = cleanOcrText(result.text, { lang: 'mixed' })
      patchPage(pageId, {
        status: 'done',
        progress: 1,
        confidence: result.confidence,
        rawText: result.text,
        editedText: cleaned,
        lowLines: result.lines.filter((l) => l.confidence < LOW_CONFIDENCE).map((l) => l.text),
      })
    } catch {
      patchPage(pageId, { status: 'error' })
      message.error(t('answers.import.ocrFailed'))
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

  const donePages = pages.filter((p) => p.status === 'done')
  const parsed = useMemo(
    () => parseAnswersFromPages(donePages.map((p) => p.editedText)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pages],
  )

  /** 保存 = 建一份 AnswerSheet 并走 runImport(撤销框架)。 */
  async function save() {
    if (donePages.length === 0) {
      message.warning(t('answers.import.needOcr'))
      return
    }
    setImporting(true)
    try {
      const now = new Date().toISOString()
      const sheetId = newId()
      const sheetPages: PaperPage[] = donePages.map((p, index) => ({
        index,
        imageBlob: p.blob,
        blocks: [{ kind: 'passage', text: p.editedText }],
      }))
      const sheet: AnswerSheet = {
        id: sheetId,
        userId: LOCAL_USER_ID,
        title: title.trim() || t('answers.import.defaultTitle'),
        examType,
        source: sourceRef.current,
        createdAt: now,
        pages: sheetPages,
        items: toAnswerItems(parsed, newId),
      }
      await runImport({
        kind: 'scan',
        label: `${t('answers.list.title')} · ${donePages.length} ${t('answers.list.pagesUnit')}`,
        writes: [{ table: 'answerSheets', id: sheetId, after: sheet }],
      })
      message.success(
        `${t('answers.import.saveDone', { n: sheet.items.length })} · ${t('scan.undoHint', {
          seconds: 30 * 60,
        })}`,
        6,
      )
      navigate(domainPath(domain, `answers/${sheetId}`))
    } catch (e) {
      message.error(`${t('answers.import.saveFailed')}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setImporting(false)
    }
  }

  const busy = pages.some((p) => p.status === 'processing')

  return (
    <div className="papers-page">
      <header className="papers-header">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate(domainPath(domain, 'answers'))}>
          {t('answers.work.back')}
        </Button>
        <h1 className="papers-title">{t('answers.import.title')}</h1>
      </header>

      <Typography.Paragraph type="secondary" style={{ maxWidth: '60ch', marginTop: 12 }}>
        {t('answers.import.subtitle')}
      </Typography.Paragraph>

      <div className="answers-actions">
        <Input
          placeholder={t('answers.import.titlePlaceholder')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          style={{ maxWidth: 320 }}
        />
        <Select<ExamType>
          value={examType}
          onChange={setExamType}
          style={{ width: 132 }}
          options={domainExamTypes(domain).map((v) => ({ value: v, label: t(`papers.exam.${v}`, { defaultValue: v }) }))}
        />
        <Button
          type="primary"
          icon={<PictureOutlined />}
          onClick={() => albumRef.current?.click()}
          disabled={busy}
        >
          {t('answers.import.album')}
        </Button>
        <Button icon={<UploadOutlined />} onClick={() => fileRef.current?.click()} disabled={busy}>
          {t('answers.import.file')}
        </Button>
        <input
          ref={albumRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            sourceRef.current = 'album'
            void addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            sourceRef.current = 'file'
            void addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <span className="answers-filter-label">{t('answers.import.imageOnlyHint')}</span>
      </div>

      {pages.length > 0 && (
        <section className="scan-pages">
          {pages.map((p) => (
            <div key={p.id} className={`scan-page-card is-${p.status}`}>
              <div className="scan-page-thumb">
                <div className="scan-thumb-frame">
                  <img src={p.previewUrl} alt={p.name} />
                </div>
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
                  <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removePage(p.id)} />
                </div>
                {p.status === 'processing' && <Progress percent={Math.round(p.progress * 100)} size="small" />}
                {p.status === 'pending' && (
                  <Typography.Text type="secondary">{t('scan.pending')}</Typography.Text>
                )}
                {p.status === 'error' && (
                  <Typography.Text type="danger">{t('scan.pageError')}</Typography.Text>
                )}
                {p.status === 'done' && p.lowLines.length > 0 && (
                  <div className="scan-low-segments">
                    <span>{t('scan.lowConfidenceHint')}</span>
                    <div className="scan-low-chips">
                      {p.lowLines.slice(0, 6).map((text, i) => (
                        <span key={i} className="scan-low-chip">
                          {text}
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
                    rows={5}
                    placeholder={t('scan.proofPlaceholder')}
                  />
                )}
              </div>
            </div>
          ))}
        </section>
      )}

      {donePages.length > 0 && (
        <section className="answers-parsed">
          <div className="answers-parsed-head">
            <span className="answers-filter-label">
              {t('answers.import.parsed', { n: parsed.length })}
            </span>
          </div>
          <div className="answers-parsed-list">
            {parsed.map((item) => (
              <span key={item.number} className="answers-parsed-chip">
                <b>{item.number}</b>
                {item.answer}
              </span>
            ))}
          </div>
        </section>
      )}

      {pages.length > 0 && (
        <div className="answers-actions" style={{ marginTop: 20 }}>
          <Button onClick={() => void runAllPending()} disabled={busy || donePages.length === pages.length}>
            {t('scan.ocrAll')}
          </Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={importing}
            onClick={() => void save()}
            disabled={busy || donePages.length === 0}
          >
            {t('answers.import.save')}
          </Button>
          <span className="scan-count">
            {t('scan.pageCount', { done: donePages.length, total: pages.length })}
          </span>
        </div>
      )}

      <Typography.Paragraph type="secondary" className="scan-hint">
        {t('answers.import.hint')}
      </Typography.Paragraph>
    </div>
  )
}