import { Button, Checkbox, Empty, Input, Tag } from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ScanEntry, ScanSense } from '@/schemas/scan-vision'
import type { PrescreenedEntry } from '@/utils/scan-vision-merge'

/**
 * M39:词条卡片列表(计划 §8.2,用户已确认口径)。
 *
 * 自动进卡片,不强制逐条确认;默认勾选规则由 prescreenEntries 决定。
 * 可编辑:词头、音标、义项(词性+释义)、搭配/短语/派生/词根(逗号分隔);
 * 可删除整卡;可手动加词。「已在单词本」的卡片勾选导入时只补空字段。
 */

interface EntryCardListProps {
  cards: PrescreenedEntry[]
  examDomainLabel?: string
  onToggle: (id: string, checked: boolean) => void
  onPatch: (id: string, patch: Partial<ScanEntry>) => void
  onRemove: (id: string) => void
  onAddManual: () => void
}

const CONF_COLOR: Record<ScanEntry['confidence'], string> = {
  high: 'green',
  medium: 'orange',
  low: 'red',
}

const LIST_FIELDS = [
  ['collocations', 6],
  ['phrases', 6],
  ['derivatives', 8],
  ['roots', 4],
] as const

type ListFieldKey = (typeof LIST_FIELDS)[number][0]

/** 逗号分隔编辑:join(', ') 展示,change 即按 [,，;；] 切分去空去重。 */
function parseList(text: string): string[] | undefined {
  const items = text
    .split(/[,，;；]/)
    .map((s) => s.trim())
    .filter(Boolean)
  return [...new Set(items)].length > 0 ? [...new Set(items)] : undefined
}

export default function EntryCardList({ cards, onToggle, onPatch, onRemove, onAddManual }: EntryCardListProps) {
  const { t } = useTranslation()

  const listValues = useMemo(() => {
    const m = new Map<string, Map<string, string>>()
    for (const card of cards) {
      const perCard = new Map<string, string>()
      for (const [key] of LIST_FIELDS) {
        const value = card.entry[key] as readonly string[] | undefined
        perCard.set(key, (value ?? []).join(', '))
      }
      m.set(card.id, perCard)
    }
    return m
  }, [cards])

  function patchList(id: string, key: ListFieldKey, text: string) {
    onPatch(id, { [key]: parseList(text) } as Partial<ScanEntry>)
  }

  function patchSense(id: string, index: number, patch: Partial<ScanSense>) {
    const card = cards.find((c) => c.id === id)
    if (!card) return
    const senses = card.entry.senses.map((s, i) => (i === index ? { ...s, ...patch } : s))
    onPatch(id, { senses })
  }

  function addSense(id: string) {
    const card = cards.find((c) => c.id === id)
    if (!card) return
    if (card.entry.senses.length >= 5) return
    onPatch(id, { senses: [...card.entry.senses, { pos: '', meaningZh: '' }] })
  }

  function removeSense(id: string, index: number) {
    const card = cards.find((c) => c.id === id)
    if (!card || card.entry.senses.length <= 1) return
    onPatch(id, { senses: card.entry.senses.filter((_, i) => i !== index) })
  }

  if (cards.length === 0) {
    return <Empty description={t('scan.vision.empty')} style={{ padding: '24px 0' }} />
  }

  return (
    <div className="entry-cards">
      <div className="entry-cards-toolbar">
        <Button size="small" icon={<PlusOutlined />} onClick={onAddManual}>
          {t('scan.vision.addManual')}
        </Button>
      </div>
      {cards.map((card) => {
        const { entry } = card
        return (
          <div key={card.id} className={`entry-card${card.checked ? ' is-checked' : ''}${card.exists ? ' is-existing' : ''}`}>
            <div className="entry-card-head">
              <Checkbox
                checked={card.checked}
                onChange={(e) => onToggle(card.id, e.target.checked)}
                aria-label={t('scan.vision.selectCard')}
              />
              <Input
                className="entry-word-input"
                value={entry.word}
                onChange={(e) => onPatch(card.id, { word: e.target.value })}
                placeholder={t('scan.vision.wordPh')}
                variant="borderless"
              />
              <Input
                className="entry-phonetic-input"
                value={entry.phonetic ?? ''}
                onChange={(e) =>
                  onPatch(card.id, e.target.value ? { phonetic: e.target.value } : { phonetic: undefined })
                }
                placeholder="/ˈɒŋɡst/"
                variant="borderless"
              />
              <Tag color={CONF_COLOR[entry.confidence]}>
                {t(`words.detail.structured.conf.${entry.confidence}`)}
              </Tag>
              {card.exists && <Tag color="blue">{t('scan.vision.reason.exists')}</Tag>}
              {/* low-confidence 与置信徽标重复,不重复展示;其余理由(过短/疑似非词头)单独标 */}
              {!card.checked && card.reason && card.reason !== 'exists' && card.reason !== 'low-confidence' && (
                <Tag color="default">{t(`scan.vision.reason.${card.reason}`)}</Tag>
              )}
              {card.mergedPages.length > 1 && (
                <Tag color="default">{t('scan.vision.mergedPages', { n: card.mergedPages.length })}</Tag>
              )}
              <Button
                size="small"
                danger
                type="text"
                icon={<DeleteOutlined />}
                onClick={() => onRemove(card.id)}
                aria-label={t('scan.vision.removeCard')}
              />
            </div>
            <div className="entry-card-body">
              <div className="entry-card-senses">
                {entry.senses.map((s, i) => (
                  <div key={i} className="entry-sense-row">
                    <Input
                      className="entry-pos-input"
                      value={s.pos}
                      onChange={(e) => patchSense(card.id, i, { pos: e.target.value })}
                      placeholder="n."
                      variant="borderless"
                    />
                    <Input
                      className="entry-meaning-input"
                      value={s.meaningZh}
                      onChange={(e) => patchSense(card.id, i, { meaningZh: e.target.value })}
                      placeholder={t('scan.vision.meaningPh')}
                      variant="borderless"
                    />
                    {entry.senses.length > 1 && (
                      <Button
                        size="small"
                        type="text"
                        icon={<DeleteOutlined />}
                        onClick={() => removeSense(card.id, i)}
                        aria-label={t('scan.vision.removeSense')}
                      />
                    )}
                  </div>
                ))}
                {entry.senses.length < 5 && (
                  <Button size="small" type="link" icon={<PlusOutlined />} onClick={() => addSense(card.id)}>
                    {t('scan.vision.addSense')}
                  </Button>
                )}
              </div>
              {LIST_FIELDS.map(([key]) => {
                const value = listValues.get(card.id)?.get(key) ?? ''
                return (
                  <label key={key} className="entry-list-row">
                    <span className="entry-list-label">{t(`scan.vision.field.${key}`)}</span>
                    <Input
                      size="small"
                      value={value}
                      onChange={(e) => patchList(card.id, key, e.target.value)}
                      placeholder={t('scan.vision.listPh')}
                      variant="borderless"
                    />
                  </label>
                )
              })}
              {entry.examples && entry.examples.length > 0 && (
                <div className="entry-examples">
                  {entry.examples.map((ex, i) => (
                    <div key={i} className="entry-example">
                      <div className="entry-example-en">{ex.en}</div>
                      {ex.zh && <div className="entry-example-zh">{ex.zh}</div>}
                    </div>
                  ))}
                </div>
              )}
              {entry.evidence && <div className="entry-evidence">“{entry.evidence}”</div>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
