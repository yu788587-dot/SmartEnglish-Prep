/**
 * M26:本地离线 ASR —— transformers.js(Whisper)分片识别。
 *
 * 口径(架构红线):
 * - 模型与推理全部在设备本地;首次需联网下载模型(下载源可由用户显式切换官方/镜像),
 *   之后走浏览器缓存,断网可复用;
 * - ORT wasm 走本地静态资源(wasmPaths 指向 /ort/,由 vite 插件从 node_modules 提供),
 *   不依赖运行时 CDN;v4 的 useWasmCache(默认开)会把 wasm 缓存进 Cache Storage;
 * - 本模块必须动态 import(仅听力页加载,不进主包)。
 *
 * 流程:解码 → 16kHz 单声道 → 30s 窗、2s 重叠逐窗识别(可取消、报进度)
 * → 跨窗合并去重 → 带真实 start/end 的 ListeningCue[]。
 */

import type { ListeningCue } from '@/db/types'
import { ASR_LOCAL_MODEL_IDS, type AsrLocalModel, type AsrModelSource } from '@/utils/asr-prefs'
import { mixToMono, planWindows, resampleLinear } from './audio'
import { fillMissingTimestamps, mergeWindowSegments, toCues, type RawSegment } from './postprocess'

export const ASR_SAMPLE_RATE = 16000
export const ASR_WINDOW_S = 30
export const ASR_OVERLAP_S = 2

export type AsrStage = 'decode' | 'download' | 'infer'
export type AsrFailCode =
  | 'no-audio'
  | 'decode-failed'
  | 'download-failed'
  | 'infer-failed'
  | 'cancelled'

export class AsrError extends Error {
  constructor(
    readonly code: AsrFailCode,
    message?: string,
  ) {
    super(message ?? code)
    this.name = 'AsrError'
  }
}

export interface AsrProgress {
  stage: AsrStage
  /** 0–100;当前阶段内的进度 */
  pct: number
  /** 进度细节(如正在下载的文件名) */
  detail?: string
}

export interface LocalRecognizeOptions {
  model: AsrLocalModel
  source: AsrModelSource
  signal?: AbortSignal
  onProgress?: (p: AsrProgress) => void
}

export interface LocalRecognizeResult {
  cues: ListeningCue[]
  /** 解码得到的音频时长(秒),可供材料 durationS 回填 */
  durationS: number
  modelId: string
}

interface ApisFlags {
  IS_WEBGPU_AVAILABLE?: boolean
  IS_SAFARI_BELOW_26?: boolean
}

interface WhisperChunk {
  timestamp: [number, number] | null
  text?: string
}

/** 对库内管道的最小结构约束(跨版本解耦、便于测试替身)。 */
interface AsrPipe {
  (audio: Float32Array, options: Record<string, unknown>): Promise<{ text?: string; chunks?: WhisperChunk[] }>
  dispose: () => Promise<void>
}

const NATIVE_FETCH: typeof fetch = (input, init) => fetch(input, init)

/** 当前识别任务的中止信号(供 env.fetch 钩子覆盖模型下载阶段)。 */
let activeSignal: AbortSignal | undefined

/** 把主动中止信号接入 transformers.js 的所有出站请求(模型/wasm 下载可取消)。 */
function installFetchHook(env: object): void {
  ;(env as { fetch?: unknown }).fetch = (input: RequestInfo | URL, init?: RequestInit) =>
    activeSignal ? NATIVE_FETCH(input, { ...(init ?? {}), signal: activeSignal }) : NATIVE_FETCH(input, init)
}

async function decodeToMono16k(blob: Blob): Promise<{ data: Float32Array; durationS: number }> {
  const raw = await blob.arrayBuffer()
  const Ctor: typeof AudioContext | undefined =
    typeof AudioContext !== 'undefined'
      ? AudioContext
      : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) throw new AsrError('decode-failed', 'AudioContext unavailable')
  const ctx = new Ctor()
  try {
    const decoded = await ctx.decodeAudioData(raw)
    const channels: Float32Array[] = []
    for (let i = 0; i < decoded.numberOfChannels; i += 1) channels.push(decoded.getChannelData(i))
    const mono = mixToMono(channels, decoded.length)
    const data =
      decoded.sampleRate === ASR_SAMPLE_RATE
        ? mono
        : resampleLinear(mono, decoded.sampleRate, ASR_SAMPLE_RATE)
    return { data, durationS: decoded.duration }
  } catch (err) {
    if (err instanceof AsrError) throw err
    throw new AsrError('decode-failed', err instanceof Error ? err.message : undefined)
  } finally {
    void ctx.close().catch(() => undefined)
  }
}

/**
 * 本地 wasm 资源 URL。规则与 transformers.js 默认逻辑一致:
 * - WebGPU(jsep 构建)优先;
 * - 其余默认 asyncify 构建;Safari<26 且无 WebGPU 时用非 asyncify 构建。
 */
