import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { Button, Popconfirm, Select, Typography, message } from 'antd'
import {
  ArrowRightOutlined,
  ImportOutlined,
  ScanOutlined,
  StarFilled,
  StarOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db } from '@/db'
import type { AnswerSheet, ExamType } from '@/db/types'
import { setDefaultAnswerSheet } from '@/utils/answer-sheet'
import { useCurrentDomain } from '@/stores/domain'
import { domainExamTypes, domainPath, examTypeInDomain } from '@/utils/exam-domain'
import './papers.css'

/**
 * M28 答案库列表:按考试类型 / 关联试卷筛选;支持绑定、解绑、设默认、删除。
 * M30:先按当前考试域分域,域内可再选具体 examType(雅思域含 t2/t1)。
 * 取答案的本地函数层在 utils/answer-sheet.ts(M29 判分复用同一套规则)。
 */
export default function AnswerListPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const domain = useCurrentDomain()

  const sheets = useLiveQuery(
    async () =>
      (await db.answerSheets.toArray())
        .filter((s) => examTypeInDomain(s.examType, domain))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [domain],
  )
  const papers = useLiveQuery(
    async () =>
      (await db.examPapers.toArray())
        .filter((p) => examTypeInDomain(p.examType, domain))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [domain],
  )

  const [examFilter, setExamFilter] = useState<ExamType | 'all'>('all')
  /** 'all' 全部 | 'none' 未绑定 | paperId 具体试卷 */
  const [paperFilter, setPaperFilter] = useState<string>('all')

  // 切域后旧筛选值可能落在域外(如从雅思切到六级)→ 视作「全部」,避免空列表困惑
  const examOptions = domainExamTypes(domain)
  const effectiveExamFilter: ExamType | 'all' =
    examFilter !== 'all' && !examOptions.includes(examFilter) ? 'all' : examFilter

  const rows = useMemo(
    () =>
      (sheets ?? []).filter((s) => {
        if (effectiveExamFilter !== 'all' && s.examType !== effectiveExamFilter) return false
        if (paperFilter === 'all') return true
        if (paperFilter === 'none') return !s.paperId
        return s.paperId === paperFilter
      }),
    [sheets, effectiveExamFilter, paperFilter],
  )

  /** 绑定/解绑:绑定到试卷时同步试卷的考试类型;解绑时移除关联键。 */
  async function bindSheet(sheet: AnswerSheet, paperId: string | undefined) {
    const paper = (papers ?? []).find((p) => p.id === paperId)
    const next: AnswerSheet = { ...sheet, examType: paper?.examType ?? sheet.examType }
    if (paperId) next.paperId = paperId
    else delete next.paperId
    await db.answerSheets.put(next)
  }

  async function makeDefault(sheetId: string) {
    await setDefaultAnswerSheet(sheetId)
    message.success(t('answers.list.defaultDone'))
  }

  async function removeSheet(sheet: AnswerSheet) {
    await db.answerSheets.delete(sheet.id)
    message.success(t('answers.list.deleted', { title: sheet.title }))
  }

  return (
    <div className="papers-page">
      <Typography.Title level={2} style={{ fontFamily: 'var(--font-serif)' }}>
        {t('answers.list.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ maxWidth: '60ch' }}>
        {t('answers.list.subtitle')}
      </Typography.Paragraph>

      <div className="answers-actions">
        <Button type="primary" icon={<ImportOutlined />} onClick={() => navigate(domainPath(domain, 'answers/import'))}>
          {t('answers.list.import')}
        </Button>
        <Button icon={<ScanOutlined />} onClick={() => navigate('/scan')}>
          {t('answers.list.goScan')}
        </Button>
        <span className="answers-filter-label">{t('answers.list.filterExam')}</span>
        <Select<ExamType | 'all'>
          size="small"
          value={effectiveExamFilter}
          onChange={setExamFilter}
          style={{ width: 132 }}
          options={[
            { value: 'all', label: t('answers.list.all') },
            ...examOptions.map((v) => ({ value: v, label: t(`papers.exam.${v}`, { defaultValue: v }) })),
          ]}
        />
        <span className="answers-filter-label">{t('answers.list.filterPaper')}</span>
        <Select<string>
          size="small"
          value={paperFilter}
          onChange={setPaperFilter}
          style={{ width: 180 }}
          options={[
            { value: 'all', label: t('answers.list.all') },
            { value: 'none', label: t('answers.list.unbound') },
            ...(papers ?? []).map((p) => ({ value: p.id, label: p.title })),
          ]}
        />
      </div>

      {rows.length === 0 && (
        <div className="papers-empty">
          <Typography.Text type="secondary">{t('answers.list.empty')}</Typography.Text>
        </div>
      )}

      {rows.length > 0 && (
        <div className="answers-list">
          {rows.map((s) => (
            <div key={s.id} className="answers-row">
              <button type="button" className="answers-main" onClick={() => navigate(domainPath(domain, `answers/${s.id}`))}>
                <span className="answers-title">
                  {s.title}
                  {s.isDefault && <StarFilled className="answers-default-mark" aria-label="default" />}
                </span>
                <span className="answers-leader" aria-hidden />
                <span className="answers-meta">
                  <span className="answers-tag">{t(`papers.exam.${s.examType}`, { defaultValue: s.examType })}</span>
                  <span>
                    {s.pages.length} {t('answers.list.pagesUnit')}
                  </span>
                  <span>
                    {s.items.length} {t('answers.list.itemsUnit')}
                  </span>
                  <span className="answers-source">{t(`answers.source.${s.source}`)}</span>
                  <ArrowRightOutlined className="toc-arrow" />
                </span>
              </button>
              <span className="answers-ops">
                <Select<string | undefined>
                  size="small"
                  allowClear
                  placeholder={t('answers.list.bind')}
                  value={s.paperId}
                  onChange={(v) => void bindSheet(s, v)}
                  style={{ width: 150 }}
                  options={[
                    ...(papers ?? []).map((p) => ({ value: p.id, label: p.title })),
                    // 试卷被删除但绑定残留:显示占位而不是裸 id,解绑或重绑即可恢复
                    ...(s.paperId && !(papers ?? []).some((p) => p.id === s.paperId)
                      ? [{ value: s.paperId, label: t('answers.list.missingPaper') }]
                      : []),
                  ]}
                />
                <Button
                  size="small"
                  icon={<StarOutlined />}
                  disabled={!s.paperId || s.isDefault}
                  onClick={() => void makeDefault(s.id)}
                >
                  {t('answers.list.setDefault')}
                </Button>
                <Popconfirm title={t('answers.list.deleteConfirm')} onConfirm={() => void removeSheet(s)}>
                  <Button size="small" danger>
                    {t('answers.list.delete')}
                  </Button>
                </Popconfirm>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}