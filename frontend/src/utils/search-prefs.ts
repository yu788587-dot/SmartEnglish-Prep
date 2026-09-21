/**
 * M21:搜索源开关与外部端点配置,存 Dexie settings 表 key='search.prefs'。
 *
 * 隐私默认:两个外部源(词典/网页)默认关闭;关闭状态下页面不产生任何外部请求。
 */

import { db } from '@/db'
import { DICT_DEFAULT_BASE } from '@/utils/web-search'

export interface SearchPrefs {
  dictEnabled: boolean
  webEnabled: boolean
  /** 词典 API 基址(OpenAI Free Dictionary 兼容端点,可自建代理) */
  dictBaseUrl: string
  /** Wikipedia 语言版本:zh / en */
  wikiLang: 'zh' | 'en'
}

export const SEARCH_PREFS_KEY = 'search.prefs'

export const DEFAULT_SEARCH_PREFS: SearchPrefs = {
  dictEnabled: false,
  webEnabled: false,
  dictBaseUrl: DICT_DEFAULT_BASE,
  wikiLang: 'zh',
}

export function normalizeBaseUrl(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : ''
  return /^https?:\/\//.test(s) ? s.replace(/\/$/, '') : DEFAULT_SEARCH_PREFS.dictBaseUrl
}

export function normalizeWikiLang(v: unknown): 'zh' | 'en' {
  return v === 'en' ? 'en' : 'zh'
}

export async function loadSearchPrefs(): Promise<SearchPrefs> {
  const row = await db.settings.get(SEARCH_PREFS_KEY)
  if (!row) return { ...DEFAULT_SEARCH_PREFS }
  try {
    const parsed = JSON.parse(row.value) as Partial<SearchPrefs>
    return {
      dictEnabled: parsed.dictEnabled ?? DEFAULT_SEARCH_PREFS.dictEnabled,
      webEnabled: parsed.webEnabled ?? DEFAULT_SEARCH_PREFS.webEnabled,
      dictBaseUrl: normalizeBaseUrl(parsed.dictBaseUrl),
      wikiLang: normalizeWikiLang(parsed.wikiLang),
    }
  } catch {
    return { ...DEFAULT_SEARCH_PREFS }
  }
}

export async function saveSearchPrefs(prefs: SearchPrefs): Promise<void> {
  const value = JSON.stringify({
    dictEnabled: prefs.dictEnabled,
    webEnabled: prefs.webEnabled,
    dictBaseUrl: normalizeBaseUrl(prefs.dictBaseUrl),
    wikiLang: normalizeWikiLang(prefs.wikiLang),
  })
  await db.settings.put({ key: SEARCH_PREFS_KEY, value })
}
