/**
 * M29:试卷阅读篇目版面分析 —— 本地几何聚类(不引入视觉模型、不 OCR)。
 *
 * 分层(与 image-preprocess 同口径):
 * - 纯函数(可单测,vitest node 环境跑):列切分 → 行检测 → 按行高/间距聚类成
 *   阅读篇目 → 归一化裁剪框(值域 0–1)。
 * - Canvas 胶水(依赖 DOM,不进单测):图片 Blob → 灰度 → Sauvola 二值 → 纯函数。
 *
 * 口径:纯几何启发式(大间距 + 独立大字号行断篇),不追求完美 ——
 * 结果在阅读视图可人工拖动/合并/拆分/排序,以人工为准。
 */

import { downsampleBin, sauvolaBinarize, toGrayscale, type BinImage } from './image-preprocess'

/** 归一化裁剪框(页面相对比例 0–1)。 */
export interface DetectedBox {
  x: number
  y: number
  w: number
  h: number
}

export interface LineSpan {
  x0: number
  x1: number
  y0: number
  y1: number
}

export interface ColumnSpan {
  x0: number
  x1: number
}

/** 列沟谷最小宽度(占页宽):窄于此不值得切列。 */
const MIN_COL_VALLEY = 0.03
/** 列内容密度门限(占该列高度)。 */
const COL_INK_THRESHOLD = 0.006
/** 行内容密度门限(占该行宽度)。 */
const ROW_INK_THRESHOLD = 0.02
/** 标题行:行高 ≥ 中位行高 × 该比例,且与前文有独立间距。 */
const HEADING_RATIO = 1.3
/** 篇目分隔:行间隙 ≥ 中位行高 × 该比例。 */
const PASSAGE_GAP_RATIO = 1.85
/** 篇目最少行数(不足则并入相邻篇目)。 */
const MIN_PASSAGE_LINES = 2
/** 裁剪框外扩(归一化)。 */
const BOX_PAD = 0.008
/** 篇目数上限。 */
const MAX_SEGMENTS = 12

/** 区域行密度剖面(每行墨迹 / 区域宽)。 */
function profileRows(bin: BinImage, x0: number, x1: number, y0: number, y1: number): number[] {
  const width = x1 - x0 + 1
  const out: number[] = []
  for (let y = y0; y <= y1; y++) {
    let ink = 0
    for (let x = x0; x <= x1; x++) ink += bin.data[y * bin.w + x]
    out.push(ink / width)
  }
  return out
}

/** 区域列密度剖面(每列墨迹 / 区域高)。 */
function profileCols(bin: BinImage, x0: number, x1: number, y0: number, y1: number): number[] {
  const height = y1 - y0 + 1
  const out: number[] = []
  for (let x = x0; x <= x1; x++) {
    let ink = 0
    for (let y = y0; y <= y1; y++) ink += bin.data[y * bin.w + x]
    out.push(ink / height)
  }
  return out
}

/**
 * 列切分:页内 10%–90% 高的中部区域做列投影,找宽沟谷分成 1–3 列。
 * 中部取样可避免页眉/页脚横线跨列导致「永远单列」。
 */
export function detectColumns(bin: BinImage): ColumnSpan[] {
  const y0 = Math.round(bin.h * 0.1)
  const y1 = Math.round(bin.h * 0.9)
  const mid = profileCols(bin, 0, bin.w - 1, y0, y1)
  let x0 = 0
  let x1 = bin.w - 1
  while (x0 < bin.w && mid[x0] < COL_INK_THRESHOLD) x0++
  while (x1 > x0 && mid[x1] < COL_INK_THRESHOLD) x1--
  if (x1 <= x0) return []
  const minValley = Math.max(4, Math.round(bin.w * MIN_COL_VALLEY))
  const raw: ColumnSpan[] = []
  let start = x0
  let run = 0
  for (let x = x0; x <= x1; x++) {
    if (mid[x] < COL_INK_THRESHOLD) {
      run++
      continue
    }
    if (run >= minValley) {
      raw.push({ x0: start, x1: x - run - 1 })
      start = x
    }
    run = 0
  }
  raw.push({ x0: start, x1 })
  // 窄列并入相邻(噪声/缩进块)
  const contentW = x1 - x0 + 1
  const merged: ColumnSpan[] = []
  for (const s of raw) {
    if (merged.length > 0 && s.x1 - s.x0 + 1 < contentW * 0.12) {
      merged[merged.length - 1] = { x0: merged[merged.length - 1].x0, x1: s.x1 }
    } else {
      merged.push(s)
    }
  }
  // 超过 3 列:合并间距最小的一对,直到 ≤ 3
  while (merged.length > 3) {
    let bestIdx = 0
    let bestGap = Infinity
    for (let i = 1; i < merged.length; i++) {
      const gap = merged[i].x0 - merged[i - 1].x1
      if (gap < bestGap) {
        bestGap = gap
        bestIdx = i
      }
    }
    merged.splice(bestIdx - 1, 2, {
      x0: merged[bestIdx - 1].x0,
      x1: merged[bestIdx].x1,
    })
  }
  return merged
}

