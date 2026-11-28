/**
 * M39:扫描多模态识别通道(主路径)。
 *
 * 一页一张压缩图 → OpenAI 兼容 /chat/completions(content parts + JSON mode)
 * → Zod 校验 → 归一化清洗 → 结构化词条。本地 Tesseract 降为「未配 AI /
 * 拒绝外发 / 离线」时的兜底(ScanPage 负责),本模块只负责收发、校验与缓存。
 *
 * 降级矩阵(计划 §7.4):
 * - 400/415 → 模型不支持视觉/JSON,不重试(no-vision)
 * - 429/5xx → 退避重试 1 次(rate-limit / server)
 * - JSON 解析失败 → 去掉 response_format 重试 1 次(json)
 * - Zod 校验失败 → 同模式重试 1 次(schema)
 * - entries: [] → 不视为失败(不自动降级),但**不写缓存**,允许手动重试
 * - 缓存命中 → 不发请求(节省费用与隐私暴露面)
 *
 * 隐私:模型原始响应不落库;缓存只存 Zod 校验后的词条字段;不记请求体/响应体。
 */

import { z } from 'zod'
import { db } from '@/db'
import { loadAiConfig, type AiConfig } from './ai-client'
import {
  SCAN_PAGE_SYSTEM_PROMPT,
  SCAN_VISION_PROMPT_VERSION,
  scanPageSchema,
  normalizePageEntries,
  type ScanEntry,
} from '@/schemas/scan-vision'
import { imageHashOf } from '@/utils/scan-image'

// 解析指令与版本号在 schemas/scan-vision.ts(Node 评测脚本可导入,见该处注释)
export { SCAN_PAGE_SYSTEM_PROMPT, SCAN_VISION_PROMPT_VERSION }

export const SCAN_VISION_CACHE_KIND = 'scan-vision'

/** 单批页数上限(计划 §7.6);超出由调用方提示分批。 */
export const SCAN_VISION_BATCH_LIMIT = 30
/** 页级并发数(计划 §7.6)。 */
export const SCAN_VISION_CONCURRENCY = 2
/** 连续失败 N 页暂停批次(疑似 Key/额度/模型不支持图片)。 */
export const SCAN_VISION_PAUSE_AFTER_FAILS = 3

export type ScanVisionErrorCode =
  | 'not-configured'
  | 'no-vision'
  | 'rate-limit'
  | 'server'
  | 'json'
  | 'schema'
  | 'network'
  | 'aborted'

export interface ScanVisionFailure {
  code: ScanVisionErrorCode
  message: string
}

export interface ScanVisionPageInput {
  /** 压缩去 EXIF 后的 JPEG dataURL */
  dataUrl: string
  /** 压缩后字节的 SHA-256(缓存键 + 留痕) */
  imageHash: string
  /** 页序(1 起,写入提示词便于模型定位) */
  pageIndex: number
  /** 考试域,如 CET-4 / CET-6 / IELTS */
  examDomain: string
  pageTitle?: string
}

export interface ScanVisionPageResult {
  ok: boolean
  /** 校验 + 清洗后的结构化词条;失败时为 [] */
  entries: ScanEntry[]
  /** 缓存命中(未发请求) */
  cached?: boolean
  model?: string
  durationMs?: number
  failure?: ScanVisionFailure
}

export interface ScanVisionOptions {
  /** 多模态模型名;留空回退「设置 → AI」的模型 */
  model?: string
  signal?: AbortSignal
}

interface ChatContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string }
}

function stripFences(text: string): string {
  return text
    .replace(/^\s*```(?:json)?\s*/, '')
    .replace(/\s*```\s*$/, '')
    .trim()
}

export class ScanVisionHttpError extends Error {
  constructor(
    readonly status: number,
  ) {
    super(`HTTP ${status}`)
    this.name = 'ScanVisionHttpError'
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function scanVisionCacheKey(model: string, imageHash: string): Promise<string> {
  return sha256Hex(`${model}|${SCAN_VISION_PROMPT_VERSION}|${imageHash}`)
}

async function requestOnce(
  config: AiConfig,
  model: string,
  input: ScanVisionPageInput,
  jsonMode: boolean,
  signal?: AbortSignal,
): Promise<ScanEntry[]> {
  const content: ChatContentPart[] = [
    {
      type: 'text',
      text: `Exam domain: ${input.examDomain}. Page index: ${input.pageIndex}. Parse this page.`,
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
        { role: 'system', content: SCAN_PAGE_SYSTEM_PROMPT },
        { role: 'user', content },
      ],
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal,
  })
  if (!res.ok) throw new ScanVisionHttpError(res.status)
  const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] }
  const raw = data.choices?.[0]?.message?.content
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('empty response')
  // JSON.parse 失败抛 SyntaxError;Schema 失败抛 ZodError —— 调用方按类型分流重试
  return scanPageSchema.parse(JSON.parse(stripFences(raw))).entries
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DOMException('aborted', 'AbortError'))
      },
      { once: true },
    )
  })
}

