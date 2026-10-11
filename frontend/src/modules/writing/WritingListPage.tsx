import { useEffect, useMemo } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { Spin, Typography } from 'antd'
import { ArrowRightOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db } from '@/db'
import { ensureSeeded } from '@/db/seed'
import { useCurrentDomain } from '@/stores/domain'
import { domainExamTypes, domainOfExamType, domainPath } from '@/utils/exam-domain'
import './writing.css'

export default function WritingListPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const domain = useCurrentDomain()

  useEffect(() => {
    void ensureSeeded()
  }, [])

  const topics = useLiveQuery(() => db.topics.toArray(), [])
  const essays = useLiveQuery(
    async () => {
      const rows = await db.essays.toArray()
      const reviews = await db.essayReviews.toArray()
      return rows
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((e) => ({
          ...e,
          review: reviews
            .filter((r) => r.essayId === e.id)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0],
        }))
    },
    [],
  )

  const grouped = domainExamTypes(domain)
    .map((exam) => ({
      exam,
      items: (topics ?? []).filter((t) => t.examType === exam),
    }))
    .filter((g) => g.items.length > 0)

  // 我的作文按域过滤:经 topicId 归属该域;无关联话题的(裸题目)归默认域
  const myEssays = useMemo(() => {
    const topicById = new Map((topics ?? []).map((tp) => [tp.id, tp]))
    return (essays ?? []).filter(
      (e) => domainOfExamType(topicById.get(e.topicId ?? '')?.examType) === domain,
    )
  }, [essays, topics, domain])

  if (!topics || !essays) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        <Spin />
      </div>
    )
  }

  return (
    <div className="writing-page">
      <Typography.Title level={2} style={{ fontFamily: 'var(--font-serif)' }}>
        {t('writing.list.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ maxWidth: '52ch' }}>
        {t('writing.list.subtitle')}
      </Typography.Paragraph>

      {grouped.map((g) => (
        <section key={g.exam}>
          <div className="writing-group-label">{t(`writing.exam.${g.exam}`)}</div>
          {g.items.map((topic) => (
            <button
              key={topic.id}
              type="button"
              className="writing-row"
              onClick={() => navigate(domainPath(domain, `writing/write/${topic.id}`))}
            >
              <span className="writing-row-title">{topic.prompt}</span>
              <span className="writing-row-meta">
                {topic.category && <span>{topic.category}</span>}
                <ArrowRightOutlined className="writing-row-arrow" />
              </span>
            </button>
          ))}
        </section>
      ))}

      {myEssays.length > 0 && (
        <section style={{ marginTop: 40 }}>
          <div className="writing-group-label">{t('writing.list.myEssays')}</div>
          {myEssays.map((e) => (
            <button
              key={e.id}
              type="button"
              className="writing-row"
              onClick={() => navigate(domainPath(domain, `writing/report/${e.id}`))}
            >
              <span className="writing-row-title">{e.prompt ?? e.content.slice(0, 80)}</span>
              <span className="writing-row-meta">
                <span>
                  {e.wordCount} {t('writing.list.words')}
                </span>
                <span>{new Date(e.updatedAt).toLocaleDateString()}</span>
                {e.review &&
                  !(e.review.feedback as { degraded?: boolean })?.degraded && (
                    <span className="writing-row-band">
                      {t('writing.list.reviewed')} {e.review.overall}
                    </span>
                  )}
                <ArrowRightOutlined className="writing-row-arrow" />
              </span>
            </button>
          ))}
        </section>
      )}

      {grouped.length === 0 && myEssays.length === 0 && (
        <Typography.Text type="secondary">{t('writing.list.empty')}</Typography.Text>
      )}
    </div>
  )
}
