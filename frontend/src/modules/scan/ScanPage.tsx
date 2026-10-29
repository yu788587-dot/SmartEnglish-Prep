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
import type { AnswerSheet, ScanBatch } from '@/db/types'
import { DEFAULT_PREPROCESS, type PreprocessOptions, preprocessImageFile } from '@/utils/image-preprocess'
import {
  LOW_CONFIDENCE,
  recognizePage,
  type OcrLang,
  type OcrLine,
  type OcrWord,
} from '@/utils/ocr'
import {
  applySuggestionToText,
  cleanOcrText,
  suggestCorrections,
  type CorrectionSuggestion,
} from '@/utils/ocr-postprocess'
import type { HeadwordCandidate } from '@/utils/ocr-layout'
import { getLexicon, type Lexicon } from '@/utils/lexicon'
import {
  buildCandidateIndex,
  suggestLexiconCorrections,
  type CandidateIndex,
} from '@/utils/word-correction'
import { buildScanImport, type ScanTarget } from '@/utils/scan-import'
import { runImport } from '@/utils/import-job'
import { useCurrentDomain } from '@/stores/domain'
import { defaultExamTypeOfDomain } from '@/utils/exam-domain'
import './scan.css'

interface PageState {
  id: string
  name: string
  /** 预处理后的图(送 OCR 与落库) */
  blob: Blob
  previewUrl: string
  /** 原图预览(未预处理;用于「原图/处理后」对比) */
  originalUrl: string
  /** 处理后图的像素尺寸(低置信词高亮定位用) */
  procW: number
  procH: number
  /** 缩略图当前显示原图(对比用) */
  showOriginal: boolean
  status: 'pending' | 'processing' | 'done' | 'error'
  /** 0–1;OCR 进度 */
  progress: number
  confidence: number | null
  /** 整页全文;校对以 editedText 为准 */
  rawText: string
  editedText: string
  /** 低置信行/词(M27:词级用于图上高亮与纠错建议) */
  lowLines: OcrLine[]
  lowWords: OcrWord[]
  /** 词典命中的替换建议(只建议不自动改) */
  suggestions: CorrectionSuggestion[]
  /** M38:版面后处理提取的词头候选(词汇书/教材版式;单词本导入走词头通道) */
  headwords: HeadwordCandidate[]
  /** 当前在图上高亮的低置信词下标(-1 = 无) */
  activeWord: number
}

const TARGET_OPTIONS: { value: ScanTarget }[] = [
  { value: 'words' },
  { value: 'paper' },
  { value: 'subtitle' },
  { value: 'answer' },
]

const LANG_OPTIONS: { value: OcrLang; labelKey: string }[] = [
  { value: 'eng', labelKey: 'scan.langEng' },
  { value: 'eng+chi_sim', labelKey: 'scan.langMixed' },
]

/** 清洗后行数可能与原始行数不同(空行压缩/断词合并),按序对齐置信度。 */
function alignedLineConfidences(lines: readonly OcrLine[], count: number): number[] {
  if (lines.length === 0) return new Array<number>(count).fill(0)
  if (lines.length === count) return lines.map((l) => l.confidence)
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    out.push(lines[Math.min(i, lines.length - 1)]?.confidence ?? 0)
  }
  return out
}

/** 纠错建议的「已知词」词典:用户单词本 + 本页高置信词(只做校验,不外发)。 */
async function buildDictionary(pageWords: readonly OcrWord[]): Promise<Set<string>> {
  const dict = new Set<string>()
  const notes = await db.notes.toArray()
  for (const n of notes) {
    const key = n.word.replace(/[^A-Za-z]/g, '').toLowerCase()
    if (key) dict.add(key)
  }
  for (const w of pageWords) {
    if (w.confidence >= 85) {
      const key = w.text.replace(/[^A-Za-z]/g, '').toLowerCase()
      if (key.length >= 3) dict.add(key)
    }
  }
  return dict
}

/** M38:内置词表 + 编辑距离候选索引(首次扫描后常驻;失败不影响识别主链路)。 */
let lexiconCache: Promise<{ lexicon: Lexicon; index: CandidateIndex } | null> | null = null
function getLexiconIndex() {
  lexiconCache ??= getLexicon()
    .then((lexicon) => ({ lexicon, index: buildCandidateIndex(lexicon.words()) }))
    .catch(() => null)
  return lexiconCache
}

