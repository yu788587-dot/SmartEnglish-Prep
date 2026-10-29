/**
 * M18/M27:tesseract.js 封装。
 *
 * 离线策略(不变):
 * - worker.min.js 随构建打包(?url 导入),worker 脚本不依赖外网;
 * - 语言包与 wasm 核心走 jsdelivr CDN,tesseract.js 会把 traineddata 缓存进
 *   IndexedDB,首次联网下载后断网再次扫描仍可用。
 *
 * M27 增强:
 * - 语言参数化:英文材料走 `eng` 单语言(更快更准),中英混排才用 `eng+chi_sim`;
 *   worker 按语言集缓存复用;
 * - 识别参数:PSM SINGLE_BLOCK(整页)/ preserve_interword_spaces / user_defined_dpi;
 * - 多路识别 + 行级投票(自适应:主路出现低置信行才追加二值化/放大路);
 * - 输出行级与词级数据(bbox + 置信度),供低置信按词高亮与纠错建议。
 */

import { createWorker, PSM, type Worker } from 'tesseract.js'
import workerUrl from 'tesseract.js/dist/worker.min.js?url'
import { makeOcrVariants, type OcrVariant } from './image-preprocess'
import {
  extractHeadwords,
  findColumnSplit,
  reorderForReading,
  type HeadwordCandidate,
} from './ocr-layout'

export interface OcrSegment {
  text: string
  /** 0–100;低于 LOW_CONFIDENCE 的片段在校对页水洗提示 */
  confidence: number
}

export interface OcrBBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface OcrLine {
  text: string
  confidence: number
  /** 主图坐标(变体坐标已按 scale 映射回主图) */
  bbox: OcrBBox
  /** 行级投票胜出的来源路 */
  source?: OcrVariant['kind']
}

export interface OcrWord {
  text: string
  confidence: number
  bbox: OcrBBox
}

export interface OcrPageResult {
  text: string
  confidence: number
  /** 兼容字段:行级片段(顺序 = 阅读顺序) */
  segments: OcrSegment[]
  lines: OcrLine[]
  words: OcrWord[]
  /** M38:版面后处理检测到的词头候选(行首大字 token,词汇书/教材版式) */
  headwords?: HeadwordCandidate[]
  /** M38:是否命中双栏装订缝(重排生效);未命中/未处理后处理时为 false */
  columnsDetected?: boolean
}

/** 低置信阈值:低于它的片段在校对页标黄提示重点校对。 */
export const LOW_CONFIDENCE = 70

export type OcrLang = 'eng' | 'eng+chi_sim'

export interface RecognizeOptions {
  /** 识别语言;默认 eng(英文材料更快更准),中英混排选 eng+chi_sim */
  lang?: OcrLang
  /** 页面分割模式;默认 SINGLE_BLOCK(整页文档) */
  psm?: PSM
  /** 0–1 进度(语言包加载 + 识别) */
  onProgress?: (progress: number) => void
  /** 自适应多路(默认关)。实测:合成基准上多路投票净收益为负
   * (高噪图 CER +28pp、平均耗时 +2×),保留开关供后续调优;
   * 需要时显式传 true 启用。 */
  multiRoute?: boolean
  /** user_defined_dpi;传 null 则不下发该参数(交给引擎自动判断) */
  dpi?: string | null
  /** preserve_interword_spaces(默认 '1') */
  preserveSpaces?: boolean
}

const workers = new Map<OcrLang, Promise<Worker>>()
/** recognize 期间的进度回调槽(worker 创建时的 logger 固定,靠它转发) */
let progressSink: ((progress: number) => void) | null = null

function getWorker(lang: OcrLang): Promise<Worker> {
  const existing = workers.get(lang)
  if (existing) return existing
  const promise = createWorker(lang, 1, {
    workerPath: workerUrl,
    logger: (m) => {
      if (m.status === 'loading language traineddata' || m.status === 'recognizing text') {
        progressSink?.(m.progress)
      }
    },
  }).catch((err) => {
    // 失败时清空缓存,让下次调用能重试(如首次语言包下载断网)
    workers.delete(lang)
    throw err
  })
  workers.set(lang, promise)
  return promise
}

interface RawWord {
  text: string
  confidence: number
  bbox: OcrBBox
}

interface RawLine {
  text: string
  confidence: number
  bbox: OcrBBox
  words?: RawWord[]
}

interface RouteResult {
  kind: OcrVariant['kind']
  lines: OcrLine[]
  words: OcrWord[]
}

function mapBox(box: OcrBBox | undefined, scale: number): OcrBBox {
  if (!box) return { x0: 0, y0: 0, x1: 0, y1: 0 }
  if (scale === 1) return box
  return { x0: box.x0 / scale, y0: box.y0 / scale, x1: box.x1 / scale, y1: box.y1 / scale }
}

