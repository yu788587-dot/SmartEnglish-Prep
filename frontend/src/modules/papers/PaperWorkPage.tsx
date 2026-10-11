import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate, useParams } from 'react-router-dom'
import { Button, Input, Popconfirm, Radio, Spin, Typography, message } from 'antd'
import {
  ArrowLeftOutlined,
  CheckOutlined,
  ClearOutlined,
  CloseOutlined,
  DragOutlined,
  EditOutlined,
  HighlightOutlined,
  RedoOutlined,
  UndoOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db, LOCAL_USER_ID, newId } from '@/db'
import type { PaperBlock, Question } from '@/db/types'
import { INK_COLORS, INK_WIDTHS } from '@/utils/ink-geometry'
import { getAnswerSheetForPaper } from '@/utils/answer-sheet'
import { useCurrentDomain } from '@/stores/domain'
import { domainPath } from '@/utils/exam-domain'
import PaperWholeView, { BlockView } from './PaperWholeView'
import PaperReadingView from './PaperReadingView'
import PaperGradingPanel from './PaperGradingPanel'
import {
  DEFAULT_INK_SETTINGS,
  useInkLayers,
  type InkSettings,
  type InkToolChoice,
} from './InkCanvas'
import './papers.css'

const TFNG_OPTIONS = ['TRUE', 'FALSE', 'NOT GIVEN'] as const