/** 合并两路纠错建议:同 (行, 原词) 去重,词典路(用户生词/本页高置信)优先。 */
function mergeSuggestions(
  dict: CorrectionSuggestion[],
  lex: CorrectionSuggestion[],
): CorrectionSuggestion[] {
  const seen = new Set(dict.map((s) => `${s.lineIndex} ${s.original.toLowerCase()}`))
  return [...dict, ...lex.filter((s) => !seen.has(`${s.lineIndex} ${s.original.toLowerCase()}`))]
}

export default function ScanPage() {
  const { t } = useTranslation()
  const domain = useCurrentDomain()
  const [title, setTitle] = useState('')
  const [pages, setPages] = useState<PageState[]>([])
  const [preprocess, setPreprocess] = useState<PreprocessOptions>(DEFAULT_PREPROCESS)
  // M27 实测:混排(eng+chi_sim)在本项目材料上英文精度更高(见 docs/ocr-bench.md),
  // 纯英文材料可在采集区切到「英语」以获得更快速度。
  const [lang, setLang] = useState<OcrLang>('eng+chi_sim')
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
      for (const p of pages) {
        URL.revokeObjectURL(p.previewUrl)
        URL.revokeObjectURL(p.originalUrl)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function patchPage(id: string, patch: Partial<PageState>) {
    setPages((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  }

  /** 加入图片:立即预处理(去阴影/去噪/纠偏/裁边,短边归一),缩略图预览。 */
  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    const incoming = [...files]
    for (const file of incoming) {
      const tempId = newId()
      const originalUrl = URL.createObjectURL(file)
      setPages((prev) => [
        ...prev,
        {
          id: tempId,
          name: file.name,
          blob: file, // 占位;预处理完成后替换
          previewUrl: originalUrl,
          originalUrl,
          procW: 0,
          procH: 0,
          showOriginal: false,
          status: 'processing',
          progress: 0,
          confidence: null,
          rawText: '',
          editedText: '',
          lowLines: [],
          lowWords: [],
          suggestions: [],
          headwords: [],
          activeWord: -1,
        },
      ])
      try {
        const blob = await preprocessImageFile(file, preprocess)
        let procW = 0
        let procH = 0
        try {
          const bmp = await createImageBitmap(blob)
          procW = bmp.width
          procH = bmp.height
          bmp.close()
        } catch {
          // 取尺寸失败只影响图上高亮定位,不影响识别
        }
        setPages((prev) =>
          prev.map((p) => {
            if (p.id !== tempId) return p
            if (p.previewUrl !== originalUrl) URL.revokeObjectURL(p.previewUrl)
            return {
              ...p,
              blob,
              procW,
              procH,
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

  /** 单页 OCR;顺序执行避免 worker 竞争。M27:自动多路 + 词级低置信 + 纠错建议。 */
  async function runOcr(pageId: string) {
    const page = pages.find((p) => p.id === pageId)
    if (!page) return
    patchPage(pageId, { status: 'processing', progress: 0, activeWord: -1 })
    try {
      const result = await recognizePage(page.blob, {
        lang,
        onProgress: (progress) => patchPage(pageId, { progress }),
      })
      const cleaned = cleanOcrText(result.text, { lang: lang === 'eng' ? 'eng' : 'mixed' })
      const cleanedLines = cleaned.split('\n')
      const confidences = alignedLineConfidences(result.lines, cleanedLines.length)
      const lineInputs = cleanedLines.map((text, i) => ({ text, confidence: confidences[i] ?? 0 }))
      const dictionary = await buildDictionary(result.words)
      const dictSuggestions = suggestCorrections(lineInputs, dictionary)
      // M38:词表编辑距离通道(词典覆盖不到的新词也能给候选;失败静默跳过)
      const lexicon = await getLexiconIndex()
      const lexSuggestions = lexicon
        ? suggestLexiconCorrections(lineInputs, lexicon.lexicon, lexicon.index)
        : []
      patchPage(pageId, {
        status: 'done',
        progress: 1,
        confidence: result.confidence,
        rawText: result.text,
        editedText: cleaned,
        lowLines: result.lines.filter((l) => l.confidence < LOW_CONFIDENCE),
        lowWords: result.words.filter((w) => w.confidence < LOW_CONFIDENCE).slice(0, 40),
        suggestions: mergeSuggestions(dictSuggestions, lexSuggestions),
        headwords: result.headwords ?? [],
        activeWord: -1,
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
      if (target) {
        URL.revokeObjectURL(target.previewUrl)
        URL.revokeObjectURL(target.originalUrl)
      }
      return prev.filter((p) => p.id !== pageId)
    })
  }

  /** 应用一条纠错建议(替换文本并移除该条建议)。 */
  function applyOne(pageId: string, s: CorrectionSuggestion) {
    const page = pages.find((p) => p.id === pageId)
    if (!page) return
    patchPage(pageId, {
      editedText: applySuggestionToText(page.editedText, s),
      suggestions: page.suggestions.filter(
        (x) => !(x.lineIndex === s.lineIndex && x.original === s.original),
      ),
    })
  }

  function applyAll(pageId: string) {
    const page = pages.find((p) => p.id === pageId)
    if (!page) return
    let text = page.editedText
    for (const s of page.suggestions) text = applySuggestionToText(text, s)
    patchPage(pageId, { editedText: text, suggestions: [] })
    message.success(t('scan.applyAllDone', { n: page.suggestions.length }))
  }

  /** 把当前会话页集合固化为 ScanBatch 行(importedAs=null,导入后再更新)。 */
  async function ensureSavedBatch(): Promise<ScanBatch | null> {
    const ready = pages.filter((p) => p.status === 'done')
    if (ready.length === 0) {
      message.warning(t('scan.needOcr'))
      return null
    }
    const pageRows = ready.map((p) => ({
      id: p.id,
      imageBlob: p.blob,
      rawText: p.rawText,
      editedText: p.editedText,
      confidence: Math.round(p.confidence ?? 0),
      engine: 'tesseract.js',
      createdAt: new Date().toISOString(),
    }))
    if (savedBatchId) {
      const existing = await db.scanBatches.get(savedBatchId)
      if (existing) {
        const updated: ScanBatch = {
          ...existing,
          title: title.trim() || existing.title,
          pages: pageRows,
        }
        await db.scanBatches.put(updated)
        return updated
      }
    }
    const batch: ScanBatch = {
      id: newId(),
      userId: LOCAL_USER_ID,
      title: title.trim() || t('scan.defaultTitle'),
      pages: pageRows,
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
      // M30:试卷 / 字幕 / 答案库的产出按当前考试域归属(扫描页为共享模块,取记忆域)
      const build = buildScanImport(
        theBatch,
        target,
        new Date().toISOString(),
        existingWords,
        defaultExamTypeOfDomain(domain),
        // M38:词头通道 —— 按批次页序对齐当前运行态的词头清单(页被删则回落逐行解析)
        theBatch.pages.map((bp) => pages.find((p) => p.id === bp.id)?.headwords),
      )
      if (target === 'words') {
        const dataRows = build.writes.filter((w) => w.table === 'notes').length
        if (dataRows === 0) {
          message.warning(t('scan.noWords'))
          return
        }
      }
      if (target === 'answer') {
        // 答案库:0 条解析结果仍可入库(可在详情页补),但先提示避免误以为识别失败
        const sheetWrite = build.writes.find((w) => w.table === 'answerSheets')
        const itemCount = sheetWrite ? ((sheetWrite.after as AnswerSheet).items.length ?? 0) : 0
        if (itemCount === 0) message.warning(t('scan.noAnswers'))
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
        for (const p of pages) {
          URL.revokeObjectURL(p.previewUrl)
          URL.revokeObjectURL(p.originalUrl)
        }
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
          <span className="scan-toggle-label">{t('scan.langLabel')}</span>
          <Select<OcrLang>
            size="small"
            value={lang}
            onChange={setLang}
            style={{ width: 132 }}
            options={LANG_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          />
        </div>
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
                <div className="scan-thumb-frame">
                  <img src={p.showOriginal ? p.originalUrl : p.previewUrl} alt={p.name} />
                  {!p.showOriginal &&
                    p.procW > 0 &&
                    p.lowWords.map((w, i) => (
                      <span
                        key={i}
                        role="button"
                        tabIndex={-1}
                        className={`scan-word-box${p.activeWord === i ? ' is-active' : ''}`}
                        style={{
                          left: `${(w.bbox.x0 / p.procW) * 100}%`,
                          top: `${(w.bbox.y0 / p.procH) * 100}%`,
                          width: `${((w.bbox.x1 - w.bbox.x0) / p.procW) * 100}%`,
                          height: `${((w.bbox.y1 - w.bbox.y0) / p.procH) * 100}%`,
                        }}
                        onClick={() =>
                          patchPage(p.id, { activeWord: p.activeWord === i ? -1 : i })
                        }
                        title={`${w.text} · ${Math.round(w.confidence)}%`}
                      />
                    ))}
                </div>
                {p.status === 'done' && (
                  <div className="scan-thumb-toggle">
                    <Button
                      size="small"
                      type={p.showOriginal ? 'primary' : 'default'}
                      onClick={() => patchPage(p.id, { showOriginal: true })}
                    >
                      {t('scan.viewOriginal')}
                    </Button>
                    <Button
                      size="small"
                      type={!p.showOriginal ? 'primary' : 'default'}
                      onClick={() => patchPage(p.id, { showOriginal: false })}
                    >
                      {t('scan.viewProcessed')}
                    </Button>
                  </div>
                )}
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
                {p.status === 'done' && (p.lowLines.length > 0 || p.suggestions.length > 0) && (
                  <div className="scan-low-segments">
                    <WarningOutlined style={{ color: 'var(--walnut-deep)' }} />
                    {p.lowLines.length > 0 && (
                      <>
                        <span>{t('scan.lowConfidenceHint')}</span>
                        <div className="scan-low-chips">
                          {p.lowLines.slice(0, 6).map((seg, i) => (
                            <span key={i} className="scan-low-chip">
                              {seg.text}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                    {p.lowWords.length > 0 && (
                      <div className="scan-word-chips">
                        <span className="scan-word-label">{t('scan.lowWordsTitle')}</span>
                        {p.lowWords.map((w, i) => (
                          <button
                            key={i}
                            type="button"
                            className={`scan-word-chip${p.activeWord === i ? ' is-active' : ''}`}
                            onClick={() =>
                              patchPage(p.id, { activeWord: p.activeWord === i ? -1 : i })
                            }
                            title={`${Math.round(w.confidence)}%`}
                          >
                            {w.text}
                          </button>
                        ))}
                      </div>
                    )}
                    {p.suggestions.length > 0 && (
                      <div className="scan-suggestions">
                        <span className="scan-word-label">{t('scan.suggestionHint')}</span>
                        {p.suggestions.slice(0, 8).map((s, i) => (
                          <span key={i} className="scan-suggestion-item">
                            <code>{s.original}</code>
                            <span className="scan-suggestion-arrow">→</span>
                            <code>{s.suggestion}</code>
                            <span className="scan-suggestion-src">
                              {t(s.reason === 'lexicon' ? 'scan.suggestionSrcLexicon' : 'scan.suggestionSrcDict')}
                            </span>
                            <Button size="small" type="link" onClick={() => applyOne(p.id, s)}>
                              {t('scan.applySuggestion')}
                            </Button>
                          </span>
                        ))}
                        {p.suggestions.length > 1 && (
                          <Button size="small" onClick={() => applyAll(p.id)}>
                            {t('scan.applyAll')}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {p.status === 'done' && target === 'words' && p.headwords.length > 0 && (
                  <div className="scan-headwords">
                    <span className="scan-word-label">
                      {t('scan.headwordsTitle', { n: p.headwords.length })}
                    </span>
                    <div className="scan-headword-chips">
                      {p.headwords.slice(0, 20).map((h, i) => (
                        <span key={i} className="scan-headword-chip" title={h.word}>
                          {h.word}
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