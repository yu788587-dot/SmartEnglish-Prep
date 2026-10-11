import { useEffect, useMemo } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { Button, Typography } from 'antd'
import { CheckOutlined, RedoOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db } from '@/db'
import { ensureSeeded } from '@/db/seed'
import type { EssayReview, PracticeRecord, Question } from '@/db/types'
import { isMastered, isPendingReview } from '@/utils/srs'
import { useCurrentDomain } from '@/stores/domain'
import {
  LEGACY_DEFAULT_DOMAIN,
  domainOfExamType,
  domainPath,
  examTypeInDomain,
  type ExamDomain,
} from '@/utils/exam-domain'
// 账本样式与数据页共用(ledger / week strip / wrong book 都在 ledger 样式表)
import '../data/data.css'

function fmtDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600)
  const m = Math.round((totalSeconds % 3600) / 60)
  return h > 0 ? `${h} h ${m} min` : `${m} min`
}

function dayKey(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10)
}

/** M30:P1 域内推荐练习顺序(常量即配置;四步都为当前域内容)。 */
const RECOMMEND_STEPS = [
  { key: 'reading', section: 'reading' },
  { key: 'listening', section: 'listening' },
  { key: 'translation', section: 'translation' },
  { key: 'writing', section: 'writing' },
] as const
type RecommendKey = (typeof RECOMMEND_STEPS)[number]['key']