/** 行检测:区域内行投影 → 行段 → 每行水平端点(裁剪空格)。 */
export function detectTextLines(bin: BinImage, col: ColumnSpan): LineSpan[] {
  const y0 = 0
  const y1 = bin.h - 1
  const prof = profileRows(bin, col.x0, col.x1, y0, y1)
  const runs: { y0: number; y1: number }[] = []
  let start = -1
  for (let i = 0; i < prof.length; i++) {
    const has = prof[i] >= ROW_INK_THRESHOLD
    if (has && start < 0) start = i
    if (!has && start >= 0) {
      runs.push({ y0: start, y1: i - 1 })
      start = -1
    }
  }
  if (start >= 0) runs.push({ y0: start, y1: prof.length - 1 })
  const lines: LineSpan[] = []
  for (const r of runs) {
    const h = r.y1 - r.y0 + 1
    if (h < 2) continue
    const cprof = profileCols(bin, col.x0, col.x1, r.y0, r.y1)
    let cx0 = 0
    let cx1 = cprof.length - 1
    while (cx0 < cprof.length && cprof[cx0] < 0.02) cx0++
    while (cx1 > cx0 && cprof[cx1] < 0.02) cx1--
    if (cx1 <= cx0) continue
    lines.push({ x0: col.x0 + cx0, x1: col.x0 + cx1, y0: r.y0, y1: r.y1 })
  }
  return lines
}

/**
 * 行聚类成篇目:大间距或「独立大字号行(标题)」断篇;
 * 不足 MIN_PASSAGE_LINES 行的小簇并入相邻;输出归一化框(外扩少量余量)。
 */
export function clusterPassages(
  lines: readonly LineSpan[],
  imgW: number,
  imgH: number,
): DetectedBox[] {
  if (lines.length === 0) return []
  const sorted = [...lines].sort((a, b) => a.y0 - b.y0)
  const heights = sorted.map((l) => l.y1 - l.y0 + 1).sort((a, b) => a - b)
  const medianH = heights[Math.floor(heights.length / 2)] || 8

  const groups: LineSpan[][] = []
  let cur: LineSpan[] = []
  for (let i = 0; i < sorted.length; i++) {
    const l = sorted[i]
    const prev = sorted[i - 1]
    const gap = prev ? l.y0 - prev.y1 : Infinity
    const h = l.y1 - l.y0 + 1
    const isHeading =
      h >= medianH * HEADING_RATIO && (gap === Infinity || gap >= medianH * 0.9)
    const bigGap = gap !== Infinity && gap >= medianH * PASSAGE_GAP_RATIO
    if (cur.length > 0 && (bigGap || isHeading)) {
      groups.push(cur)
      cur = []
    }
    cur.push(l)
  }
  if (cur.length > 0) groups.push(cur)

  // 合并过小簇(不足 MIN_PASSAGE_LINES 行):并入前一篇,首篇则并入后一篇
  const merged: LineSpan[][] = []
  for (const g of groups) {
    if (g.length < MIN_PASSAGE_LINES) {
      if (merged.length > 0) {
        merged[merged.length - 1].push(...g)
        continue
      }
      const next = groups[groups.indexOf(g) + 1]
      if (next) {
        next.unshift(...g)
        continue
      }
    }
    merged.push([...g])
  }
  // 行数过少时整页视为单篇
  const totalLines = merged.reduce((s, g) => s + g.length, 0)
  const final = totalLines < MIN_PASSAGE_LINES * 2 ? [sorted] : merged

  return final.slice(0, MAX_SEGMENTS).map((g) => {
    const x0 = Math.min(...g.map((l) => l.x0))
    const x1 = Math.max(...g.map((l) => l.x1))
    const y0 = Math.min(...g.map((l) => l.y0))
    const y1 = Math.max(...g.map((l) => l.y1))
    const nx = Math.max(0, x0 / imgW - BOX_PAD)
    const ny = Math.max(0, y0 / imgH - BOX_PAD)
    const nx1 = Math.min(1, x1 / imgW + BOX_PAD)
    const ny1 = Math.min(1, y1 / imgH + BOX_PAD)
    return { x: nx, y: ny, w: nx1 - nx, h: ny1 - ny }
  })
}

/** 一页二值图 → 阅读篇目裁剪框(按列 → 行 → 篇目,阅读顺序)。 */
export function detectReadingSegments(bin: BinImage): DetectedBox[] {
  const out: DetectedBox[] = []
  for (const col of detectColumns(bin)) {
    const lines = detectTextLines(bin, col)
    out.push(...clusterPassages(lines, bin.w, bin.h))
  }
  return out
}

/* ————— Canvas 胶水(依赖 DOM,不进单测) ————— */

async function loadBitmapForLayout(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob)
    } catch {
      /* 回退 <img> */
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(blob)
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('image load failed'))
    }
    img.src = url
  })
}

export interface AnalyzeOptions {
  /** 分析基准宽度(降采样,默认 640) */
  targetWidth?: number
  /** 篇目数上限 */
  maxSegments?: number
}

/** 图片 Blob → 阅读篇目裁剪框(本地:降采样 + Sauvola 二值 + 几何聚类)。 */
export async function analyzePageImage(blob: Blob, opts: AnalyzeOptions = {}): Promise<DetectedBox[]> {
  const bitmap = await loadBitmapForLayout(blob)
  const naturalW = bitmap.width > 0 ? bitmap.width : 1000
  const naturalH = bitmap.height > 0 ? bitmap.height : 1414
  const targetW = opts.targetWidth ?? 640
  const scale = Math.min(1, targetW / naturalW)
  const w = Math.max(1, Math.round(naturalW * scale))
  const h = Math.max(1, Math.round(naturalH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return []
  ctx.drawImage(bitmap as CanvasImageSource, 0, 0, w, h)
  const rgba = ctx.getImageData(0, 0, w, h).data
  const gray = toGrayscale(rgba)
  const bin = sauvolaBinarize(gray, w, h, { window: 31, k: 0.34 })
  const small = downsampleBin(bin, Math.min(480, w))
  const boxes = detectReadingSegments(small)
  return typeof opts.maxSegments === 'number' ? boxes.slice(0, opts.maxSegments) : boxes
}