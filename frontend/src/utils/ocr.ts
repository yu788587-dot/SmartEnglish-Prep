/**
 * M18:tesseract.js 封装。
 *
 * 离线策略:
 * - worker.min.js 随构建打包(?url 导入),worker 脚本不依赖外网;
 * - 语言包(eng+chi_sim)与 wasm 核心走 jsdelivr CDN,tesseract.js 会把
 *   traineddata 缓存进 IndexedDB(cacheMethod 默认 'write'),首次联网下载
 *   后,断网再次扫描仍可用(核心 wasm 命中浏览器 HTTP 缓存)。
 * - worker 单例复用:创建一次约数秒,识别多页时复用;语言包只在首次初始化下载。
 */

import { createWorker, type Worker } from 'tesseract.js'
import workerUrl from 'tesseract.js/dist/worker.min.js?url'

export interface OcrSegment {
  text: string
  /** 0–100;低于 LOW_CONFIDENCE 的片段在校对页水洗提示 */
  confidence: number
}

export interface OcrPageResult {
  text: string
  confidence: number
  /** 逐行片段(来自 blocks 结构),顺序 = 阅读顺序 */
  segments: OcrSegment[]
}

/** 低置信阈值:低于它的片段在校对页标黄提示重点校对。 */
export const LOW_CONFIDENCE = 70

const LANGS = 'eng+chi_sim'

let workerPromise: Promise<Worker> | null = null
/** recognize 期间的进度回调槽(创建 worker 时 logger 已固定,靠它转发) */
let progressSink: ((progress: number) => void) | null = null

function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker(LANGS, 1, {
      workerPath: workerUrl,
      logger: (m) => {
        if (m.status === 'loading language traineddata' || m.status === 'recognizing text') {
          progressSink?.(m.progress)
        }
      },
    }).catch((err) => {
      // 失败时清空缓存,让下次调用能重试(如首次语言包下载断网)
      workerPromise = null
      throw err
    })
  }
  return workerPromise
}

/** 识别一页;onProgress 收到 0–1 进度(语言包加载与识别阶段)。 */
export async function recognizePage(
  image: Blob,
  onProgress?: (progress: number) => void,
): Promise<OcrPageResult> {
  progressSink = onProgress ?? null
  try {
    const worker = await getWorker()
    const { data } = await worker.recognize(image, {}, { blocks: true })
    const segments: OcrSegment[] = []
    for (const block of data.blocks ?? []) {
      for (const para of block.paragraphs) {
        for (const line of para.lines) {
          const text = line.text.trim()
          if (text) segments.push({ text, confidence: line.confidence })
        }
      }
    }
    return { text: data.text.trim(), confidence: data.confidence, segments }
  } finally {
    progressSink = null
  }
}

/** 释放 worker(页面卸载或语言切换时调用;通常无需主动调)。 */
export async function terminateOcrWorker(): Promise<void> {
  if (!workerPromise) return
  const worker = await workerPromise
  await worker.terminate()
  workerPromise = null
}

/** 是否已有 worker 在运行(供 UI 提示「识别中」)。 */
export function isOcrBusy(): boolean {
  return workerPromise !== null && progressSink !== null
}