function classifyError(e: unknown): ScanVisionFailure {
  if (e instanceof DOMException && e.name === 'AbortError') {
    return { code: 'aborted', message: 'aborted' }
  }
  if (e instanceof ScanVisionHttpError) {
    if (e.status === 400 || e.status === 415) {
      return { code: 'no-vision', message: `HTTP ${e.status}` }
    }
    if (e.status === 429) return { code: 'rate-limit', message: `HTTP ${e.status}` }
    return { code: 'server', message: `HTTP ${e.status}` }
  }
  if (e instanceof SyntaxError) return { code: 'json', message: 'invalid JSON' }
  if (e instanceof z.ZodError) return { code: 'schema', message: 'schema mismatch' }
  return { code: 'network', message: e instanceof Error ? e.message : 'request failed' }
}

/** 单页解析:含缓存读写与完整重试矩阵。失败不抛错,返回 ok:false。 */
export async function parseScanPage(
  input: ScanVisionPageInput,
  opts: ScanVisionOptions = {},
): Promise<ScanVisionPageResult> {
  const t0 = Date.now()
  let config: AiConfig
  try {
    config = await loadAiConfig()
  } catch (e) {
    return {
      ok: false,
      entries: [],
      failure: {
        code: 'not-configured',
        message: e instanceof Error ? e.message : 'AI not configured',
      },
    }
  }
  const model = opts.model?.trim() || config.model
  const keyHash = await scanVisionCacheKey(model, input.imageHash)

  const cached = await db.aiCache.get(keyHash)
  if (cached && cached.kind === SCAN_VISION_CACHE_KIND) {
    const entries = parseCachedEntries(cached.payload)
    if (entries.length > 0) {
      await db.aiCache.update(keyHash, { hits: (cached.hits ?? 0) + 1 })
      return { ok: true, entries, cached: true, model }
    }
  }

  const outcome = await parseWithRetry(config, model, input, opts)
  if ('failure' in outcome) {
    return {
      ok: false,
      entries: [],
      model,
      durationMs: Date.now() - t0,
      failure: outcome.failure,
    }
  }
  return { ok: true, entries: outcome.entries, model, durationMs: Date.now() - t0 }
}

function parseCachedEntries(payload: unknown): ScanEntry[] {
  const parsed = scanPageSchema.catch({ entries: [] }).parse({ entries: payload })
  return normalizePageEntries(
    parsed.entries.filter((e): e is ScanEntry => typeof (e as { word?: unknown }).word === 'string'),
  )
}

/**
 * 重试矩阵(计划 §7.4)。成功返回词条;所有重试额度用尽后返回失败分类,
 * 不抛错 —— 识别失败不能阻塞批次。
 */
async function parseWithRetry(
  config: AiConfig,
  model: string,
  input: ScanVisionPageInput,
  opts: ScanVisionOptions,
): Promise<{ entries: ScanEntry[] } | { failure: ScanVisionFailure }> {
  let jsonMode = true
  let jsonRetried = false
  let transientRetried = false
  let schemaRetried = false
  for (;;) {
    if (opts.signal?.aborted) return { failure: { code: 'aborted', message: 'aborted' } }
    try {
      const rawEntries = await requestOnce(config, model, input, jsonMode, opts.signal)
      const parsed = scanPageSchema.parse({ entries: rawEntries })
      const entries = normalizePageEntries(parsed.entries)
      // 空结果不写缓存:用户手动重试时要真正重发
      if (entries.length > 0) {
        await db.aiCache.put({
          keyHash: await scanVisionCacheKey(model, input.imageHash),
          kind: SCAN_VISION_CACHE_KIND,
          payload: entries,
          createdAt: new Date().toISOString(),
          hits: 0,
        })
      }
      return { entries }
    } catch (e) {
      const f = classifyError(e)
      switch (f.code) {
        case 'aborted':
        case 'no-vision':
        case 'network':
        case 'not-configured':
          return { failure: f }
        case 'rate-limit':
        case 'server':
          if (transientRetried) return { failure: f }
          transientRetried = true
          try {
            await sleep(1200, opts.signal)
          } catch {
            return { failure: { code: 'aborted', message: 'aborted' } }
          }
          continue
        case 'json':
          if (jsonRetried) return { failure: f }
          jsonRetried = true
          jsonMode = false // 部分服务商不支持 response_format → 去掉重试一次
          continue
        case 'schema':
          if (schemaRetried) return { failure: f }
          schemaRetried = true
          continue
      }
    }
  }
}

