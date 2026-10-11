import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate, useParams } from 'react-router-dom'
import { Button, Input, Select, Spin, Typography, message } from 'antd'
import { ArrowLeftOutlined, DeleteOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db, newId } from '@/db'
import type { AnswerItem, ExamType } from '@/db/types'
import { useCurrentDomain } from '@/stores/domain'
import { defaultExamTypeOfDomain, domainExamTypes, domainPath } from '@/utils/exam-domain'
import PaperWholeView from './PaperWholeView'
import './papers.css'

/**
 * M28 答案详情:整卷查看(与试卷页同一公共组件,可缩放)+ 结构化答案条目校对。
 * 条目是 M29 判分取答案的数据源,可增删改后保存。
 */
export default function AnswerWorkPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id = '' } = useParams()
  const domain = useCurrentDomain()

  const sheet = useLiveQuery(() => db.answerSheets.get(id), [id])

  const [title, setTitle] = useState('')
  const [examType, setExamType] = useState<ExamType>(() => defaultExamTypeOfDomain(domain))
  const [items, setItems] = useState<AnswerItem[]>([])
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  // 仅在切换答案卷时同步本地编辑缓冲,避免覆盖正在编辑的内容
  useEffect(() => {
    if (!sheet) return
    setTitle(sheet.title)
    setExamType(sheet.examType)
    setItems(sheet.items)
    setDirty(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet?.id])

  const pages = useMemo(() => sheet?.pages ?? [], [sheet])

  function patchItem(itemId: string, patch: Partial<AnswerItem>) {
    setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, ...patch } : it)))
    setDirty(true)
  }

  function addItem() {
    setItems((prev) => [
      ...prev,
      { id: newId(), number: String(prev.length + 1), answer: '' },
    ])
    setDirty(true)
  }

  function removeItem(itemId: string) {
    setItems((prev) => prev.filter((it) => it.id !== itemId))
    setDirty(true)
  }

  async function save() {
    if (!sheet) return
    setSaving(true)
    try {
      await db.answerSheets.put({ ...sheet, title: title.trim() || sheet.title, examType, items })
      setDirty(false)
      message.success(t('answers.work.saved'))
    } finally {
      setSaving(false)
    }
  }

  if (!sheet) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        <Spin />
      </div>
    )
  }

  return (
    <div className="papers-work">
      <header className="papers-header">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate(domainPath(domain, 'answers'))}>
          {t('answers.work.back')}
        </Button>
        <Input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value)
            setDirty(true)
          }}
          className="answers-title-input"
        />
        <Select<ExamType>
          size="small"
          value={examType}
          onChange={(v) => {
            setExamType(v)
            setDirty(true)
          }}
          style={{ width: 124 }}
          options={domainExamTypes(domain).map((v) => ({ value: v, label: t(`papers.exam.${v}`, { defaultValue: v }) }))}
        />
        <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={!dirty} onClick={() => void save()}>
          {t('answers.work.save')}
        </Button>
      </header>

      <Typography.Paragraph type="secondary" style={{ marginTop: 12, maxWidth: '60ch' }}>
        {t('answers.work.hint')}
      </Typography.Paragraph>

      <PaperWholeView pages={pages} />

      <section className="answers-items">
        <div className="answers-items-head">
          <span className="answers-items-label">{t('answers.work.items')}</span>
          <span className="answers-count">
            {t('answers.list.itemsUnit')} · {items.length}
          </span>
          <Button size="small" icon={<PlusOutlined />} onClick={addItem}>
            {t('answers.work.addItem')}
          </Button>
        </div>
        <div className="answers-item-rows">
          {items.map((it) => (
            <div key={it.id} className="answers-item-row">
              <Input
                size="small"
                value={it.number}
                onChange={(e) => patchItem(it.id, { number: e.target.value })}
                className="answers-item-num"
                placeholder={t('answers.work.numberPlaceholder')}
              />
              <Input
                size="small"
                value={it.answer}
                onChange={(e) => patchItem(it.id, { answer: e.target.value })}
                placeholder={t('answers.work.answerPlaceholder')}
              />
              {it.kind && <span className="answers-item-kind">{it.kind}</span>}
              <Button size="small" danger type="text" icon={<DeleteOutlined />} onClick={() => removeItem(it.id)} />
            </div>
          ))}
          {items.length === 0 && (
            <Typography.Text type="secondary">{t('answers.work.noItems')}</Typography.Text>
          )}
        </div>
        <Typography.Paragraph type="secondary" className="answers-items-hint">
          {t('answers.work.bindHint')}
        </Typography.Paragraph>
      </section>
    </div>
  )
}