export default function DashboardPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const domain = useCurrentDomain()

  useEffect(() => {
    void ensureSeeded()
  }, [])

  const records = useLiveQuery(() => db.practiceRecords.toArray(), [])
  const reviews = useLiveQuery(() => db.essayReviews.toArray(), [])
  const notes = useLiveQuery(() => db.notes.toArray(), [])
  // 学习时长与单词为跨域共享模块:保持全局统计(M30 口径)
  const sessions = useLiveQuery(() => db.studySessions.toArray(), [])
  const wrongRows = useLiveQuery(() => db.wrongQuestions.toArray(), [])
  // M30:域归属判定与推荐计数所需的旁表一次取齐(含 M29 试卷错题的答案条目)
  const side = useLiveQuery(async () => {
    const [passages, papers, topics, essays, transTopics, materials, questions, sheets] =
      await Promise.all([
        db.passages.toArray(),
        db.examPapers.toArray(),
        db.topics.toArray(),
        db.essays.toArray(),
        db.translationTopics.toArray(),
        db.listeningMaterials.toArray(),
        db.questions.toArray(),
        db.answerSheets.toArray(),
      ])
    return { passages, papers, topics, essays, transTopics, materials, questions, sheets }
  }, [])

  const view = useMemo(() => {
    const paperById = new Map((side?.papers ?? []).map((p) => [p.id, p]))
    const passageById = new Map((side?.passages ?? []).map((p) => [p.id, p]))
    const questionById = new Map((side?.questions ?? []).map((q) => [q.id, q]))
    const recordById = new Map((records ?? []).map((r) => [r.id, r]))
    const topicById = new Map((side?.topics ?? []).map((tp) => [tp.id, tp]))
    const essayById = new Map((side?.essays ?? []).map((e) => [e.id, e]))
    // M29:试卷判分的错题(questionId = 答案条目 id)通过答案库条目回填显示信息
    const paperItemById = new Map<string, { number: string; answer: string }>()
    for (const s of side?.sheets ?? []) {
      for (const it of s.items) paperItemById.set(it.id, { number: it.number, answer: it.answer })
    }

    /** 记录 → 考试域:试卷判分记录(passageId = 试卷 id)按试卷,其余按题库文章 */
    const domainOfPassageId = (passageId: string): ExamDomain => {
      const paper = paperById.get(passageId)
      if (paper) return domainOfExamType(paper.examType)
      return domainOfExamType(passageById.get(passageId)?.examType)
    }
    const domainOfRecord = (r: PracticeRecord): ExamDomain => domainOfPassageId(r.passageId)
    const domainOfReview = (rv: EssayReview): ExamDomain =>
      domainOfExamType(topicById.get(essayById.get(rv.essayId)?.topicId ?? '')?.examType)

    // 阅读正确率(仅当前域):每次交卷的正确率取平均
    const attempts = new Map<string, { correct: number; total: number }>()
    for (const r of records ?? []) {
      if (r.module !== 'reading') continue
      if (domainOfRecord(r) !== domain) continue
      const a = attempts.get(r.attemptId) ?? { correct: 0, total: 0 }
      a.total += 1
      if (r.isCorrect) a.correct += 1
      attempts.set(r.attemptId, a)
    }
    const attemptValues = [...attempts.values()].map((a) => a.correct / a.total)
    const readingAccuracy =
      attemptValues.length > 0
        ? Math.round((attemptValues.reduce((s, v) => s + v, 0) / attemptValues.length) * 100)
        : null

    const graded = (reviews ?? []).filter(
      (r) => r.overall > 0 && !(r.feedback as { degraded?: boolean })?.degraded,
    )
    const domainGraded = graded.filter((r) => domainOfReview(r) === domain)
    const writingAvg =
      domainGraded.length > 0
        ? Math.round((domainGraded.reduce((s, r) => s + r.overall, 0) / domainGraded.length) * 10) /
          10
        : null

    const totalSeconds = (sessions ?? []).reduce((s, x) => s + x.durationS, 0)

    // 最近 7 天每日时长(秒;跨域共享模块,全局)
    const days: { key: string; label: string; seconds: number }[] = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date()
      d.setDate(d.getDate() - i)
      const key = d.toISOString().slice(0, 10)
      days.push({ key, label: t(`dashboard.weekday.${d.getDay()}`), seconds: 0 })
    }
    const dayIndex = new Map(days.map((d, i) => [d.key, i]))
    for (const s of sessions ?? []) {
      const idx = dayIndex.get(dayKey(s.startAt))
      if (idx !== undefined) days[idx].seconds += s.durationS
    }
    // 单词本:排除已删除的墓碑记录(跨域共享,全局)
    const aliveNotes = (notes ?? []).filter((n) => !n.deletedAt)

    // 错题本(仅当前域):归属走练习记录;无记录的孤立行按默认域
    const wrongs = (wrongRows ?? [])
      .map((w) => {
        const record = recordById.get(w.recordId)
        return {
          ...w,
          question: questionById.get(w.questionId),
          record,
          paperItem: paperItemById.get(w.questionId),
          domainOf: record ? domainOfRecord(record) : LEGACY_DEFAULT_DOMAIN,
        }
      })
      .filter((w) => w.domainOf === domain)
      .sort(
        (a, b) =>
          Number(a.resolved) - Number(b.resolved) ||
          (b.record?.createdAt ?? '').localeCompare(a.record?.createdAt ?? ''),
      )

    // 推荐顺序卡:每域四模块的可用条目数
    const counts: Record<RecommendKey, number> = {
      reading: (side?.passages ?? []).filter(
        (p) => p.module === 'reading' && examTypeInDomain(p.examType, domain),
      ).length,
      listening: (side?.materials ?? []).filter((m) => examTypeInDomain(m.examType, domain)).length,
      translation: (side?.transTopics ?? []).filter((tp) => examTypeInDomain(tp.examType, domain))
        .length,
      writing: (side?.topics ?? []).filter((tp) => examTypeInDomain(tp.examType, domain)).length,
    }

    return { readingAccuracy, writingAvg, noteCount: aliveNotes.length, dueWords: aliveNotes.filter((n) => isPendingReview(n)).length, masteredWords: aliveNotes.filter((n) => isMastered(n.mastery)).length, totalSeconds, days, wrongs, counts }
  }, [records, reviews, notes, sessions, wrongRows, side, t, domain])

  const openWrongs = view.wrongs.filter((w) => !w.resolved)
  const maxSeconds = Math.max(60, ...view.days.map((d) => d.seconds))
  const todayKey = new Date().toISOString().slice(0, 10)

  async function resolveWrong(id: string) {
    await db.wrongQuestions.update(id, { resolved: true })
  }

  async function retryWrong(row: {
    id: string
    question?: Question
    record?: PracticeRecord
  }) {
    // 重刷 = 回到该题来源重新作答(题库阅读 / 试卷);同时销账本条
    await db.wrongQuestions.update(row.id, { resolved: true })
    const passageId = row.question?.passageId
    if (passageId) {
      navigate(domainPath(domain, `reading/${passageId}`))
      return
    }
    const paperId = row.record?.passageId
    if (paperId) navigate(domainPath(domain, `papers/${paperId}`))
  }

  return (
    <div className="dash-page">
      <Typography.Title level={2} style={{ fontFamily: 'var(--font-serif)' }}>
        {t('dashboard.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ maxWidth: '52ch' }}>
        {t('dashboard.subtitle')}
      </Typography.Paragraph>

      <div className="section-label">{t('dashboard.recommend.title')}</div>
      <Typography.Paragraph type="secondary" className="dash-order-hint">
        {t('dashboard.recommend.hint')}
      </Typography.Paragraph>
      <div className="dash-order">
        {RECOMMEND_STEPS.map((s, i) => (
          <button
            key={s.key}
            type="button"
            className="dash-order-step"
            onClick={() => navigate(domainPath(domain, s.section))}
          >
            <span className="dash-order-no">{i + 1}</span>
            <span>{t(`nav.${s.key}`)}</span>
            <span className="dash-order-count">{view.counts[s.key]}</span>
          </button>
        ))}
      </div>

      <div className="ledger">
        <div className="ledger-row">
          <span className="ledger-label">{t('dashboard.readingAccuracy')}</span>
          <span className="ledger-dots" aria-hidden />
          <span className="ledger-value">
            {view.readingAccuracy !== null ? `${view.readingAccuracy}%` : '—'}
          </span>
        </div>
        <div className="ledger-row">
          <span className="ledger-label">{t('dashboard.writingAvg')}</span>
          <span className="ledger-dots" aria-hidden />
          <span className="ledger-value">
            {view.writingAvg !== null ? `${view.writingAvg} / 9` : '—'}
          </span>
        </div>
        <div className="ledger-row">
          <span className="ledger-label">{t('dashboard.noteCount')}</span>
          <span className="ledger-dots" aria-hidden />
          <span className="ledger-value">{view.noteCount}</span>
        </div>
        <div className="ledger-row">
          <span className="ledger-label">
            <Typography.Link onClick={() => navigate('/words?due=1')}>
              {t('dashboard.dueWords')}
            </Typography.Link>
          </span>
          <span className="ledger-dots" aria-hidden />
          <span className="ledger-value">{view.dueWords}</span>
        </div>
        <div className="ledger-row">
          <span className="ledger-label">{t('dashboard.masteredWords')}</span>
          <span className="ledger-dots" aria-hidden />
          <span className="ledger-value">{view.masteredWords}</span>
        </div>
        <div className="ledger-row">
          <span className="ledger-label">{t('dashboard.totalTime')}</span>
          <span className="ledger-dots" aria-hidden />
          <span className="ledger-value">{fmtDuration(view.totalSeconds)}</span>
        </div>
      </div>

      <div className="section-label">{t('dashboard.last7')}</div>
      <div className="week-strip">
        {view.days.map((d) => {
          const scale = Math.max(0.04, d.seconds / maxSeconds)
          return (
            <div className="week-col" key={d.key}>
              <span className="week-track">
                <span
                  className={`week-fill${d.key === todayKey ? ' is-today' : ''}`}
                  style={{ transform: `scaleY(${scale})` }}
                  title={`${d.key}: ${fmtDuration(d.seconds)}`}
                />
              </span>
              <span className="week-min">{Math.round(d.seconds / 60)}</span>
              <span className="week-label">{d.label}</span>
            </div>
          )
        })}
      </div>

      <div className="section-label">
        {t('dashboard.wrongBook')} · {openWrongs.length}
      </div>
      {view.wrongs.length === 0 && (
        <Typography.Text type="secondary">{t('wrongbook.empty')}</Typography.Text>
      )}
      {view.wrongs.map((w) => (
        <div className={`wrong-row${w.resolved ? ' is-resolved' : ''}`} key={w.id}>
          <div className="wrong-main">
            <span className="wrong-stem">
              {w.question?.stem ??
                (w.paperItem ? t('wrongbook.paperItem', { n: w.paperItem.number }) : w.questionId)}
            </span>
            {!w.resolved && (w.question || w.paperItem) && (
              <span className="wrong-answers">
                <Typography.Text type="secondary">
                  {t('reading.session.yourAnswer')}:{' '}
                  {w.record?.userAnswer != null ? String(w.record.userAnswer) : '—'}
                </Typography.Text>
                <Typography.Text>
                  {t('reading.session.correctAnswer')}: {w.question?.answer ?? w.paperItem?.answer}
                </Typography.Text>
                {w.question?.explanation && (
                  <Typography.Text type="secondary" className="wrong-explain">
                    {w.question.explanation}
                  </Typography.Text>
                )}
              </span>
            )}
          </div>
          <div className="wrong-actions">
            {!w.resolved && (
              <>
                <Button
                  size="small"
                  icon={<RedoOutlined />}
                  onClick={() => void retryWrong(w)}
                >
                  {t('wrongbook.retry')}
                </Button>
                <Button size="small" onClick={() => void resolveWrong(w.id)}>
                  {t('wrongbook.resolve')}
                </Button>
              </>
            )}
            {w.resolved && <CheckOutlined className="wrong-resolved-mark" aria-label="resolved" />}
          </div>
        </div>
      ))}
      {view.wrongs.length > 0 && (
        <Typography.Text type="secondary" className="wrong-hint">
          {t('wrongbook.hint', { n: openWrongs.length })}
        </Typography.Text>
      )}
    </div>
  )
}