async function recognizeOnce(
  worker: Worker,
  image: Blob,
  kind: OcrVariant['kind'],
  scale: number,
  params: { psm: PSM; dpi: string | null; preserveSpaces: boolean },
): Promise<RouteResult> {
  await worker.setParameters({
    tessedit_pageseg_mode: params.psm,
    preserve_interword_spaces: params.preserveSpaces ? '1' : '0',
    ...(params.dpi ? { user_defined_dpi: params.dpi } : {}),
  })
  const { data } = await worker.recognize(image, {}, { blocks: true })
  const blocks =
    (data as unknown as { blocks?: { paragraphs?: { lines?: RawLine[] }[] }[] }).blocks ?? []
  const lines: OcrLine[] = []
  const words: OcrWord[] = []
  for (const block of blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const text = line.text.trim()
        if (!text) continue
        lines.push({
          text,
          confidence: line.confidence,
          bbox: mapBox(line.bbox, scale),
          source: kind,
        })
        for (const w of line.words ?? []) {
          const wt = w.text.trim()
          if (wt) words.push({ text: wt, confidence: w.confidence, bbox: mapBox(w.bbox, scale) })
        }
      }
    }
  }
  return { kind, lines, words }
}

/* ————— 行级投票 ————— */

const normText = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** 文本合理性:形如正常词/数的 token 占比(乱码、孤立符号会拉低)。 */
function plausibility(text: string): number {
  const tokens = text.split(/\s+/).filter(Boolean)
  if (!tokens.length) return 0
  let ok = 0
  for (const t of tokens) {
    if (/^[\p{L}][\p{L}'’\-0-9,.;:!?%"()/]*$/u.test(t)) ok += 1
  }
  return ok / tokens.length
}

function lineScore(line: Pick<OcrLine, 'text' | 'confidence'>): number {
  return line.confidence * (0.6 + 0.4 * plausibility(line.text))
}

/** 在候选路里为基准行找匹配行(中心距 + 横向重叠)。 */
function findMatch(base: OcrLine, candidates: OcrLine[]): OcrLine | null {
  const bcy = (base.bbox.y0 + base.bbox.y1) / 2
  const bh = Math.max(1, base.bbox.y1 - base.bbox.y0)
  let best: OcrLine | null = null
  let bestDist = Infinity
  for (const c of candidates) {
    const ccy = (c.bbox.y0 + c.bbox.y1) / 2
    const ch = Math.max(1, c.bbox.y1 - c.bbox.y0)
    const dist = Math.abs(ccy - bcy)
    if (dist > Math.max(bh, ch) * 0.7) continue
    const overlap = Math.min(base.bbox.x1, c.bbox.x1) - Math.max(base.bbox.x0, c.bbox.x0)
    const minW = Math.min(base.bbox.x1 - base.bbox.x0, c.bbox.x1 - c.bbox.x0)
    if (minW > 0 && overlap < minW * 0.3) continue
    if (dist < bestDist) {
      bestDist = dist
      best = c
    }
  }
  return best
}

function pickWordsForLine(route: RouteResult, line: OcrLine): OcrWord[] {
  const { x0, y0, x1, y1 } = line.bbox
  const cy = (y0 + y1) / 2
  const pad = Math.max(2, (y1 - y0) * 0.15)
  return route.words
    .filter((w) => {
      const wcx = (w.bbox.x0 + w.bbox.x1) / 2
      const wcy = (w.bbox.y0 + w.bbox.y1) / 2
      return wcx >= x0 - 4 && wcx <= x1 + 4 && Math.abs(wcy - cy) <= (y1 - y0) / 2 + pad
    })
    .sort((a, b) => a.bbox.x0 - b.bbox.x0)
}

/**
 * 行级投票:以主路阅读顺序为骨架,每条行取「各候选路中位置匹配行」的
 * 归一化文本分组,分组内多路一致加权、组内取 lineScore 最高者为胜。
 */
function voteRoutes(routes: RouteResult[]): OcrPageResult {
  const base = routes[0]
  const outLines: OcrLine[] = []
  const outWords: OcrWord[] = []
  for (const line of base.lines) {
    const groups = new Map<string, { score: number; members: number; best: OcrLine }>()
    const add = (l: OcrLine, weight: number) => {
      const key = normText(l.text)
      const g = groups.get(key)
      const score = lineScore(l) * weight
      if (!g) groups.set(key, { score, members: 1, best: l })
      else {
        g.score += score
        g.members += 1
        if (lineScore(l) > lineScore(g.best)) g.best = l
      }
    }
    add(line, 1)
    const matched: { route: RouteResult; line: OcrLine }[] = []
    for (let r = 1; r < routes.length; r++) {
      const m = findMatch(line, routes[r].lines)
      if (m) {
        add(m, 0.8)
        matched.push({ route: routes[r], line: m })
      }
    }

    // 保守投票:默认信任主路;仅当备选「多路一致」或「分数显著更高」才替换。
    const baseScore = lineScore(line)
    let winner = { route: base, line }
    let winnerScore = baseScore
    for (const [key, g] of groups) {
      if (key === normText(line.text)) continue // 与主路同文案
      const candScore = lineScore(g.best)
      const multiAgree = g.members >= 2 && g.score >= candScore * 1.4
      if (multiAgree || candScore > baseScore * 1.2) {
        if (candScore > winnerScore) {
          winnerScore = candScore
          const match = matched.find((m) => m.line === g.best)
          winner = { route: match?.route ?? base, line: g.best }
        }
      }
    }
    outLines.push({ ...winner.line, source: winner.route.kind })
    outWords.push(...pickWordsForLine(winner.route, winner.line))
  }
  const n = outLines.length || 1
  const confidence = outLines.reduce((s, l) => s + l.confidence, 0) / n
  return {
    text: outLines.map((l) => l.text).join('\n'),
    confidence,
    segments: outLines.map(({ text, confidence: c }) => ({ text, confidence: c })),
    lines: outLines,
    words: outWords,
  }
}

/* ————— 版面后处理(M38:双栏重排 + 词头提取) ————— */

/**
 * 识别结果的版面后处理(纯函数,可单测):
 * 1) 双栏重排 —— tesseract 的 SINGLE_BLOCK/PSM3 没有「列」概念,词汇书这类
 *    双栏密排页会把左栏英文 + 右栏中文拼进同一视觉行,阅读序全乱;
 *    命中装订缝则改为「先左栏后右栏」,未命中**原样返回**(单栏材料零回归)。
 * 2) 词头提取 —— 行首 token + 行高显著大于正文中位高(词汇书词头为大字),
 *    供单词本导入走「词条清单」通道,不再依赖逐行正则碰运气。
 * 词表不参与此阶段(几何判定),词表只在纠错建议环节做门控。
 */
export function applyLayoutPostprocess(result: OcrPageResult): OcrPageResult {
  const lines = result.lines
  if (lines.length < 6) return { ...result, headwords: [], columnsDetected: false }
  const pageWidth = lines.reduce((m, l) => Math.max(m, l.bbox.x1), 0)
  const split = findColumnSplit(lines, pageWidth)
  const reordered = reorderForReading(lines, pageWidth)
  const headwords = extractHeadwords(
    reordered.map((l) => ({ text: l.text, bbox: l.bbox, confidence: l.confidence })),
    { pageWidth, columnSplit: split },
  )
  return {
    ...result,
    text: reordered.map((l) => l.text).join('\n'),
    lines: reordered,
    segments: reordered.map(({ text, confidence: c }) => ({ text, confidence: c })),
    headwords,
    columnsDetected: split !== null,
  }
}

/* ————— 公开入口 ————— */

/**
 * 多路识别入口:变体数组(enhanced 在前)。
 * 自适应多路:主路无低置信行时不追加其余路,直接返回主路结果。
 */
export async function recognizeVariants(
  variants: OcrVariant[],
  opts: RecognizeOptions = {},
): Promise<OcrPageResult> {
  if (variants.length === 0) throw new Error('recognizeVariants: empty variants')
  const lang = opts.lang ?? 'eng'
  const params = {
    psm: opts.psm ?? PSM.SINGLE_BLOCK,
    dpi: opts.dpi === undefined ? '300' : opts.dpi,
    preserveSpaces: opts.preserveSpaces !== false,
  }
  const multi = opts.multiRoute === true

  const worker = await getWorker(lang)
  try {
    progressSink = (p) => opts.onProgress?.(Math.min(1, p * 0.5))
    const first = await recognizeOnce(worker, variants[0].blob, variants[0].kind, variants[0].scale, params)
    const routes: RouteResult[] = [first]

    if (multi && first.lines.some((l) => l.confidence < LOW_CONFIDENCE)) {
      const extras =
        variants.length > 1
          ? variants.slice(1)
          : (await makeOcrVariants(variants[0].blob)).filter((v) => v.kind !== 'enhanced')
      const usable = extras.filter((v) => v.kind !== 'enhanced')
      for (let i = 0; i < usable.length; i++) {
        progressSink = (p) => opts.onProgress?.(0.5 + (0.5 * (i + p)) / usable.length)
        routes.push(
          await recognizeOnce(worker, usable[i].blob, usable[i].kind, usable[i].scale, params),
        )
      }
    }
    const result = applyLayoutPostprocess(voteRoutes(routes)) // M38:双栏重排 + 词头提取
    opts.onProgress?.(1)
    return result
  } finally {
    progressSink = null
  }
}

/** 单图识别(向后兼容入口;内部走自适应多路)。 */
export async function recognizePage(image: Blob, opts: RecognizeOptions = {}): Promise<OcrPageResult> {
  return recognizeVariants([{ kind: 'enhanced', blob: image, scale: 1 }], opts)
}

/** 释放全部 worker(页面卸载或语言切换时调用;通常无需主动调)。 */
export async function terminateOcrWorker(): Promise<void> {
  const entries = [...workers.values()]
  workers.clear()
  for (const p of entries) {
    try {
      await (await p).terminate()
    } catch {
      // 忽略释放失败
    }
  }
}

/** 是否正在识别(供 UI 提示「识别中」)。 */
export function isOcrBusy(): boolean {
  return progressSink !== null
}