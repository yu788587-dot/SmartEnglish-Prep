import type { AiConfig } from '@/schemas/ai-config'
import { AiRequestError } from './ai-client'

export interface SpeechRequestOptions {
  model: string
  voice: string
  /** 0.25–4,缺省不传,交由服务商默认 */
  speed?: number
  signal?: AbortSignal
}

/**
 * M24:OpenAI 兼容 POST /v1/audio/speech → 音频二进制。
 * 只发最小参数集(model / voice / input / speed),提高各兼容服务商的通过率;
 * 服务商不支持该端点时会以 4xx 返回,由调用方降级回系统语音。
 */
export async function requestSpeech(
  config: AiConfig,
  text: string,
  opts: SpeechRequestOptions,
): Promise<Blob> {
  const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: opts.model,
      voice: opts.voice,
      input: text,
      ...(opts.speed !== undefined ? { speed: opts.speed } : {}),
    }),
    signal: opts.signal,
  })
  if (!res.ok) {
    throw new AiRequestError(`TTS request failed with HTTP ${res.status}`, res.status)
  }
  const blob = await res.blob()
  if (blob.size === 0) {
    throw new AiRequestError('TTS response is empty')
  }
  return blob
}