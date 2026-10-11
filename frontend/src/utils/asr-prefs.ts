/**
 * M26:听力识别(ASR)偏好 —— 存 Dexie settings 表(key = "asr.prefs")。
 *
 * 口径:本地离线识别默认优先;云端为可选通道且默认关(开启时音频才会上传,
 * 设置页明示外发内容);模型下载源默认官方,失败时由用户显式切镜像重试。
 */

import { db } from '@/db'

export type AsrEngine = 'local' | 'cloud'
export type AsrLocalModel = 'tiny' | 'base'
export type AsrModelSource = 'official' | 'mirror'

export interface AsrPrefs {
  /** 识别引擎(cloud 仅在 cloudEnabled 时生效) */
  engine: AsrEngine
  /** 本地模型档位 */
  localModel: AsrLocalModel
  /** 模型下载源;官方不可达时可由用户切镜像(不做静默切换) */
  modelSource: AsrModelSource
  /** 云端通道总开关,默认关 */
  cloudEnabled: boolean
  /** 云端识别模型名(OpenAI 兼容 /audio/transcriptions) */
  cloudModel: string
}

export const ASR_PREFS_KEY = 'asr.prefs'

/** 本地模型 id(Hugging Face 仓库)与首下体积口径(见《执行计划.md》10.8)。 */
export const ASR_LOCAL_MODEL_IDS: Record<AsrLocalModel, string> = {
  tiny: 'Xenova/whisper-tiny.en',
  base: 'Xenova/whisper-base.en',
}
export const ASR_LOCAL_MODEL_SIZES: Record<AsrLocalModel, string> = {
  tiny: '≈41MB',
  base: '≈77MB',
}

export const DEFAULT_ASR_PREFS: AsrPrefs = {
  engine: 'local',
  localModel: 'tiny',
  modelSource: 'official',
  cloudEnabled: false,
  cloudModel: 'whisper-1',
}

const FIELD_MAX = 120

/** 宽容取整:非法字段回退默认;云端未开启时 engine 强制回本地。 */
export function clampAsrPrefs(input: Partial<AsrPrefs> | null | undefined): AsrPrefs {
  const raw = input ?? {}
  const cloudEnabled = raw.cloudEnabled === true
  return {
    engine: cloudEnabled && raw.engine === 'cloud' ? 'cloud' : 'local',
    localModel: raw.localModel === 'base' ? 'base' : 'tiny',
    modelSource: raw.modelSource === 'mirror' ? 'mirror' : 'official',
    cloudEnabled,
    cloudModel:
      typeof raw.cloudModel === 'string' && raw.cloudModel.trim()
        ? raw.cloudModel.trim().slice(0, FIELD_MAX)
        : DEFAULT_ASR_PREFS.cloudModel,
  }
}

export function parseAsrPrefs(rawValue: string | null | undefined): AsrPrefs {
  if (!rawValue) return { ...DEFAULT_ASR_PREFS }
  try {
    return clampAsrPrefs(JSON.parse(rawValue) as Partial<AsrPrefs>)
  } catch {
    return { ...DEFAULT_ASR_PREFS }
  }
}

export async function loadAsrPrefs(): Promise<AsrPrefs> {
  const row = await db.settings.get(ASR_PREFS_KEY)
  return parseAsrPrefs(row?.value)
}

export async function saveAsrPrefs(prefs: AsrPrefs): Promise<void> {
  await db.settings.put({ key: ASR_PREFS_KEY, value: JSON.stringify(clampAsrPrefs(prefs)) })
}