function formatTime(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function isCorrectAnswer(q: Question, ans: string | undefined): boolean {
  return (ans ?? '').trim().toUpperCase() === q.answer.trim().toUpperCase()
}

type ViewMode = 'whole' | 'read' | 'split'

interface FlatBlock {
  page: number
  block: PaperBlock
}

export default function PaperWorkPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id = '' } = useParams()
  const domain = useCurrentDomain()

  const paper = useLiveQuery(() => db.examPapers.get(id), [id])

  // 题块 refId → questions(保持卷面顺序)
  const questionIds = useMemo(() => {
    if (!paper) return []
    return paper.pages.flatMap((p) =>
      p.blocks.filter((b) => b.kind === 'question' && b.refId).map((b) => b.refId!),
    )
  }, [paper])

  const questions = useLiveQuery(
    async () => {
      if (questionIds.length === 0) return []
      const rows = await db.questions.bulkGet(questionIds)
      return rows.filter((r): r is Question => r !== undefined)
    },
    [questionIds.join('|')],
  )

  const [view, setView] = useState<ViewMode>('whole')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [submitted, setSubmitted] = useState(false)
  const [attemptId, setAttemptId] = useState(() => newId())
  const [elapsed, setElapsed] = useState(0)
  const [ink, setInk] = useState<InkSettings>(DEFAULT_INK_SETTINGS)
  const inkLayers = useInkLayers(id)

  const segments = useLiveQuery(
    async () => {
      const rows = await db.readingSegments.where('paperId').equals(id).toArray()
      return rows.sort((a, b) => a.seq - b.seq)
    },
    [id],
  )

  const sheet = useLiveQuery(() => getAnswerSheetForPaper(id), [id])
  const [gradingOpen, setGradingOpen] = useState(false)

  const inkRevision = useMemo(() => {
    if (!paper) return 0
    return paper.pages.reduce((n, p) => n + inkLayers.getStrokes(p.index).length, 0)
  }, [paper, inkLayers.getStrokes])

  const submittedRef = useRef(submitted)
  const elapsedRef = useRef(elapsed)
  submittedRef.current = submitted
  elapsedRef.current = elapsed

  const startedAtIso = useMemo(() => new Date().toISOString(), [attemptId])

  useEffect(() => {
    if (submitted) return
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [submitted, attemptId])

  // 未交卷离开:静默记录学习时长(≥5s 才算)
  useEffect(() => {
    return () => {
      if (submittedRef.current) return
      const duration = elapsedRef.current
      if (duration >= 5) {
        void db.studySessions.put({
          id: newId(),
          userId: LOCAL_USER_ID,
          module: 'reading',
          startAt: startedAtIso,
          durationS: duration,
        })
      }
    }
  }, [attemptId, startedAtIso])

  // 全部题块平铺(整卷视图渲染顺序)
  const flatBlocks: FlatBlock[] = useMemo(() => {
    if (!paper) return []
    return paper.pages.flatMap((p) => p.blocks.map((block) => ({ page: p.index, block })))
  }, [paper])

  // 旁注栏题型分组导航(连续同型合并,同 reading)
  const groups = useMemo(() => {
    if (!questions) return []
    const g: { type: Question['type']; firstId: string; count: number; start: number }[] = []
    for (const q of questions) {
      const last = g[g.length - 1]
      if (last && last.type === q.type) {
        last.count += 1
      } else {
        g.push({ type: q.type, firstId: q.id, count: 1, start: questions.indexOf(q) + 1 })
      }
    }
    return g
  }, [questions])

  const answeredCount = questions ? questions.filter((q) => answers[q.id]).length : 0
  const correctCount = questions
    ? questions.filter((q) => isCorrectAnswer(q, answers[q.id])).length
    : 0

  function scrollToGroup(firstId: string) {
    document.getElementById(`pq-${firstId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  async function submit() {
    if (!questions || questions.length === 0) return
    const now = new Date().toISOString()
    await db.transaction(
      'rw',
      [db.practiceRecords, db.wrongQuestions, db.studySessions],
      async () => {
        for (const q of questions) {
          const ans = answers[q.id] ?? ''
          const correct = isCorrectAnswer(q, ans)
          const recId = newId()
          await db.practiceRecords.put({
            id: recId,
            userId: LOCAL_USER_ID,
            questionId: q.id,
            passageId: q.passageId || id,
            module: 'reading',
            attemptId,
            userAnswer: ans,
            isCorrect: correct,
            durationS: elapsed,
            createdAt: now,
          })
          if (!correct) {
            await db.wrongQuestions.put({
              id: newId(),
              userId: LOCAL_USER_ID,
              recordId: recId,
              questionId: q.id,
              reviewCount: 0,
              resolved: false,
            })
          }
        }
        await db.studySessions.put({
          id: newId(),
          userId: LOCAL_USER_ID,
          module: 'reading',
          startAt: startedAtIso,
          durationS: elapsed,
        })
      },
    )
    setSubmitted(true)
    message.success(t('reading.session.submittedToast'))
  }

  function retake() {
    setAnswers({})
    setSubmitted(false)
    setElapsed(0)
    setAttemptId(newId())
    window.scrollTo({ top: 0 })
  }

  if (!paper || !questions) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        <Spin />
      </div>
    )
  }

  const total = questions.length
  const percent = total ? Math.round((correctCount / total) * 100) : 0
  const hasQuestions = total > 0

  return (
    <div className="papers-work">
      <header className="papers-header">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate(domainPath(domain, 'papers'))}>
          {t('papers.work.back')}
        </Button>
        <h1 className="papers-title">{paper.title}</h1>
        <span className="papers-timer">{formatTime(elapsed)}</span>
        <Button
          type="primary"
          ghost
          data-grade-open
          onClick={() => {
            if (!sheet || sheet.items.length === 0) {
              message.warning(t('papers.grade.noSheet'))
              return
            }
            setGradingOpen(true)
          }}
        >
          {t('papers.grade.open')}
        </Button>
        {hasQuestions &&
          (submitted ? (
            <Button onClick={retake}>{t('reading.session.retake')}</Button>
          ) : (
            <Button type="primary" onClick={() => void submit()} disabled={answeredCount === 0}>
              {t('reading.session.submit')}
            </Button>
          ))}
      </header>

      <div className="papers-toolbar">
        <Radio.Group
          value={view === 'split' ? undefined : view}
          onChange={(e) => setView(e.target.value as ViewMode)}
          optionType="button"
          buttonStyle="solid"
          options={[
            { value: 'whole', label: t('papers.work.whole') },
            { value: 'read', label: t('papers.work.read') },
          ]}
        />
        <Button
          size="small"
          type="text"
          data-view-split
          onClick={() => setView((v) => (v === 'split' ? 'whole' : 'split'))}
        >
          {view === 'split' ? t('papers.work.whole') : t('papers.work.split')}
        </Button>
        {hasQuestions && (
          <span className="papers-progress">
            {t('reading.session.answered')}{' '}
            <strong>
              {answeredCount}/{total}
            </strong>
          </span>
        )}
      </div>

      {view !== 'split' && (
        <div className="papers-toolbar papers-toolbar-ink">
          <InkToolbar
            settings={ink}
            onChange={setInk}
            undo={inkLayers.undo}
            redo={inkLayers.redo}
            canUndo={inkLayers.canUndo}
            canRedo={inkLayers.canRedo}
            hasInk={inkLayers.hasInk}
            onClear={() => inkLayers.clearAll(paper.pages.length)}
          />
        </div>
      )}

      {view === 'whole' && (
        <PaperWholeView
          pages={paper.pages}
          ink={{
            settings: ink,
            getStrokes: inkLayers.getStrokes,
            onCommit: inkLayers.commit,
          }}
        />
      )}

      {view === 'read' && (
        <PaperReadingView
          paperId={id}
          pages={paper.pages}
          segments={segments ?? []}
          ink={ink}
          getStrokes={inkLayers.getStrokes}
          onCommit={inkLayers.commit}
        />
      )}

      {view === 'split' && (
        <div className="papers-split">
          <article className="papers-doc">
            {paper.sections.length > 0
              ? paper.sections.map((sec) => (
                  <section key={sec.id}>
                    <h2 className="papers-sec-title">{sec.title}</h2>
                    {sec.kind && <span className="papers-sec-kind">{sec.kind}</span>}
                    {flatBlocks
                      .slice(sec.blockRange[0], sec.blockRange[1] + 1)
                      .map((fb, i) => (
                        <BlockView key={i} block={fb.block} />
                      ))}
                  </section>
                ))
              : flatBlocks.map((fb, i) => <BlockView key={i} block={fb.block} />)}
          </article>

          <aside className="papers-side">
            <div className="papers-side-progress">
              <div className="papers-side-bar" aria-hidden>
                <span style={{ width: `${total ? (answeredCount / total) * 100 : 0}%` }} />
              </div>
              <div className="papers-groups">
                {groups.map((g) => {
                  const range =
                    g.count > 1 ? `${g.start}–${g.start + g.count - 1}` : `${g.start}`
                  return (
                    <button
                      key={g.type + g.start}
                      type="button"
                      onClick={() => scrollToGroup(g.firstId)}
                    >
                      {t(`reading.qtype.${g.type}`)} {range}
                    </button>
                  )
                })}
              </div>
            </div>
            {submitted && (
              <div className="papers-score">
                <span className="papers-score-number">
                  {correctCount}
                  <span className="papers-score-total">/{total}</span>
                </span>
                <span className="papers-score-percent">{percent}%</span>
                <span className="papers-score-label">{t('reading.session.score')}</span>
              </div>
            )}
            <ol className="papers-q-list">
              {questions.map((q, i) => (
                <PaperQuestionItem
                  key={q.id}
                  q={q}
                  index={i + 1}
                  value={answers[q.id]}
                  submitted={submitted}
                  onChange={(v) => setAnswers((prev) => ({ ...prev, [q.id]: v }))}
                />
              ))}
            </ol>
          </aside>
        </div>
      )}

      <PaperGradingPanel
        open={gradingOpen}
        paperId={id}
        pages={paper.pages}
        sheetId={sheet?.id}
        attemptId={attemptId}
        startedAt={startedAtIso}
        elapsed={elapsed}
        inkRevision={inkRevision}
        getStrokes={inkLayers.getStrokes}
        onClose={() => setGradingOpen(false)}
      />
    </div>
  )
}

interface PaperQuestionItemProps {
  q: Question
  index: number
  value: string | undefined
  submitted: boolean
  onChange: (value: string) => void
}

/** 判分题目卡:mcq/match/tfng → Radio;gap → 文本输入(M19 新补控件)。 */
function PaperQuestionItem({ q, index, value, submitted, onChange }: PaperQuestionItemProps) {
  const { t } = useTranslation()
  const correct = isCorrectAnswer(q, value)
  const options: { key: string; text: string }[] =
    q.type === 'tfng'
      ? TFNG_OPTIONS.map((k) => ({ key: k, text: k }))
      : (q.options as { key: string; text: string }[])

  return (
    <li
      className={`papers-q-item${submitted ? (correct ? ' is-correct' : ' is-wrong') : ''}`}
      id={`pq-${q.id}`}
    >
      <div className="papers-q-head">
        <span className="papers-q-num">{index}</span>
        <span className="papers-q-stem">{q.stem}</span>
        {submitted &&
          (correct ? (
            <CheckOutlined className="papers-q-mark ok" aria-label="correct" />
          ) : (
            <CloseOutlined className="papers-q-mark bad" aria-label="wrong" />
          ))}
      </div>

      {q.type === 'gap' ? (
        <Input
          value={value ?? ''}
          disabled={submitted}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t('papers.work.gapPlaceholder')}
          className="papers-gap-input"
          allowClear
        />
      ) : (
        <Radio.Group
          value={value}
          disabled={submitted}
          onChange={(e) => onChange(e.target.value)}
          className="papers-q-options"
        >
          {options.map((opt) => (
            <Radio key={opt.key} value={opt.key}>
              {q.type === 'tfng' ? opt.text : `${opt.key}. ${opt.text}`}
            </Radio>
          ))}
        </Radio.Group>
      )}

      {submitted && !correct && (
        <div className="papers-q-review">
          <Typography.Text type="secondary">
            {t('reading.session.yourAnswer')}: {value ? value : '—'}
          </Typography.Text>
          <Typography.Text>
            {t('reading.session.correctAnswer')}: {q.answer}
          </Typography.Text>
          <Typography.Paragraph type="secondary" className="papers-q-explanation">
            {q.explanation}
          </Typography.Paragraph>
        </div>
      )}
      {submitted && correct && q.explanation && (
        <Typography.Paragraph type="secondary" className="papers-q-explanation">
          {q.explanation}
        </Typography.Paragraph>
      )}
    </li>
  )
}

/* ————— M29:手写工具条(浏览/钢笔/荧光笔/橡皮 + 颜色/粗细/撤销重做/清空) ————— */

const INK_TOOLS: { id: InkToolChoice; icon: ReactNode; label: string }[] = [
  { id: 'browse', icon: <DragOutlined />, label: 'papers.ink.browse' },
  { id: 'pen', icon: <EditOutlined />, label: 'papers.ink.pen' },
  { id: 'highlighter', icon: <HighlightOutlined />, label: 'papers.ink.highlighter' },
  { id: 'eraser', icon: <ClearOutlined />, label: 'papers.ink.eraser' },
]

interface InkToolbarProps {
  settings: InkSettings
  onChange: (s: InkSettings) => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  hasInk: boolean
  onClear: () => void
}

function InkToolbar({
  settings,
  onChange,
  undo,
  redo,
  canUndo,
  canRedo,
  hasInk,
  onClear,
}: InkToolbarProps) {
  const { t } = useTranslation()
  const colorEnabled = settings.tool === 'pen' || settings.tool === 'highlighter'
  return (
    <div className="papers-ink-toolbar" role="toolbar" aria-label={t('papers.ink.toolbar')}>
      <div className="papers-ink-tools">
        {INK_TOOLS.map((tool) => (
          <Button
            key={tool.id}
            size="small"
            type={settings.tool === tool.id ? 'primary' : 'default'}
            icon={tool.icon}
            data-ink-tool={tool.id}
            onClick={() => onChange({ ...settings, tool: tool.id })}
          >
            {t(tool.label)}
          </Button>
        ))}
      </div>
      <div className="papers-ink-colors">
        {INK_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`papers-ink-color${settings.color === c ? ' is-active' : ''}`}
            style={{ background: c }}
            disabled={!colorEnabled}
            data-ink-color={c}
            aria-label={`color ${c}`}
            onClick={() => onChange({ ...settings, color: c })}
          />
        ))}
      </div>
      <div className="papers-ink-widths">
        {INK_WIDTHS.map((w, i) => (
          <button
            key={w}
            type="button"
            className={`papers-ink-width${settings.width === w ? ' is-active' : ''}`}
            disabled={settings.tool !== 'pen'}
            data-ink-width={i + 1}
            aria-label={`width ${i + 1}`}
            onClick={() => onChange({ ...settings, width: w })}
          >
            <span style={{ width: 6 + i * 5, height: 6 + i * 5 }} />
          </button>
        ))}
      </div>
      <div className="papers-ink-actions">
        <Button
          size="small"
          icon={<UndoOutlined />}
          disabled={!canUndo}
          data-ink-action="undo"
          title={t('papers.ink.undo')}
          aria-label={t('papers.ink.undo')}
          onClick={undo}
        />
        <Button
          size="small"
          icon={<RedoOutlined />}
          disabled={!canRedo}
          data-ink-action="redo"
          title={t('papers.ink.redo')}
          aria-label={t('papers.ink.redo')}
          onClick={redo}
        />
        <Popconfirm title={t('papers.ink.clearConfirm')} onConfirm={onClear}>
          <Button size="small" danger icon={<ClearOutlined />} disabled={!hasInk} data-ink-action="clear">
            {t('papers.ink.clear')}
          </Button>
        </Popconfirm>
      </div>
    </div>
  )
}
