/**
 * M24(P1):在线发音兜底 —— OpenAI 兼容 POST /v1/audio/speech,默认关。
 *
 * 隐私口径:开启后单词文本会发送到用户自己配置的 AI 服务商(设置页明示外发内容);
 * 结果按词缓存进既有 aiCache 表(kind='tts')—— 不新增表、不动 Dexie 版本链,
 * 且 aiCache 不进 JSON 备份(与既有备份口径一致)。
 */

import { db } from '@/db'
import { loadAiConfig } from '@/api/ai-client'
import { requestSpeech } from '@/api/tts'

export const SPEECH_PREFS_KEY = 'speech.prefs'

export interface SpeechPrefs {
  /** 在线发音开关(默认关) */
  onlineTts: boolean
  /** 语音模型,如 tts-1 / FunAudioLLM/CosyVoice2-0.5B */
  ttsModel: string
  /** 音色,如 alloy 或服务商自定义音色名 */
  voice: string
}

export const DEFAULT_SPEECH_PREFS: SpeechPrefs = {
  onlineTts: false,
  ttsModel: 'tts-1',
  voice: 'alloy',
}

const FIELD_MAX = 120

/** 宽容取整:字段缺失/超长/非法都回退默认值 */
export function clampSpeechPrefs(input: Partial<SpeechPrefs> | null | undefined): SpeechPrefs {
  const raw = input ?? {}
  const text = (v: unknown, fallback: string) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, FIELD_MAX) : fallback
  return {
    onlineTts: raw.onlineTts === true,
    ttsModel: text(raw.ttsModel, DEFAULT_SPEECH_PREFS.ttsModel),
    voice: text(raw.voice, DEFAULT_SPEECH_PREFS.voice),
  }
}

export function parseSpeechPrefs(rawValue: string | null | undefined): SpeechPrefs {
  if (!rawValue) return { ...DEFAULT_SPEECH_PREFS }
  try {
    return clampSpeechPrefs(JSON.parse(rawValue) as Partial<SpeechPrefs>)
  } catch {
    return { ...DEFAULT_SPEECH_PREFS }
  }
}

export async function loadSpeechPrefs(): Promise<SpeechPrefs> {
  const row = await db.settings.get(SPEECH_PREFS_KEY)
  return parseSpeechPrefs(row?.value)
}

export async function saveSpeechPrefs(prefs: SpeechPrefs): Promise<void> {
  await db.settings.put({ key: SPEECH_PREFS_KEY, value: JSON.stringify(clampSpeechPrefs(prefs)) })
}

/** 非加密缓存键:仅本地去重用途(FNV-1a),不涉安全 */
export function ttsCacheKey(text: string, model: string, voice: string): string {
  const input = `tts|${model}|${voice}|${text.trim().toLowerCase()}`
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `tts-${(h >>> 0).toString(36)}-${input.length.toString(36)}`
}

export type OnlineSpeakFailure =
  | 'disabled'
  | 'no-config'
  | 'request-failed'
  | 'play-failed'

export type OnlineSpeakResult = { ok: true; cached: boolean } | { ok: false; reason: OnlineSpeakFailure }

export interface OnlineSpeakOptions {
  /** 0.25–4,缺省不传 */
  speed?: number
  signal?: AbortSignal
}

async function readCachedAudio(key: string): Promise<Blob | null> {
  const row = await db.aiCache.get(key)
  if (!row || !(row.payload instanceof Blob)) return null
  await db.aiCache.update(key, { hits: (row.hits ?? 0) + 1 })
  return row.payload
}

function playBlob(blob: Blob): Promise<boolean> {
  if (typeof Audio === 'undefined' || typeof URL === 'undefined') return Promise.resolve(false)
  const url = URL.createObjectURL(blob)
  const audio = new Audio(url)
  return new Promise((resolve) => {
    let done = false
    const settle = (ok: boolean) => {
      if (done) return
      done = true
      URL.revokeObjectURL(url)
      resolve(ok)
    }
    audio.onended = () => settle(true)
    audio.onerror = () => settle(false)
    void audio.play().catch(() => settle(false))
  })
}

/**
 * 在线朗读:命中缓存直接播;未命中则请求 → 落缓存 → 播放。
 * 任一步失败都返回原因;调用方按需提示或回退系统语音(不阻塞)。
 */
export async function speakOnline(
  text: string,
  opts: OnlineSpeakOptions = {},
): Promise<OnlineSpeakResult> {
  const prefs = await loadSpeechPrefs()
  if (!prefs.onlineTts) return { ok: false, reason: 'disabled' }

  const key = ttsCacheKey(text, prefs.ttsModel, prefs.voice)
  const cached = await readCachedAudio(key)
  if (cached) {
    return (await playBlob(cached)) ? { ok: true, cached: true } : { ok: false, reason: 'play-failed' }
  }

  let config
  try {
    config = await loadAiConfig()
  } catch {
    return { ok: false, reason: 'no-config' }
  }

  let blob: Blob
  try {
    blob = await requestSpeech(config, text, {
      model: prefs.ttsModel,
      voice: prefs.voice,
      speed: opts.speed,
      signal: opts.signal,
    })
  } catch {
    return { ok: false, reason: 'request-failed' }
  }

  await db.aiCache.put({
    keyHash: key,
    kind: 'tts',
    payload: blob,
    createdAt: new Date().toISOString(),
    hits: 0,
  })
  return (await playBlob(blob)) ? { ok: true, cached: false } : { ok: false, reason: 'play-failed' }
}