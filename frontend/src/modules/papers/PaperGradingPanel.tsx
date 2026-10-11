import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Button, Input, Modal, Switch, Tag, Typography, message } from 'antd'
import {
  CheckOutlined,
  CloseOutlined,
  CloudUploadOutlined,
  ExpandOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db, LOCAL_USER_ID, newId } from '@/db'
import type { AnswerItem, InkStroke, PaperPage } from '@/db/types'
import type { NormRect } from '@/utils/ink-geometry'
import { compareAnswer, tidyRecognized } from '@/utils/answer-compare'
import {
  clampGradingPrefs,
  DEFAULT_GRADING_PREFS,
  loadGradingPrefs,
  saveGradingPrefs,
  type GradingPrefs,
} from '@/utils/grading-prefs'
import { recognizeHandwrittenAnswers, visionTargetInfo } from '@/api/vision'
import { renderCropDataUrl } from './InkCanvas'
import BoxRectEditor from './BoxRectEditor'
import { usePageImages } from './PaperWholeView'
import './papers.css'

/** 裁剪渲染基准页宽(CSS px;只用于纵横比与线宽换算)。 */
const PAGE_BASE_W = 1000

export interface PaperGradingPanelProps {
  open: boolean
  paperId: string
  pages: readonly PaperPage[]
  /** 绑定答案卷 id(面板自持 liveQuery,避免快照陈旧) */
  sheetId: string | undefined
  attemptId: string
  /** 本次作答起点(学习时长记录) */
  startedAt: string
  elapsed: number
  /** 笔迹版本(变化时重建裁剪缩略图) */
  inkRevision: number
  getStrokes: (pageIndex: number) => readonly InkStroke[]
  onClose: () => void
}

interface RowState {
  /** 当前答案(识别结果或手填,可改) */
  value: string
  /** 云端识别原文(留痕;人工纠错前) */
  recognized: string
  gradedBy: 'cloud' | 'manual' | 'auto'
  cloudState: 'idle' | 'running' | 'ok' | 'fail'
  /** 人工改判:true=对 / false=错 / null=按文本比对 */
  mark: boolean | null
}

function emptyRow(): RowState {
  return { value: '', recognized: '', gradedBy: 'auto', cloudState: 'idle', mark: null }
}

/** 题号排序:数字优先且升序,非数字按字典序殿后。 */
export function sortAnswerItems(items: readonly AnswerItem[]): AnswerItem[] {
  return [...items].sort((a, b) => {
    const na = Number(a.number.replace(/[^\d.]/g, ''))
    const nb = Number(b.number.replace(/[^\d.]/g, ''))
    const fa = Number.isFinite(na) && na > 0 ? na : Number.POSITIVE_INFINITY
    const fb = Number.isFinite(nb) && nb > 0 ? nb : Number.POSITIVE_INFINITY
    if (fa !== fb) return fa - fb
    return a.number.localeCompare(b.number)
  })
}

function rectOf(item: AnswerItem): NormRect | null {
  if (!item.box) return null
  return { x: item.box.x, y: item.box.y, w: item.box.w, h: item.box.h }
}

/**
 * M29:交卷判分面板(AnswerItem 驱动)。
 *
 * - 云端多模态识别为主路径(默认关;每次批量前确认外发);未配 Key / 识别失败
 *   或用户主动时走人工确认,离线可用,不阻塞记分。
 * - 逐题:裁剪缩略图(试卷页原图 + 笔迹合成)→ 识别/手填 → 对错(可人工改判留痕)。
 * - 确认记分:写 practiceRecords(module=reading, passageId=paperId, questionId=条目 id)
 *   + 错题入 WrongQuestion;同 attempt 重复记分会先清理旧记录,保证幂等。
 */