/** 批次目标描述(确认弹窗明示用):host + 实际模型名(与判分链路同口径)。 */
export async function scanVisionTargetInfo(modelOverride?: string): Promise<{ host: string; model: string }> {
  const { visionTargetInfo } = await import('./vision')
  return visionTargetInfo(modelOverride)
}

/** 实际生效的模型名(prefs 覆盖 → 设置→AI 的模型);缓存键计算用同一口径。 */
export async function resolveVisionModel(modelOverride?: string): Promise<string> {
  const config = await loadAiConfig()
  return modelOverride?.trim() || config.model
}

/**
 * 批次缓存预检(计划 §7.4):命中页不外发、不计数 —— 确认弹窗可显示「0 页需外发」。
 * 与 parseScanPage 内部的命中判断同键,预检结果只影响确认弹窗文案。
 */
export async function cachedPageIndexes(
  inputs: readonly Pick<ScanVisionPageInput, 'imageHash'>[],
  modelOverride?: string,
): Promise<Set<number>> {
  const model = await resolveVisionModel(modelOverride)
  const out = new Set<number>()
  for (let i = 0; i < inputs.length; i++) {
    const keyHash = await scanVisionCacheKey(model, inputs[i].imageHash)
    const cached = await db.aiCache.get(keyHash)
    if (cached && cached.kind === SCAN_VISION_CACHE_KIND) out.add(i)
  }
  return out
}

/** 便捷入口:对一张 Blob(压缩前)先哈希再解析。评测脚本与单测用。 */
export async function parseScanBlob(
  blob: Blob,
  meta: Omit<ScanVisionPageInput, 'dataUrl' | 'imageHash'>,
  opts: ScanVisionOptions = {},
): Promise<ScanVisionPageResult> {
  const { compressForVision } = await import('@/utils/scan-image')
  const compressed = await compressForVision(blob)
  const imageHash = await imageHashOf(compressed.blob)
  return parseScanPage({ ...meta, dataUrl: compressed.dataUrl, imageHash }, opts)
}

export interface ScanVisionBatchOptions extends ScanVisionOptions {
  onProgress?: (done: number, total: number, result: ScanVisionPageResult, page: ScanVisionPageInput) => void
}

/**
 * 批次解析(计划 §7.6):并发 2;连续 3 页失败暂停;取消时剩余页不再发出。
 * 返回与输入同序的结果数组;暂停后未发出的页返回 ok:false + aborted。
 */
export async function parseScanPages(
  inputs: readonly ScanVisionPageInput[],
  opts: ScanVisionBatchOptions = {},
): Promise<ScanVisionPageResult[]> {
  const results: ScanVisionPageResult[] = new Array(inputs.length)
  let cursor = 0
  let consecutiveFails = 0
  let paused = false

  async function worker(): Promise<void> {
    while (!paused && !opts.signal?.aborted) {
      const index = cursor++
      if (index >= inputs.length) return
      const result = await parseScanPage(inputs[index], opts)
      results[index] = result
      consecutiveFails = result.ok ? 0 : consecutiveFails + 1
      if (consecutiveFails >= SCAN_VISION_PAUSE_AFTER_FAILS) paused = true
      opts.onProgress?.(results.filter(Boolean).length, inputs.length, result, inputs[index])
    }
  }

  const laneCount = Math.min(SCAN_VISION_CONCURRENCY, inputs.length)
  await Promise.all(Array.from({ length: laneCount }, () => worker()))
  for (let i = 0; i < inputs.length; i++) {
    results[i] ??= { ok: false, entries: [], failure: { code: 'aborted', message: paused ? 'paused' : 'aborted' } }
  }
  return results
}
