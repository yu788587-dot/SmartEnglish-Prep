import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Button, Spin, Tabs, Tag, Typography, message } from 'antd'
import {
  ArrowLeftOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  SoundOutlined,
  StarFilled,
  StarOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db } from '@/db'
import type { Note, WordLink, WordRelation } from '@/db/types'
import { saveWord, updateWord, wordKey } from '@/utils/words'
import { gradeWord, isMastered } from '@/utils/srs'
import { ensureLinksFor } from '@/utils/word-links'
import { resolveWordDetailFrom, wordDetailNavOptions } from '@/utils/sky-nav'
import { cancelSpeech, listEnglishVoices, loadVoices, pickVoice, speakFailureKey, speakWord } from '@/utils/speech'
import { useSettings } from '@/stores/settings'
import WordFormModal from './WordFormModal'
import '../data/data.css'
import './words.css'

/**
 * 单词详情页(M14 · 功能五)。
 *
 * 纸感化 Tabs:释义 | 例句 | 衍生词 | 词组。衍生词点击进入其自身详情页,
 * 顶部常驻「← 返回母词」(当本词 note.derivedOf 非空时)。
 *
 * 关系连线来自 M13 的 wordLinks 表;断网下进入页面会先用后缀规则在已有词条间
 * 保守播种,联网点「用 AI 补全」可补语义关系。连线两端能落到已有词条的,
 * 渲染为可点击的胶囊并跳转;未入库的渲染为纯文本 + 「存入单词本」入口。
 */
