/**
 * M20:助教偏好(上下文 token 上限),存 Dexie settings 表 key='tutor.prefs'。
 */

import { db } from '@/db'

export interface TutorPrefs {
  /** 助教单次请求的上下文预算(token 估算),范围 2000–32000 */
  maxContextTokens: number
}

export const TUTOR_PREFS_KEY = 'tutor.prefs'

export const DEFAULT_TUTOR_PREFS: TutorPrefs = {
  maxContextTokens: 6000,
}

export const CONTEXT_MIN = 2000
export const CONTEXT_MAX = 32000

export function clampContextTokens(v: number): number {
  return Math.max(CONTEXT_MIN, Math.min(CONTEXT_MAX, Math.round(v / 500) * 500))
}

export async function loadTutorPrefs(): Promise<TutorPrefs> {
  const row = await db.settings.get(TUTOR_PREFS_KEY)
  if (!row) return { ...DEFAULT_TUTOR_PREFS }
  try {
    const parsed = JSON.parse(row.value) as Partial<TutorPrefs>
    return { maxContextTokens: clampContextTokens(parsed.maxContextTokens ?? DEFAULT_TUTOR_PREFS.maxContextTokens) }
  } catch {
    return { ...DEFAULT_TUTOR_PREFS }
  }
}

export async function saveTutorPrefs(prefs: TutorPrefs): Promise<void> {
  await db.settings.put({
    key: TUTOR_PREFS_KEY,
    value: JSON.stringify({ maxContextTokens: clampContextTokens(prefs.maxContextTokens) }),
  })
}
