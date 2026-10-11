import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { Button, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { ArrowRightOutlined, FileImageOutlined, SolutionOutlined } from '@ant-design/icons'
import { db } from '@/db'
import { useCurrentDomain } from '@/stores/domain'
import { domainPath, examTypeInDomain } from '@/utils/exam-domain'
import './papers.css'

export default function PaperListPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const domain = useCurrentDomain()

  const papers = useLiveQuery(
    async () =>
      (await db.examPapers.toArray())
        .filter((p) => examTypeInDomain(p.examType, domain))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [domain],
  )

  const rows = papers ?? []

  return (
    <div className="papers-page">
      <Typography.Title level={2} style={{ fontFamily: 'var(--font-serif)' }}>
        {t('papers.list.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ maxWidth: '56ch' }}>
        {t('papers.list.subtitle')}
      </Typography.Paragraph>

      <div style={{ marginBottom: 8 }}>
        <Button icon={<SolutionOutlined />} onClick={() => navigate(domainPath(domain, 'answers'))}>
          {t('answers.entry')}
        </Button>
      </div>

      {rows.length === 0 && (
        <div className="papers-empty">
          <Typography.Text type="secondary">{t('papers.list.empty')}</Typography.Text>
          <div style={{ marginTop: 12 }}>
            <Button icon={<FileImageOutlined />} onClick={() => navigate('/scan')}>
              {t('papers.list.goScan')}
            </Button>
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="toc" role="list">
          {rows.map((p, i) => (
            <button
              key={p.id}
              type="button"
              role="listitem"
              className="toc-row"
              onClick={() => navigate(domainPath(domain, `papers/${p.id}`))}
            >
              <span className="toc-num">{String(i + 1).padStart(2, '0')}</span>
              <span className="toc-title">{p.title}</span>
              <span className="toc-leader" aria-hidden />
              <span className="toc-meta">
                <span className="toc-level">{t(`papers.exam.${p.examType}`, { defaultValue: p.examType })}</span>
                <span>
                  {p.pages.length} {t('papers.list.pages')}
                </span>
                <ArrowRightOutlined className="toc-arrow" />
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