function MasteryDots({ mastery }: { mastery: number }) {
  return (
    <span className="mastery-inline mastery" aria-label={`${mastery}/5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`mastery-dot${i <= mastery ? ' is-on' : ''}`} />
      ))}
    </span>
  )
}

/** 一条关系边相对当前词的「另一端」词条(原始大小写,展示用)。 */
function otherWord(link: WordLink, currentKey: string): string {
  return wordKey(link.fromWord) === currentKey ? link.toWord : link.fromWord
}

const DERIVATIVE_RELATIONS: WordRelation[] = ['derivative', 'cognate', 'synonym', 'antonym']

function sourceLabel(source: WordLink['source']): string {
  if (source === 'manual') return 'sourceManual'
  if (source === 'ai') return 'sourceAi'
  return 'sourceRule'
}

export default function WordDetailPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const location = useLocation()
  const lang = useSettings((s) => s.lang)

  // M32:「返回」按来源分层 —— 从星空点进来就回星空(优先回退历史,保住行星图那一步),
  // 否则维持原来的回单词本;从详情跳到详情(关系词/衍生词)一路透传来源。
  // M36:刷新后路由 state 丢失时,用星空视角快照(selectedId)兜底判来源;
  // 历史不可回退(冷启动直达详情)时显式回 /sky,绝不空转。
  const from = resolveWordDetailFrom(location.state, id)
  const backLabel = from === 'sky' ? t('words.detail.backToSky') : t('words.detail.back')

  function goBack(): void {
    if (from === 'sky') {
      const idx = (window.history.state as { idx?: number } | null)?.idx
      if (typeof idx === 'number' && idx > 0) navigate(-1)
      else navigate('/sky')
    } else navigate('/words')
  }

  const note = useLiveQuery(() => (id ? db.notes.get(id) : undefined), [id])
  const allLinks = useLiveQuery(() => db.wordLinks.toArray(), [])
  const allNotes = useLiveQuery(() => db.notes.toArray(), [])

  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [formOpen, setFormOpen] = useState(false)
  const [fetching, setFetching] = useState(false)

  useEffect(() => {
    void loadVoices().then((v) => setVoices(listEnglishVoices(v)))
  }, [])
  useEffect(() => cancelSpeech, [])

  const currentKey = note ? wordKey(note.word) : ''

  const noteByWordKey = useMemo(() => {
    const m = new Map<string, Note>()
    for (const n of allNotes ?? []) {
      if (n.deletedAt) continue
      m.set(wordKey(n.word), n)
    }
    return m
  }, [allNotes])

  const links = useMemo(() => {
    if (!currentKey || !allLinks) return []
    return allLinks.filter(
      (l) => wordKey(l.fromWord) === currentKey || wordKey(l.toWord) === currentKey,
    )
  }, [allLinks, currentKey])

  const derivativeLinks = useMemo(
    () => links.filter((l) => DERIVATIVE_RELATIONS.includes(l.relation)),
    [links],
  )
  const collocationLinks = useMemo(
    () => links.filter((l) => l.relation === 'collocation'),
    [links],
  )

  const motherNote = useMemo(() => {
    if (!note?.derivedOf) return undefined
    return (allNotes ?? []).find((n) => n.id === note.derivedOf && !n.deletedAt)
  }, [note, allNotes])

  // 进入页面:用规则兜底轨播种连线(不调 AI,离线可用)。readLinksFor 已修复
  // 大小写漏查后,重复进入不会造成行膨胀(mergeLinks 会去重)。
  useEffect(() => {
    if (!note || note.deletedAt || !currentKey) return
    let cancelled = false
    void ensureLinksFor(note.word, { useAi: false, uiLang: lang }).catch(() => {
      /* 兜底轨不应抛错;忽略任何意外,详情页不能被关系层拖垮 */
      void cancelled
    })
    return () => {
      cancelled = true
    }
  }, [note, currentKey, lang])

  async function fetchAi() {
    if (!note) return
    setFetching(true)
    try {
      const res = await ensureLinksFor(note.word, { useAi: true, uiLang: lang })
      // origin='ai'|'cache' 表示已拿到(或此前已拿过)语义关系;'rule' 表示 AI
      // 未配置 / 网络不可达 / 校验失败,已回落兜底。
      if (res.origin === 'ai' || res.origin === 'cache') {
        message.success(t('words.detail.derivatives.fetched'))
      } else {
        message.warning(t('words.detail.derivatives.needConfig'))
      }
    } finally {
      setFetching(false)
    }
  }

  async function grade(correct: boolean) {
    if (!note) return
    const result = gradeWord({ mastery: note.mastery, reviewCount: note.reviewCount, correct })
    await updateWord(note.id, {
      mastery: result.mastery,
      nextReviewAt: result.nextReviewAt,
      lastReviewedAt: result.lastReviewedAt,
      reviewCount: result.reviewCount,
    })
    message.success(correct ? t('words.knownToast') : t('words.forgotToast'))
  }

  async function saveLinkedWord(word: string) {
    const { note: saved } = await saveWord({ word, source: 'manual' })
    message.success(t('words.detail.derivatives.saved'))
    navigate(`/words/${saved.id}`, wordDetailNavOptions(from))
  }

  // ——— 加载态 / 未找到 / 已删除 ———
  if (allNotes === undefined) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        <Spin />
      </div>
    )
  }
  if (!note || note.deletedAt) {
    return (
      <div className="word-detail">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={goBack}>
          {backLabel}
        </Button>
        <Typography.Paragraph type="secondary" style={{ marginTop: 24 }}>
          {note?.deletedAt ? t('words.detail.removed') : t('words.detail.notFound')}
        </Typography.Paragraph>
      </div>
    )
  }

  const mastered = isMastered(note.mastery)

  // 渲染一条关系边:可点击(另一端已入库)或纯文本(+存入单词本)
  function renderLink(link: WordLink) {
    const other = otherWord(link, currentKey)
    const target = noteByWordKey.get(wordKey(other))
    const sourceKey = sourceLabel(link.source)
    return (
      <div className="link-row" key={link.id}>
        {target ? (
          <button
            type="button"
            className="link-chip"
            onClick={() => navigate(`/words/${target.id}`, wordDetailNavOptions(from))}
            title={t('words.detail.backToMother')}
          >
            <span>{target.word}</span>
            <span className="link-relation">{t(`words.relation.${link.relation}`)}</span>
            {link.source !== 'ai' && (
              <span className="link-source">{t(`words.detail.derivatives.${sourceKey}`)}</span>
            )}
          </button>
        ) : (
          <>
            <span className="link-chip is-plain">
              <span>{other}</span>
              <span className="link-relation">{t(`words.relation.${link.relation}`)}</span>
              <span className="link-source">{t(`words.detail.derivatives.${sourceKey}`)}</span>
            </span>
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={() => void saveLinkedWord(other)}
            >
              {t('words.detail.derivatives.saveWord')}
            </Button>
          </>
        )}
        {link.confidence != null && link.source === 'rule' && link.relation === 'derivative' && (
          <span className="link-stem" />
        )}
      </div>
    )
  }

  function renderLinkList(items: WordLink[]) {
    return (
      <div className="link-list">
        {items.length === 0 ? null : items.map(renderLink)}
      </div>
    )
  }

  // M39:结构化词条字段(scan-vision / AI 补全写入);任一非空才出现「词条」Tab
  const hasStructured =
    (note.senses?.length ?? 0) > 0 ||
    (note.collocations?.length ?? 0) > 0 ||
    (note.phrases?.length ?? 0) > 0 ||
    (note.roots?.length ?? 0) > 0 ||
    (note.examples?.length ?? 0) > 0

  const tabItems = [
    {
      key: 'meaning',
      label: t('words.detail.tabs.meaning'),
      children: (
        <>
          {(note.senses?.length ?? 0) > 0 ? (
            // M39:多义项(结构化);旧 pos/meaning 字段作为列表/听写等旧消费方的兼容投影
            <div className="word-detail-senses">
              {note.senses!.map((s, i) => (
                <div key={i} className="word-detail-subline is-sense">
                  <span className="word-detail-pos">{s.pos}</span>
                  <span className="word-detail-field">{s.meaningZh}</span>
                  {s.meaningEn && <span className="word-detail-sense-en">{s.meaningEn}</span>}
                </div>
              ))}
            </div>
          ) : (
            <div className="word-detail-subline">
              {note.meaning ? (
                <span className="word-detail-field">{note.meaning}</span>
              ) : (
                <span className="word-detail-empty">{t('words.detail.meaning.noMeaning')}</span>
              )}
            </div>
          )}
          <div className="word-detail-subline">
            <span>
              {t('words.detail.meaning.mastery')} <MasteryDots mastery={note.mastery ?? 0} />
            </span>
            <span>
              {t('words.detail.meaning.reviewCount')}: {note.reviewCount ?? 0}
            </span>
            {note.nextReviewAt && (
              <span>
                {t('words.detail.meaning.nextReview')}:{' '}
                {new Date(note.nextReviewAt).toLocaleDateString(lang)}
              </span>
            )}
          </div>
          <div className="word-detail-toolbar">
            <Button size="small" onClick={() => void grade(true)} disabled={mastered}>
              {t('words.detail.meaning.known')}
            </Button>
            <Button size="small" onClick={() => void grade(false)}>
              {t('words.detail.meaning.forgot')}
            </Button>
            <Button
              size="small"
              icon={<EditOutlined />}
              onClick={() => setFormOpen(true)}
            >
              {t('words.detail.meaning.edit')}
            </Button>
          </div>
        </>
      ),
    },
    {
      key: 'example',
      label: t('words.detail.tabs.example'),
      children: (
        <>
          {note.example || note.exampleZh || note.context ? (
            <>
              {note.example && (
                <>
                  <div className="word-detail-section-label">
                    {t('words.detail.example.example')}
                  </div>
                  <div className="word-detail-field">{note.example}</div>
                </>
              )}
              {note.exampleZh && (
                <>
                  <div className="word-detail-section-label">
                    {t('words.detail.example.translation')}
                  </div>
                  <div className="word-detail-field">{note.exampleZh}</div>
                </>
              )}
              {note.context && (
                <>
                  <div className="word-detail-section-label">
                    {t('words.detail.example.context')}
                  </div>
                  <div className="word-detail-field">{note.context}</div>
                </>
              )}
            </>
          ) : (
            <div className="word-detail-empty">{t('words.detail.example.noExample')}</div>
          )}
          {note.aiExplanation != null && (
            <>
              <div className="word-detail-section-label">
                {t('words.detail.example.aiRaw')}
              </div>
              <div className="word-detail-raw">
                <pre>{JSON.stringify(note.aiExplanation, null, 2)}</pre>
              </div>
            </>
          )}
        </>
      ),
    },
    ...(hasStructured
      ? [
          {
            key: 'structured',
            label: t('words.detail.tabs.structured'),
            children: (
              <>
                {(note.senses?.length ?? 0) > 0 && (
                  <>
                    <div className="word-detail-section-label">
                      {t('words.detail.structured.senses')}
                    </div>
                    {note.senses!.map((s, i) => (
                      <div key={i} className="word-detail-subline is-sense">
                        <span className="word-detail-pos">{s.pos}</span>
                        <span className="word-detail-field">{s.meaningZh}</span>
                        {s.meaningEn && <span className="word-detail-sense-en">{s.meaningEn}</span>}
                      </div>
                    ))}
                  </>
                )}
                {(note.collocations?.length ?? 0) > 0 && (
                  <>
                    <div className="word-detail-section-label">
                      {t('words.detail.structured.collocations')}
                    </div>
                    <div className="word-detail-chips">
                      {note.collocations!.map((c, i) => (
                        <span key={i} className="word-detail-chip">
                          {c}
                        </span>
                      ))}
                    </div>
                  </>
                )}
                {(note.phrases?.length ?? 0) > 0 && (
                  <>
                    <div className="word-detail-section-label">
                      {t('words.detail.structured.phrases')}
                    </div>
                    <div className="word-detail-chips">
                      {note.phrases!.map((p, i) => (
                        <span key={i} className="word-detail-chip">
                          {p}
                        </span>
                      ))}
                    </div>
                  </>
                )}
                {(note.roots?.length ?? 0) > 0 && (
                  <>
                    <div className="word-detail-section-label">
                      {t('words.detail.structured.roots')}
                    </div>
                    {note.roots!.map((r, i) => (
                      <div key={i} className="word-detail-field">
                        {r}
                      </div>
                    ))}
                  </>
                )}
                {(note.examples?.length ?? 0) > 0 && (
                  <>
                    <div className="word-detail-section-label">
                      {t('words.detail.structured.examples')}
                    </div>
                    {note.examples!.map((ex, i) => (
                      <div key={i} className="word-detail-structured-example">
                        <div className="word-detail-field">{ex.en}</div>
                        {ex.zh && <div className="word-detail-sense-en">{ex.zh}</div>}
                      </div>
                    ))}
                  </>
                )}
                {note.entryMeta && (
                  <div className="word-detail-entry-meta">
                    {t('words.detail.structured.source')}:{' '}
                    {t(
                      note.entryMeta.source === 'scan-vision'
                        ? 'words.detail.structured.srcScanVision'
                        : note.entryMeta.source === 'ai'
                          ? 'words.detail.structured.srcAi'
                          : 'words.detail.structured.srcManual',
                    )}
                    {note.entryMeta.model ? ` · ${note.entryMeta.model}` : ''}
                    {note.entryMeta.confidence
                      ? ` · ${t(`words.detail.structured.conf.${note.entryMeta.confidence}`)}`
                      : ''}
                  </div>
                )}
              </>
            ),
          },
        ]
      : []),
    {
      key: 'derivatives',
      label: t('words.detail.tabs.derivatives'),
      children: (
        <>
          <div className="word-detail-toolbar">
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={fetching}
              onClick={() => void fetchAi()}
            >
              {fetching ? t('words.detail.derivatives.fetching') : t('words.detail.derivatives.fetchAi')}
            </Button>
          </div>
          {derivativeLinks.length === 0 ? (
            <div className="word-detail-empty">
              {t('words.detail.derivatives.empty')}
            </div>
          ) : (
            renderLinkList(derivativeLinks)
          )}
        </>
      ),
    },
    {
      key: 'collocations',
      label: t('words.detail.tabs.collocations'),
      children: collocationLinks.length === 0 ? (
        <div className="word-detail-empty">{t('words.detail.collocations.empty')}</div>
      ) : (
        renderLinkList(collocationLinks)
      ),
    },
  ]

  return (
    <div className="word-detail">
      <div className="word-detail-topbar">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={goBack}>
          {backLabel}
        </Button>
        {motherNote && (
          <Button
            type="link"
            icon={<ArrowLeftOutlined />}
            onClick={() => navigate(`/words/${motherNote.id}`, wordDetailNavOptions(from))}
          >
            {t('words.detail.backToMother')} · {motherNote.word}
          </Button>
        )}
      </div>

      <div className="word-detail-head">
        <span className="word-detail-term">{note.word}</span>
        {note.phonetic && <span className="word-detail-phonetic">/{note.phonetic}/</span>}
        {note.pos && <span className="word-detail-pos">{note.pos}</span>}
        <span className="word-detail-actions">
          <Button
            size="small"
            icon={<SoundOutlined />}
            onClick={() =>
              void speakWord(note.word, {
                lang: 'en-GB',
                rate: 0.85,
                voice: pickVoice(voices, 'en-GB'),
              }).then((r) => {
                // M24:失败不再静默,按原因提示(与听写页同一套文案)
                if (!r.ok) message.warning(t(`speech.fail.${speakFailureKey(r.reason)}`))
              })
            }
            aria-label={t('words.pronounce')}
          />
          <Button
            size="small"
            icon={note.starred ? <StarFilled /> : <StarOutlined />}
            onClick={() => void updateWord(note.id, { starred: !note.starred })}
            aria-label={t('words.star')}
          />
        </span>
      </div>

      <div className="word-detail-subline">
        {note.source && (
          <span>
            {t('words.detail.meaning.source')}: {t(`words.source.${note.source}`)}
          </span>
        )}
        {(note.tags ?? []).length > 0 && (
          <span>
            {t('words.detail.meaning.tags')}:{' '}
            {(note.tags ?? []).map((tg) => (
              <Tag key={tg} bordered={false}>
                {tg}
              </Tag>
            ))}
          </span>
        )}
      </div>

      <Tabs className="word-detail-tabs" items={tabItems} defaultActiveKey="meaning" />

      <WordFormModal
        open={formOpen}
        initial={note}
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          setFormOpen(false)
          message.success(t('words.savedToast'))
        }}
      />
    </div>
  )
}
