/**
 * M29:判分(云端多模态识别)偏好 —— 存 Dexie settings 表(key = "grading.prefs")。
 *
 * 口径:云端识别默认关;开启后「答题图(试卷页裁剪 + 笔迹的合成图)」才会上传,
 * 每次批量识别前仍需在界面上确认外发;识别失败或未配 Key 时走人工确认,不阻塞判分。
 */

import { db } from '@/db'

export interface GradingPrefs {
  /** 云端多模态识别总开关(默认关;开启时答题图会上传至「设置→AI」的服务) */
  cloudEnabled: boolean
  /** 多模态模型名;留空回退到「设置→AI」的模型 */
  visionModel: string
  /** 自定义等价词组:每项形如 "T=TRUE" 或 "colour=color" */
  equivalents: string[]
}

export const GRADING_PREFS_KEY = 'grading.prefs'

export const DEFAULT_GRADING_PREFS: GradingPrefs = {
  cloudEnabled: false,
  visionModel: '',
  equivalents: [],
}

const FIELD_MAX = 120
const MAX_EQUIVALENTS = 50

/** 宽容取整:非法字段回退默认。 */
export function clampGradingPrefs(input: Partial<GradingPrefs> | null | undefined): GradingPrefs {
  const raw = input ?? {}
  const visionModel = typeof raw.visionModel === 'string' ? raw.visionModel.trim().slice(0, FIELD_MAX) : ''
  const equivalents = Array.isArray(raw.equivalents)
    ? raw.equivalents
        .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
        .slice(0, MAX_EQUIVALENTS)
        .map((e) => e.trim().slice(0, FIELD_MAX))
    : []
  return {
    cloudEnabled: raw.cloudEnabled === true,
    visionModel,
    equivalents,
  }
}

export function parseGradingPrefs(rawValue: string | null | undefined): GradingPrefs {
  if (!rawValue) return { ...DEFAULT_GRADING_PREFS }
  try {
    return clampGradingPrefs(JSON.parse(rawValue) as Partial<GradingPrefs>)
  } catch {
    return { ...DEFAULT_GRADING_PREFS }
  }
}

export async function loadGradingPrefs(): Promise<GradingPrefs> {
  const row = await db.settings.get(GRADING_PREFS_KEY)
  return parseGradingPrefs(row?.value)
}

export async function saveGradingPrefs(prefs: GradingPrefs): Promise<void> {
  await db.settings.put({ key: GRADING_PREFS_KEY, value: JSON.stringify(clampGradingPrefs(prefs)) })
}