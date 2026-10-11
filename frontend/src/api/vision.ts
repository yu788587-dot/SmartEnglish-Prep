/**
 * M29:云端多模态识别通道(判分主路径,默认关)。
 *
 * - 复用「设置 → AI」的 baseUrl / apiKey(OpenAI 兼容 /chat/completions);
 *   模型可被 grading.prefs.visionModel 覆盖(必须为多模态模型)。
 * - 每次批量识别前由界面确认外发(明示目标 host);本模块只负责收发与校验。
 * - 输出 JSON + Zod 校验;单题失败重试一次;失败不抛错,返回 ok:false,
 *   由「人工框选快速确认」兜底,保证识别失败不阻塞判分。
 */

import { z } from 'zod'
import { loadAiConfig, type AiConfig } from './ai-client'

export const visionAnswerSchema = z.object({ answer: z.string() })

export interface VisionInput {
  /** 题号(写入提示词,便于模型定位) */
  number: string
  /** 答题区裁剪合成图(dataURL,JPEG) */
  dataUrl: string
}

export interface VisionResult {
  number: string
  answer: string
  ok: boolean
  error?: string
}

export interface VisionBatchOptions {
  /** 多模态模型名;留空回退「设置 → AI」的模型 */
  model?: string
  signal?: AbortSignal
  onProgress?: (done: number, total: number, result: VisionResult) => void
}

const SYSTEM_PROMPT = `You are an exam answer transcriber inside an exam-prep app.
You receive a cropped image of the student's handwritten answer area for ONE question.
Transcribe exactly what the student wrote:
- multiple-choice / ticked or circled option -> output the selected option letter only, uppercase (e.g. "B");
- TRUE / FALSE / NOT GIVEN -> output one of TRUE, FALSE, NOT GIVEN;
- fill-in-the-blank -> output the written words, no punctuation, no numbering.
Reply with a SINGLE JSON object and nothing else: {"answer": "..."}
Use "" when the area is blank or unreadable.`

function stripFences(text: string): string {
  return text
    .replace(/^\s*```(?:json)?\s*/, '')
    .replace(/\s*```\s*$/, '')
    .trim()
}

interface ChatContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string }
}

async function requestOnce(
  config: AiConfig,
  model: string,
  input: VisionInput,
  jsonMode: boolean,
  signal?: AbortSignal,
): Promise<string> {
  const content: ChatContentPart[] = [
    {
      type: 'text',
      text: `Question number: ${input.number}. Transcribe the handwritten answer in this cropped image.`,
    },
    { type: 'image_url', image_url: { url: input.dataUrl } },
  ]
  const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content },
      ],
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] }
  const raw = data.choices?.[0]?.message?.content
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('empty response')
  return visionAnswerSchema.parse(JSON.parse(stripFences(raw))).answer
}

async function recognizeOne(
  config: AiConfig,
  model: string,
  input: VisionInput,
  signal?: AbortSignal,
): Promise<string> {
  // 首选 JSON mode;部分服务商/模型不支持时去掉 response_format 再试一次
  try {
    return await requestOnce(config, model, input, true, signal)
  } catch {
    return await requestOnce(config, model, input, false, signal)
  }
}

/** 批量识别(顺序执行;进度回调;可取消)。失败项返回 ok:false,不抛错。 */
export async function recognizeHandwrittenAnswers(
  inputs: readonly VisionInput[],
  opts: VisionBatchOptions = {},
): Promise<VisionResult[]> {
  const results: VisionResult[] = []
  let config: AiConfig
  try {
    config = await loadAiConfig()
  } catch (e) {
    const message = e instanceof Error ? e.message : 'AI not configured'
    for (const input of inputs) {
      results.push({ number: input.number, answer: '', ok: false, error: message })
    }
    return results
  }
  const model = opts.model?.trim() || config.model

  for (const input of inputs) {
    if (opts.signal?.aborted) {
      results.push({ number: input.number, answer: '', ok: false, error: 'aborted' })
      opts.onProgress?.(results.length, inputs.length, results[results.length - 1])
      continue
    }
    let result: VisionResult
    try {
      const answer = await recognizeOne(config, model, input, opts.signal)
      result = { number: input.number, answer: answer.trim(), ok: true }
    } catch (e) {
      const aborted = opts.signal?.aborted === true
      result = {
        number: input.number,
        answer: '',
        ok: false,
        error: aborted ? 'aborted' : e instanceof Error ? e.message : 'request failed',
      }
    }
    results.push(result)
    opts.onProgress?.(results.length, inputs.length, result)
  }
  return results
}

/** 外发目标描述(确认弹窗明示用):host + 实际使用的模型名。 */
export async function visionTargetInfo(modelOverride?: string): Promise<{ host: string; model: string }> {
  const config = await loadAiConfig()
  let host = config.baseUrl
  try {
    host = new URL(config.baseUrl).host
  } catch {
    /* 保留原串 */
  }
  return { host, model: modelOverride?.trim() || config.model }
}