function ortAssetUrls(device: 'webgpu' | 'wasm', apis: ApisFlags): { wasm: string; mjs: string } {
  const base = new URL('ort/', document.baseURI).href
  if (device === 'webgpu') {
    return {
      wasm: `${base}ort-wasm-simd-threaded.jsep.wasm`,
      mjs: `${base}ort-wasm-simd-threaded.jsep.mjs`,
    }
  }
  const suffix = apis.IS_SAFARI_BELOW_26 ? '' : '.asyncify'
  return {
    wasm: `${base}ort-wasm-simd-threaded${suffix}.wasm`,
    mjs: `${base}ort-wasm-simd-threaded${suffix}.mjs`,
  }
}

/** 识别一段音频 Blob,返回带真实时间戳的字幕。 */
export async function recognizeLocally(
  blob: Blob,
  opts: LocalRecognizeOptions,
): Promise<LocalRecognizeResult> {
  const { model, source, signal, onProgress } = opts
  if (!blob || blob.size === 0) throw new AsrError('no-audio')

  const report = (stage: AsrStage, pct: number, detail?: string) =>
    onProgress?.({ stage, pct: Math.max(0, Math.min(100, pct)), detail })
  const checkAborted = () => {
    if (signal?.aborted) throw new AsrError('cancelled')
  }

  report('decode', 0)
  const { data, durationS } = await decodeToMono16k(blob)
  checkAborted()

  const modelId = ASR_LOCAL_MODEL_IDS[model]
  let pipe: AsrPipe | null = null
  activeSignal = signal

  try {
    const tf = await import('@huggingface/transformers')
    const { pipeline, env } = tf
    checkAborted()

    const flags = ((tf as { apis?: unknown }).apis ?? (env as { apis?: unknown }).apis ?? {}) as ApisFlags
    let device: 'webgpu' | 'wasm' = flags.IS_WEBGPU_AVAILABLE ? 'webgpu' : 'wasm'

    env.remoteHost = source === 'mirror' ? 'https://hf-mirror.com' : 'https://huggingface.co'
    installFetchHook(env)
    const ortWasm = (env.backends?.onnx as { wasm?: { wasmPaths?: unknown } } | undefined)?.wasm
    if (ortWasm) ortWasm.wasmPaths = ortAssetUrls(device, flags)

    let downloadPct = 0
    const progress_callback = (e: unknown) => {
      const ev = e as { status?: string; progress?: number; file?: string }
      if (ev.status === 'progress_total' && typeof ev.progress === 'number') {
        downloadPct = ev.progress
        report('download', downloadPct)
      } else if (ev.file && (ev.status === 'progress' || ev.status === 'download')) {
        report('download', downloadPct, ev.file.split('/').pop())
      }
    }

    const create = async (dev: 'webgpu' | 'wasm'): Promise<AsrPipe> => {
      const p = await pipeline('automatic-speech-recognition', modelId, {
        device: dev,
        dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
        progress_callback,
      } as never)
      return p as unknown as AsrPipe
    }

    try {
      pipe = await create(device)
    } catch (err) {
      checkAborted()
      if (device === 'webgpu') {
        // WebGPU 不可用/初始化失败时回退 WASM(wasm 资源已按 jsep 构建缓存,可直接作 CPU EP 使用)
        device = 'wasm'
        pipe = await create('wasm')
      } else {
        throw err
      }
    }
    checkAborted()

    const windows = planWindows(durationS, ASR_WINDOW_S, ASR_OVERLAP_S)
    const windowResults: { startS: number; segments: RawSegment[] }[] = []
    for (let i = 0; i < windows.length; i += 1) {
      checkAborted()
      const w = windows[i]
      const from = Math.floor(w.startS * ASR_SAMPLE_RATE)
      const to = Math.min(data.length, Math.ceil(w.endS * ASR_SAMPLE_RATE))
      const out = await pipe(data.subarray(from, to), {
        // 仅英文模型(whisper-*.en):不能传 language / task,否则库会拒绝生成
        return_timestamps: true,
      })
      windowResults.push({
        startS: w.startS,
        segments: fillMissingTimestamps(out.chunks ?? [], w.startS, w.endS),
      })
      report('infer', ((i + 1) / windows.length) * 100)
    }

    const merged = mergeWindowSegments(windowResults, ASR_OVERLAP_S)
    return { cues: toCues(merged, durationS), durationS, modelId }
  } catch (err) {
    if (err instanceof AsrError) throw err
    if (signal?.aborted) throw new AsrError('cancelled')
    throw new AsrError(pipe ? 'infer-failed' : 'download-failed', err instanceof Error ? err.message : undefined)
  } finally {
    activeSignal = undefined
    if (pipe) {
      try {
        await pipe.dispose()
      } catch {
        // 释放失败不影响识别结果
      }
    }
  }
}