/**
 * M26(P1):云端 ASR 通道 —— OpenAI 兼容 POST /v1/audio/transcriptions。
 *
 * 隐私口径:云端通道默认关;开启后每次识别前由 UI 明示「音频将上传至 xx」,
 * 仅把用户明确选择的音频发给用户自己配置的 AI 服务商。
 */

import { z } from 'zod'
import type { AiConfig } from '@/schemas/ai-config'
import { AiRequestError } from './ai-client'

const transcriptionResponseSchema = z.object({
  text: z.string().optional(),
  segments: z
    .array(
      z.object({
        start: z.number(),
        end: z.number(),
        text: z.string(),
      }),
    )
    .optional(),
})

export interface CloudSegment {
  start: number
  end: number
  text: string
}

export class TranscriptionError extends Error {
  constructor(readonly code: 'no-segments' | 'invalid-response') {
    super(code)
    this.name = 'TranscriptionError'
  }
}

/**
 * 请求云端转写,要求 verbose_json 以取回真实句级 start/end。
 * 服务商不支持 verbose_json / 未返回 segments 时抛 TranscriptionError('no-segments'),
 * 由调用方提示改用本地识别。
 */
export async function requestTranscription(
  config: AiConfig,
  audio: Blob,
  opts: { model: string; fileName?: string; signal?: AbortSignal },
): Promise<{ text: string; segments: CloudSegment[] }> {
  const form = new FormData()
  form.append('file', audio, opts.fileName || 'audio.mp3')
  form.append('model', opts.model)
  form.append('response_format', 'verbose_json')

  const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: form,
    signal: opts.signal,
  })
  if (!res.ok) {
    throw new AiRequestError(`Transcription request failed with HTTP ${res.status}`, res.status)
  }

  const parsed = transcriptionResponseSchema.safeParse(await res.json())
  if (!parsed.success) throw new TranscriptionError('invalid-response')

  const segments = (parsed.data.segments ?? []).filter((s) => s.text.trim().length > 0)
  if (!segments.length) throw new TranscriptionError('no-segments')
  return { text: parsed.data.text ?? '', segments }
}