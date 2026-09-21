/**
 * M21:在线资料搜索。
 *
 * 三类源,开关与隐私:
 * - 站内(默认开):Dexie 本地检索(词条 + 文章),零外部请求
 * - 词典(默认关):Free Dictionary API(dictionaryapi.dev),无需 Key;
 *   开启后查询词外发,界面明示
 * - 网页(默认关):Wikipedia 搜索 API(CORS origin=*),开启后查询词外发,界面明示
 *
 * 结果只存标题与摘要片段(searchResults 表),不缓存全文。
 *
 * 分层:纯函数(URL 构造 / 响应解析 / snippet 清理 / 导入 write 构造,可单测)
 * + fetch 胶水(不单测)。
 */

import { LOCAL_USER_ID, newId } from '@/db'
import type { Note } from '@/db/types'
import type { ImportWrite } from '@/utils/import-job'

export const DICT_DEFAULT_BASE = 'https://api.dictionaryapi.dev'

/* ————— URL 构造(纯) ————— */

export function buildDictUrl(baseUrl: string, word: string): string {
  const base = baseUrl.replace(/\/$/, '')
  return `${base}/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`
}

export function buildWikiUrl(lang: string, query: string): string {
  return `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=5&srsearch=${encodeURIComponent(query)}`
}

export function buildWikiPageUrl(lang: string, title: string): string {
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`
}

/* ————— 响应解析(纯) ————— */

export interface DictEntry {
  word: string
  phonetic: string
  /** { partOfSpeech, definition } 的平铺列表,最多 4 条 */
  senses: { pos: string; definition: string }[]
}

export interface WebResult {
  title: string
  snippet: string
}

/** Wikipedia 搜索结果的 snippet 带 <span class="searchmatch"> 高亮,剥掉所有标签。 */
export function stripSnippetHtml(snippet: string): string {
  return snippet.replace(/<[^>]+>/g, '').trim()
}

/**
 * 解析 Free Dictionary API 响应(数组,可能 404 空体)。
 * 取第一条 entry:音标优先 phonetic,否则 phonetics 里第一个非空 text。
 */
export function parseDictResponse(json: unknown): DictEntry | null {
  if (!Array.isArray(json) || json.length === 0) return null
  const first = json[0] as Record<string, unknown>
  const word = typeof first.word === 'string' ? first.word : ''
  if (!word) return null
  let phonetic = typeof first.phonetic === 'string' ? first.phonetic : ''
  if (!phonetic && Array.isArray(first.phonetics)) {
    const hit = (first.phonetics as Record<string, unknown>[]).find(
      (p) => typeof p?.text === 'string' && p.text,
    )
    phonetic = hit ? String(hit.text) : ''
  }
  const senses: DictEntry['senses'] = []
  if (Array.isArray(first.meanings)) {
    for (const m of first.meanings as Record<string, unknown>[]) {
      if (senses.length >= 4) break
      const pos = typeof m.partOfSpeech === 'string' ? m.partOfSpeech : ''
      const defs = Array.isArray(m.definitions) ? (m.definitions as Record<string, unknown>[]) : []
      const def = defs[0]
      const definition = def && typeof def.definition === 'string' ? def.definition : ''
      if (definition) senses.push({ pos, definition })
    }
  }
  return { word, phonetic, senses }
}

/** 解析 Wikipedia 搜索响应(query.search[])。 */
export function parseWikiResponse(json: unknown): WebResult[] {
  const search = (json as { query?: { search?: unknown } })?.query?.search
  if (!Array.isArray(search)) return []
  return search
    .map((r) => {
      const rec = r as Record<string, unknown>
      const title = typeof rec.title === 'string' ? rec.title : ''
      const snippet = typeof rec.snippet === 'string' ? stripSnippetHtml(rec.snippet) : ''
      return { title, snippet }
    })
    .filter((r) => r.title)
}

/* ————— 导入 write 构造(纯) ————— */

/**
 * 词典结果 → 单词本写入(走 runImport kind='words' 撤销框架)。
 * 同名跳过逻辑由调用方用 existing 判断;此处只构造 Note 行。
 */
export function buildDictImportWrite(
  entry: DictEntry,
  now: string,
): { write: ImportWrite; noteId: string } {
  const noteId = newId()
  const meaning = entry.senses
    .map((s) => (s.pos ? `${s.pos}. ${s.definition}` : s.definition))
    .join('; ')
  const note: Note = {
    id: noteId,
    userId: LOCAL_USER_ID,
    word: entry.word,
    phonetic: entry.phonetic.replace(/^\/|\/$/g, '') || undefined,
    meaning: meaning || undefined,
    source: 'manual',
    tags: ['search'],
    starred: false,
    mastery: 0,
    reviewCount: 0,
    dictationWrong: 0,
    createdAt: now,
    updatedAt: now,
  }
  return { write: { table: 'notes', id: noteId, after: note }, noteId }
}

/**
 * 网页结果 → 生词上下文写入(仅当查询词是英文单词时调用)。
 * word = 查询词,context = 摘要片段,来源标记 search。
 */
export function buildWebImportWrite(
  query: string,
  snippet: string,
  now: string,
): { write: ImportWrite; noteId: string } {
  const noteId = newId()
  const note: Note = {
    id: noteId,
    userId: LOCAL_USER_ID,
    word: query,
    context: snippet.slice(0, 300) || undefined,
    source: 'manual',
    tags: ['search'],
    starred: false,
    mastery: 0,
    reviewCount: 0,
    dictationWrong: 0,
    createdAt: now,
    updatedAt: now,
  }
  return { write: { table: 'notes', id: noteId, after: note }, noteId }
}

/* ————— fetch 胶水(依赖网络,不单测) ————— */

export async function fetchDictEntry(baseUrl: string, word: string, signal?: AbortSignal): Promise<DictEntry | null> {
  const res = await fetch(buildDictUrl(baseUrl, word), { signal })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`dict HTTP ${res.status}`)
  return parseDictResponse(await res.json())
}

export async function fetchWikiResults(lang: string, query: string, signal?: AbortSignal): Promise<WebResult[]> {
  const res = await fetch(buildWikiUrl(lang, query), { signal })
  if (!res.ok) throw new Error(`wiki HTTP ${res.status}`)
  return parseWikiResponse(await res.json())
}