export default function PaperGradingPanel({
  open,
  paperId,
  pages,
  sheetId,
  attemptId,
  startedAt,
  elapsed,
  inkRevision,
  getStrokes,
  onClose,
}: PaperGradingPanelProps) {
  const { t } = useTranslation()
  // 按 id 自持活查询:外部（含测试/其他页）对答案卷的任何写入都能反映到面板
  const sheet = useLiveQuery(
    async () => (sheetId ? await db.answerSheets.get(sheetId) : undefined),
    [sheetId],
  )
  const { urls, sizes } = usePageImages(pages)
  const [prefs, setPrefs] = useState<GradingPrefs>(DEFAULT_GRADING_PREFS)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [equivText, setEquivText] = useState('')
  const [rows, setRows] = useState<Record<string, RowState>>({})
  const [crops, setCrops] = useState<Record<string, string | null>>({})
  const [cropBusy, setCropBusy] = useState(false)
  const [boxEdit, setBoxEdit] = useState<{ itemId: string; page: number } | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [target, setTarget] = useState<{ host: string; model: string } | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [scored, setScored] = useState<{ correct: number; total: number } | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const getStrokesRef = useRef(getStrokes)
  getStrokesRef.current = getStrokes
  const equivTimerRef = useRef(0)

  const items = useMemo(() => sortAnswerItems(sheet?.items ?? []), [sheet])
  const pageOptions = useMemo(
    () => pages.map((p) => ({ value: p.index, label: t('papers.work.pageLabel', { n: p.index + 1 }) })),
    [pages, t],
  )

  function pageBaseHeight(pageIndex: number): number {
    const size = sizes[String(pageIndex)]
    return size ? (PAGE_BASE_W * size.h) / size.w : PAGE_BASE_W * 1.414
  }

  // 打开时加载偏好
  useEffect(() => {
    if (!open) return
    void loadGradingPrefs().then((p) => {
      setPrefs(p)
      setEquivText(p.equivalents.join(', '))
    })
  }, [open])

  // 作答轮次变化:重置记分状态与逐题状态
  useEffect(() => {
    setScored(null)
    setRows({})
  }, [attemptId])

  // 新条目补行
  useEffect(() => {
    if (!sheet) return
    setRows((prev) => {
      let changed = false
      const next = { ...prev }
      for (const it of sheet.items) {
        if (!next[it.id]) {
          next[it.id] = emptyRow()
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [sheet])

  // 裁剪缩略图(试卷页原图 + 笔迹合成;本地渲染,不外发)
  useEffect(() => {
    if (!open || !sheet) return
    let cancelled = false
    const list = items.filter((it) => rectOf(it))
    if (list.length === 0) {
      setCrops({})
      return
    }
    setCropBusy(true)
    void (async () => {
      const next: Record<string, string | null> = {}
      for (const it of list) {
        const rect = rectOf(it)!
        const pageIndex = it.box!.page
        try {
          next[it.id] = await renderCropDataUrl({
            imageUrl: urls[String(pageIndex)],
            box: rect,
            pageWidth: PAGE_BASE_W,
            pageHeight: pageBaseHeight(pageIndex),
            strokes: getStrokesRef.current(pageIndex),
            maxPx: 420,
            quality: 0.8,
          })
        } catch {
          next[it.id] = null
        }
        if (cancelled) return
      }
      if (!cancelled) {
        setCrops(next)
        setCropBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, sheet, inkRevision, urls, sizes, items])

  useEffect(
    () => () => {
      abortRef.current?.abort()
    },
    [],
  )

  function updatePrefs(next: GradingPrefs) {
    setPrefs(next)
    void saveGradingPrefs(next)
  }

  function onEquivChange(text: string) {
    setEquivText(text)
    window.clearTimeout(equivTimerRef.current)
    equivTimerRef.current = window.setTimeout(() => {
      const equivalents = text
        .split(/[,\n，]/)
        .map((s) => s.trim())
        .filter(Boolean)
      updatePrefs(clampGradingPrefs({ ...prefsRef.current, equivalents }))
    }, 500)
  }

  function setRow(itemId: string, patch: Partial<RowState>) {
    setRows((prev) => ({ ...prev, [itemId]: { ...(prev[itemId] ?? emptyRow()), ...patch } }))
  }

  async function saveBox(box: NormRect) {
    if (!sheet || !boxEdit) return
    // 从库内重读后再改(防止持有的快照陈旧导致覆盖其他题目的框)
    const fresh = (await db.answerSheets.get(sheet.id)) ?? sheet
    const nextItems = fresh.items.map((it) =>
      it.id === boxEdit.itemId ? { ...it, box: { page: boxEdit.page, ...box } } : it,
    )
    await db.answerSheets.put({ ...fresh, items: nextItems })
    setBoxEdit(null)
  }

  const boxEditInitial = useMemo(() => {
    if (!boxEdit) return null
    const item = items.find((it) => it.id === boxEdit.itemId)
    if (!item?.box || item.box.page !== boxEdit.page) return null
    return rectOf(item)
  }, [boxEdit, items])

  const boxEditImageUrl = boxEdit ? urls[String(boxEdit.page)] : undefined

  async function openCloudConfirm() {
    try {
      setTarget(await visionTargetInfo(prefs.visionModel))
    } catch {
      setTarget(null)
    }
    setConfirmOpen(true)
  }

  async function startCloud() {
    const targets = items.filter((it) => it.box && crops[it.id])
    if (targets.length === 0) {
      message.warning(t('papers.grade.noCrops'))
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    setRunning(true)
    setProgress({ done: 0, total: targets.length })
    for (const it of targets) setRow(it.id, { cloudState: 'running' })
    try {
      const results = await recognizeHandwrittenAnswers(
        targets.map((it) => ({ number: it.number, dataUrl: crops[it.id]! })),
        {
          model: prefs.visionModel,
          signal: controller.signal,
          onProgress: (done, total, r) => {
            setProgress({ done, total })
            const item = targets.find((it) => it.number === r.number)
            if (!item) return
            setRows((prev) => {
              const cur = prev[item.id] ?? emptyRow()
              const recognized = r.ok ? tidyRecognized(r.answer) : cur.recognized
              const applied = r.ok && !cur.value
              return {
                ...prev,
                [item.id]: {
                  ...cur,
                  value: applied ? recognized : cur.value,
                  recognized,
                  gradedBy: applied ? 'cloud' : cur.gradedBy,
                  cloudState: r.ok ? 'ok' : 'fail',
                },
              }
            })
          },
        },
      )
      const failed = results.filter((r) => !r.ok)
      if (controller.signal.aborted) {
        message.info(t('papers.grade.cancelled'))
      } else if (failed.length === results.length && failed.length > 0) {
        const notConfigured = failed[0].error?.toLowerCase().includes('not configured')
        message.warning(notConfigured ? t('papers.grade.noKey') : t('papers.grade.allFailed'))
      } else if (failed.length > 0) {
        message.warning(t('papers.grade.someFailed', { n: failed.length }))
      }
    } finally {
      setRunning(false)
      abortRef.current = null
    }
  }

  function cancelCloud() {
    abortRef.current?.abort()
  }

  async function confirmScore() {
    if (!sheet || items.length === 0) return
    const now = new Date().toISOString()
    const itemIds = items.map((it) => it.id)
    let correct = 0
    await db.transaction(
      'rw',
      [db.practiceRecords, db.wrongQuestions, db.studySessions],
      async () => {
        // 幂等:清理本次 attempt 的旧记录(含其错题条目)
        const existing = await db.practiceRecords.where('questionId').anyOf(itemIds).toArray()
        for (const rec of existing) {
          if (rec.attemptId !== attemptId) continue
          await db.wrongQuestions.where('recordId').equals(rec.id).delete()
          await db.practiceRecords.delete(rec.id)
        }
        for (const item of items) {
          const row = rows[item.id] ?? emptyRow()
          const value = tidyRecognized(row.value)
          const isCorrect = row.mark ?? compareAnswer(value, item.answer, { equivalents: prefs.equivalents })
          if (isCorrect) correct += 1
          const recId = newId()
          await db.practiceRecords.put({
            id: recId,
            userId: LOCAL_USER_ID,
            questionId: item.id,
            passageId: paperId,
            module: 'reading',
            attemptId,
            userAnswer: value,
            isCorrect,
            durationS: elapsed,
            createdAt: now,
            gradedBy: row.gradedBy,
            ...(row.recognized && row.recognized !== value ? { recognized: row.recognized } : {}),
          })
          if (!isCorrect) {
            await db.wrongQuestions.put({
              id: newId(),
              userId: LOCAL_USER_ID,
              recordId: recId,
              questionId: item.id,
              reviewCount: 0,
              resolved: false,
            })
          }
        }
        await db.studySessions.put({
          id: newId(),
          userId: LOCAL_USER_ID,
          module: 'reading',
          startAt: startedAt,
          durationS: elapsed,
        })
      },
    )
    setScored({ correct, total: items.length })
    message.success(t('reading.session.submittedToast'))
  }

  const cloudReady = prefs.cloudEnabled
  const anyBox = items.some((it) => it.box)
  const wrongCount = scored ? scored.total - scored.correct : 0

  return (
    <Modal
      open={open}
      title={t('papers.grade.title')}
      width={920}
      footer={null}
      onCancel={onClose}
      className="papers-grade-modal"
    >
      {items.length === 0 ? (
        <div className="papers-grade-empty">
          <Typography.Text type="secondary">{t('papers.grade.noSheet')}</Typography.Text>
        </div>
      ) : (
        <>
          <div className="papers-grade-bar">
            <span className="papers-grade-count">{t('papers.grade.count', { n: items.length })}</span>
            <Button
              size="small"
              icon={<SettingOutlined />}
              data-grade-settings
              onClick={() => setSettingsOpen((s) => !s)}
            >
              {t('papers.grade.settings')}
            </Button>
            <Button
              size="small"
              icon={<CloudUploadOutlined />}
              disabled={!cloudReady || running || !anyBox}
              title={cloudReady ? undefined : t('papers.grade.cloudOff')}
              data-grade-cloud
              onClick={() => void openCloudConfirm()}
            >
              {t('papers.grade.cloudRun')}
            </Button>
            {running && (
              <>
                <span className="papers-grade-progress">
                  {t('papers.grade.progress', { done: progress.done, total: progress.total })}
                </span>
                <Button size="small" danger data-grade-cancel onClick={cancelCloud}>
                  {t('papers.grade.cancel')}
                </Button>
              </>
            )}
            <Button
              size="small"
              type="primary"
              disabled={running || scored !== null}
              data-grade-score
              onClick={() => void confirmScore()}
            >
              {scored ? t('papers.grade.scored') : t('papers.grade.confirmScore')}
            </Button>
          </div>

          {settingsOpen && (
            <div className="papers-grade-settings">
              <label className="papers-grade-setting">
                <Switch
                  size="small"
                  checked={prefs.cloudEnabled}
                  data-grade-cloud-switch
                  onChange={(v) => updatePrefs(clampGradingPrefs({ ...prefsRef.current, cloudEnabled: v }))}
                />
                <span>{t('papers.grade.cloudEnabled')}</span>
              </label>
              <Input
                size="small"
                style={{ width: 220 }}
                value={prefs.visionModel}
                placeholder={t('papers.grade.visionModelPh')}
                data-grade-model
                onChange={(e) => updatePrefs(clampGradingPrefs({ ...prefsRef.current, visionModel: e.target.value }))}
              />
              <Input
                size="small"
                style={{ width: 300 }}
                value={equivText}
                placeholder={t('papers.grade.equivalentsPh')}
                data-grade-equiv
                onChange={(e) => onEquivChange(e.target.value)}
              />
              <Typography.Text type="secondary" className="papers-grade-hint">
                {t('papers.grade.cloudHint')}
              </Typography.Text>
            </div>
          )}

          {scored && (
            <div className="papers-grade-summary" data-grade-summary>
              {t('papers.grade.scoreSummary', {
                correct: scored.correct,
                total: scored.total,
                wrong: wrongCount,
              })}
            </div>
          )}

          <div className="papers-grade-list">
            {items.map((item) => {
              const row = rows[item.id] ?? emptyRow()
              const computed = compareAnswer(row.value, item.answer, { equivalents: prefs.equivalents })
              const effective = row.mark ?? (row.value ? computed : false)
              return (
                <div className="papers-grade-row" key={item.id} data-grade-item={item.number}>
                  <span className="papers-grade-num">{item.number}</span>
                  <div className="papers-grade-crop">
                    {crops[item.id] ? (
                      <img src={crops[item.id]!} alt="" />
                    ) : (
                      <span className="papers-grade-nobox">
                        {cropBusy ? '…' : t('papers.grade.noBox')}
                      </span>
                    )}
                    <Button
                      size="small"
                      type="text"
                      icon={<ExpandOutlined />}
                      data-grade-box={item.number}
                      onClick={() => setBoxEdit({ itemId: item.id, page: item.box?.page ?? 0 })}
                    >
                      {item.box ? t('papers.grade.boxAdjust') : t('papers.grade.box')}
                    </Button>
                  </div>
                  <span className="papers-grade-standard">{item.answer}</span>
                  <div className="papers-grade-answer">
                    <Input
                      size="small"
                      value={row.value}
                      placeholder={t('papers.grade.placeholder')}
                      data-grade-input={item.number}
                      onChange={(e) =>
                        setRow(item.id, { value: e.target.value, gradedBy: 'manual' })
                      }
                    />
                    {row.cloudState === 'running' && <Tag>{t('papers.grade.recognizing')}</Tag>}
                    {row.cloudState === 'fail' && (
                      <Tag color="warning">{t('papers.grade.failManual')}</Tag>
                    )}
                    {row.cloudState === 'ok' && <Tag color="blue">{t('papers.grade.fromCloud')}</Tag>}
                  </div>
                  <div className="papers-grade-mark">
                    <Button
                      size="small"
                      type={row.mark === true ? 'primary' : 'default'}
                      icon={<CheckOutlined />}
                      aria-label={t('papers.grade.markRight')}
                      data-grade-right={item.number}
                      onClick={() => setRow(item.id, { mark: row.mark === true ? null : true, gradedBy: 'manual' })}
                    />
                    <Button
                      size="small"
                      danger={row.mark === false}
                      type={row.mark === false ? 'primary' : 'default'}
                      icon={<CloseOutlined />}
                      aria-label={t('papers.grade.markWrong')}
                      data-grade-wrong={item.number}
                      onClick={() => setRow(item.id, { mark: row.mark === false ? null : false, gradedBy: 'manual' })}
                    />
                    {row.mark === null && row.value && (
                      <span className={`papers-grade-preview${effective ? ' ok' : ' bad'}`} aria-hidden>
                        {effective ? '✓' : '✗'}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}

      <Modal
        open={confirmOpen}
        title={t('papers.grade.confirmTitle')}
        onCancel={() => setConfirmOpen(false)}
        onOk={() => {
          setConfirmOpen(false)
          void startCloud()
        }}
        okText={t('papers.grade.confirmOk')}
        cancelText={t('papers.grade.confirmCancel')}
      >
        <Typography.Paragraph>
          {t('papers.grade.confirmBody', {
            n: items.filter((it) => it.box).length,
            host: target?.host ?? '—',
            model: target?.model ?? '—',
          })}
        </Typography.Paragraph>
        {!target && (
          <Typography.Text type="warning">{t('papers.grade.noKey')}</Typography.Text>
        )}
      </Modal>

      <BoxRectEditor
        open={boxEdit !== null}
        title={t('papers.box.titleAnswer')}
        imageUrl={boxEditImageUrl}
        pageWidth={PAGE_BASE_W}
        pageHeight={boxEdit ? pageBaseHeight(boxEdit.page) : PAGE_BASE_W * 1.414}
        initial={boxEditInitial}
        pages={pageOptions}
        page={boxEdit?.page}
        onPageChange={(page) => setBoxEdit((s) => (s ? { ...s, page } : s))}
        onCancel={() => setBoxEdit(null)}
        onSave={(box) => void saveBox(box)}
      />
    </Modal>
  )
}