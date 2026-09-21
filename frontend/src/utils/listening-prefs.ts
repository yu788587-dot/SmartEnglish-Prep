/**
 * M17 听力沉浸字幕偏好:存 Dexie settings 表(key = "listening.prefs")。
 *
 * 界面级设置(语言/主题/AI 模式)走 Zustand persist;功能级偏好走 Dexie,
 * 这样可以随备份导出,且与学习数据同生命周期。
 */

import { db } from '@/db'

export interface ListeningPrefs {
  /** 字幕字号 20–44px */
  fontSize: number
  /** 衬线 / 无衬线 */
  fontFamily: 'serif' | 'sans'
  /** 行距 1.4–2.4 */
  lineHeight: number
  /** 是否默认进入沉浸模式 */
  immersive: boolean
}

export const LISTENING_PREFS_KEY = 'listening.prefs'

export const DEFAULT_LISTENING_PREFS: ListeningPrefs = {
  fontSize: 28,
  fontFamily: 'serif',
  lineHeight: 1.8,
  immersive: false,
}

/** 字号范围常量,供 UI 滑块 clamp 用。 */
export const FONT_SIZE_MIN = 20
export const FONT_SIZE_MAX = 44
export const LINE_HEIGHT_MIN = 1.4
export const LINE_HEIGHT_MAX = 2.4

export function clampFontSize(v: number): number {
  return Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, Math.round(v)))
}

export function clampLineHeight(v: number): number {
  return Math.max(LINE_HEIGHT_MIN, Math.min(LINE_HEIGHT_MAX, Math.round(v * 10) / 10))
}

/** 从 Dexie 读取;合并默认值以容忍旧版字段缺失。 */
export async function loadListeningPrefs(): Promise<ListeningPrefs> {
  const row = await db.settings.get(LISTENING_PREFS_KEY)
  if (!row) return { ...DEFAULT_LISTENING_PREFS }
  try {
    const parsed = JSON.parse(row.value) as Partial<ListeningPrefs>
    return {
      fontSize: clampFontSize(parsed.fontSize ?? DEFAULT_LISTENING_PREFS.fontSize),
      fontFamily: parsed.fontFamily === 'sans' ? 'sans' : 'serif',
      lineHeight: clampLineHeight(parsed.lineHeight ?? DEFAULT_LISTENING_PREFS.lineHeight),
      immersive: parsed.immersive ?? DEFAULT_LISTENING_PREFS.immersive,
    }
  } catch {
    return { ...DEFAULT_LISTENING_PREFS }
  }
}

/** 增量写入;只存 JSON 字符串,与 settings 表契约一致。 */
export async function saveListeningPrefs(prefs: ListeningPrefs): Promise<void> {
  const value = JSON.stringify({
    fontSize: clampFontSize(prefs.fontSize),
    fontFamily: prefs.fontFamily,
    lineHeight: clampLineHeight(prefs.lineHeight),
    immersive: prefs.immersive,
  })
  await db.settings.put({ key: LISTENING_PREFS_KEY, value })
}
