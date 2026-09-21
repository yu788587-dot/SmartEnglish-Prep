import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Alert, Button, Input, Select, Switch, Tag, Typography, message } from 'antd'
import { LinkOutlined, SearchOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db, LOCAL_USER_ID, newId } from '@/db'
import type { SearchRecord } from '@/db/types'
import {
  fetchDictEntry,
  fetchWikiResults,
  buildDictImportWrite,
  buildWebImportWrite,
  buildWikiPageUrl,
  type DictEntry,
  type WebResult,
} from '@/utils/web-search'
import { loadSearchPrefs, saveSearchPrefs, type SearchPrefs } from '@/utils/search-prefs'
import { runImport } from '@/utils/import-job'
import { wordKey } from '@/utils/words'
import './search.css'

interface LocalHit {
  kind: 'note' | 'passage'
  title: string
  snippet: string
  refId?: string
}

export default function SearchPage() {
  const { t } = useTranslation()
  const [prefs, setPrefs] = useState<SearchPrefs | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [dictEntry, setDictEntry] = useState<DictEntry | null>(null)
  const [webResults, setWebResults] = useState<WebResult[]>([])
  const [lastQuery, setLastQuery] = useState('')
  const [imported, setImported] = useState<Set<string>>(new Set())

  useEffect(() => {
    void loadSearchPrefs().then(setPrefs)
  }, [])

  const localNotes = useLiveQuery(() => db.notes.filter((n) => !n.deletedAt).toArray(), [])
  const localPassages = useLiveQuery(() => db.passages.toArray(), [])
  const history = useLiveQuery(
    async () =>
      (await db.searchResults.where('userId').equals(LOCAL_USER_ID).toArray())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 20),
    [],
  )

  const updatePrefs = (patch: Partial<SearchPrefs>) => {
    setPrefs((prev) => {
      if (!prev) return prev
      const next = { ...prev, ...patch }
      void saveSearchPrefs(next)
      return next
    })
  }

  /** 站内检索:词条(word/meaning/context)与文章(title/content)。 */
  const localHits: LocalHit[] = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || !localNotes || !localPassages) return []
    const hits: LocalHit[] = []
    for (const n of localNotes) {
      const hay = `${n.word} ${n.meaning ?? ''} ${n.context ?? ''}`.toLowerCase()
      if (hay.includes(q)) {
        hits.push({
          kind: 'note',
          title: n.word,
          snippet: n.meaning ?? n.context ?? '',
          refId: n.id,
        })
      }
      if (hits.length >= 10) break
    }
    for (const p of localPassages) {
      if (hits.length >= 16) break
      const hay = `${p.title} ${p.contentMd}`.toLowerCase()
      if (hay.includes(q)) {
        const idx = p.contentMd.toLowerCase().indexOf(q)
        const start = Math.max(0, idx - 40)
        hits.push({
          kind: 'passage',
          title: p.title,
          snippet: idx >= 0 ? `…${p.contentMd.slice(start, start + 120)}…` : p.title,
          refId: p.id,
        })
      }
    }
    return hits
  }, [query, localNotes, localPassages])

  async function doSearch() {
    const q = query.trim()
    if (!q || !prefs) return
    setBusy(true)
    setDictEntry(null)
    setWebResults([])
    setImported(new Set())
    const now = new Date().toISOString()
    try {
      // 词典源:开关关闭时完全不发请求
      if (prefs.dictEnabled && /^[A-Za-z][A-Za-z'\- ]*$/.test(q)) {
        try {
          const entry = await fetchDictEntry(prefs.dictBaseUrl, q)
          if (entry) {
            setDictEntry(entry)
            await db.searchResults.put({
              id: newId(),
              userId: LOCAL_USER_ID,
              source: 'dict',
              query: q,
              title: entry.word,
              snippet: entry.senses[0]?.definition ?? '',
              createdAt: now,
            })
          }
        } catch {
          message.warning(t('search.dictFailed'))
        }
      }
      // 网页源:开关关闭时完全不发请求
      if (prefs.webEnabled) {
        try {
          const results = await fetchWikiResults(prefs.wikiLang, q)
          setWebResults(results)
          for (const r of results.slice(0, 3)) {
            await db.searchResults.put({
              id: newId(),
              userId: LOCAL_USER_ID,
              source: 'web',
              query: q,
              title: r.title,
              snippet: r.snippet,
              link: buildWikiPageUrl(prefs.wikiLang, r.title),
              createdAt: now,
            })
          }
        } catch {
          message.warning(t('search.webFailed'))
        }
      }
      setLastQuery(q)
    } finally {
      setBusy(false)
    }
  }

  /** 词典结果一键导入:走撤销框架(runImport kind='words')。 */
  async function importDictEntry(entry: DictEntry) {
    const now = new Date().toISOString()
    const { write } = buildDictImportWrite(entry, now)
    const existing = await db.notes
      .filter((n) => n.userId === LOCAL_USER_ID && wordKey(n.word) === wordKey(entry.word))
      .first()
    if (existing) {
      message.info(t('search.alreadySaved'))
      return
    }
    await runImport({ kind: 'words', label: `词典导入 · ${entry.word}`, writes: [write] })
    setImported((prev) => new Set(prev).add(entry.word))
    message.success(t('search.importDoneWithUndo'))
  }

  /** 网页结果存为生词上下文(仅查询词是英文单词时可用),同样走撤销框架。 */
  async function importWebResult(title: string, snippet: string) {
    const q = lastQuery.trim()
    if (!/^[A-Za-z][A-Za-z'\-]*$/.test(q)) return
    const now = new Date().toISOString()
    const { write } = buildWebImportWrite(q, snippet, now)
    await runImport({ kind: 'words', label: `网页导入 · ${q}`, writes: [write] })
    setImported((prev) => new Set(prev).add(title))
    message.success(t('search.importDoneWithUndo'))
  }

  if (!prefs) return null

  const anyExternal = prefs.dictEnabled || prefs.webEnabled

  return (
    <div className="search-page">
      <Typography.Title level={2} style={{ fontFamily: 'var(--font-serif)' }}>
        {t('search.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ maxWidth: '56ch' }}>
        {t('search.subtitle')}
      </Typography.Paragraph>

      {/* 源开关 */}
      <div className="search-sources">
        <span className="search-source-item">
          <Tag color="green">{t('search.sourceLocal')}</Tag>
          <span className="search-source-desc">{t('search.sourceLocalDesc')}</span>
        </span>
        <span className="search-source-item">
          <Tag>{t('search.sourceDict')}</Tag>
          <Switch
            size="small"
            checked={prefs.dictEnabled}
            onChange={(v) => updatePrefs({ dictEnabled: v })}
          />
        </span>
        <span className="search-source-item">
          <Tag>{t('search.sourceWeb')}</Tag>
          <Switch
            size="small"
            checked={prefs.webEnabled}
            onChange={(v) => updatePrefs({ webEnabled: v })}
          />
          <Select
            size="small"
            value={prefs.wikiLang}
            onChange={(v) => updatePrefs({ wikiLang: v })}
            style={{ width: 64 }}
            options={[
              { value: 'zh', label: '中文' },
              { value: 'en', label: 'EN' },
            ]}
          />
        </span>
      </div>

      {anyExternal && (
        <Alert
          type="warning"
          showIcon
          className="search-privacy"
          message={t('search.privacyWarning', {
            hosts: [prefs.dictEnabled ? 'api.dictionaryapi.dev' : null, prefs.webEnabled ? `${prefs.wikiLang}.wikipedia.org` : null]
              .filter(Boolean)
              .join(' · '),
          })}
        />
      )}

      {/* 查询框 */}
      <div className="search-bar">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onPressEnter={() => void doSearch()}
          placeholder={t('search.placeholder')}
          allowClear
          size="large"
        />
        <Button type="primary" icon={<SearchOutlined />} loading={busy} onClick={() => void doSearch()}>
          {t('search.action')}
        </Button>
      </div>

      {/* 站内结果(默认常开) */}
      {localHits.length > 0 && (
        <section className="search-section">
          <div className="section-label">{t('search.localSection')}</div>
          {localHits.map((h, i) => (
            <div key={i} className="search-row">
              <span className="search-row-title">{h.title}</span>
              <span className="search-leader" aria-hidden />
              <span className="search-row-meta">
                <Tag>{h.kind === 'note' ? t('search.kindNote') : t('search.kindPassage')}</Tag>
              </span>
            </div>
          ))}
        </section>
      )}

      {/* 词典结果 */}
      {dictEntry && (
        <section className="search-section">
          <div className="section-label">{t('search.dictSection')}</div>
          <div className="search-dict-card">
            <div className="search-dict-head">
              <span className="search-dict-word">
                {dictEntry.word}
                {dictEntry.phonetic && <span className="search-dict-phonetic"> /{dictEntry.phonetic.replace(/^\/|\/$/g, '')}/</span>}
              </span>
              <Button
                size="small"
                type="primary"
                ghost
                disabled={imported.has(dictEntry.word)}
                onClick={() => void importDictEntry(dictEntry)}
              >
                {imported.has(dictEntry.word) ? t('search.imported') : t('search.saveWord')}
              </Button>
            </div>
            <ul className="search-dict-senses">
              {dictEntry.senses.map((s, i) => (
                <li key={i}>
                  {s.pos && <em>{s.pos}.</em>} {s.definition}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* 网页结果 */}
      {webResults.length > 0 && (
        <section className="search-section">
          <div className="section-label">{t('search.webSection')}</div>
          {webResults.map((r, i) => (
            <div key={i} className="search-row">
              <div className="search-web-main">
                <a
                  className="search-web-title"
                  href={buildWikiPageUrl(prefs.wikiLang, r.title)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <LinkOutlined /> {r.title}
                </a>
                <span className="search-web-snippet">{r.snippet}</span>
              </div>
              {/^[A-Za-z][A-Za-z'\-]*$/.test(lastQuery) && (
                <Button
                  size="small"
                  disabled={imported.has(r.title)}
                  onClick={() => void importWebResult(r.title, r.snippet)}
                >
                  {t('search.saveAsContext')}
                </Button>
              )}
            </div>
          ))}
        </section>
      )}

      {/* 历史(仅标题与摘要片段) */}
      {history && history.length > 0 && (
        <section style={{ marginTop: 32 }}>
          <div className="section-label">{t('search.history')}</div>
          {history.map((h: SearchRecord) => (
            <div key={h.id} className="search-row">
              <span className="search-row-title">{h.title}</span>
              <span className="search-leader" aria-hidden />
              <span className="search-row-meta">
                <Tag>{t(`search.sourceTag.${h.source}`)}</Tag>
                <span className="search-history-query">{h.query}</span>
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
