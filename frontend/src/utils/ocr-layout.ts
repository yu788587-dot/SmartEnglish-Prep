/**
 * M34:版面纯几何后处理 —— 双栏重排 + 词头提取(纯函数,可单测,不碰 DOM)。
 *
 * 背景(真实样张实测):六级词汇书这类**双栏密排**页,tesseract 的
 * SINGLE_BLOCK 与 PSM3 输出逐字节相同,左右两栏会被串进同一视觉行
 * (左栏英文 + 右栏中文混在一行),阅读序全乱。tesseract 只给「段/行」层级、
 * 没有「列」的概念,所以这里按行 bbox 的 x 分布找装订缝(gutter):
 * 命中双栏 → 改为「先左栏后右栏」的列优先序;**没找到缝就原样返回**,
 * 保证单栏材料(以及既有 12 个合成场景)零回归。
 *
 * 词头提取:词汇书/教材的词头通常「行首 + 字号明显大于正文」,据此给候选;
 * 词表只用来加权(不做硬门控)—— 字幕域词表对学术/派生词召回很差。
 */

export interface LayoutBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface LayoutLine {
  text: string
  bbox: LayoutBox
  confidence: number
}

export interface HeadwordCandidate {
  /** 行首原样 token(保留大小写与连字符) */
  word: string
  /** `normalizeWord` 归一后的形式 */
  normalized: string
  /** 在传入数组中的下标 */
  lineIndex: number
  bbox: LayoutBox
  /** 越大越像词头 */
  score: number
  /** 行高 / 正文行高中位数 */
  heightRatio: number
}

/** 归一化(与 `utils/lexicon` 同口径:只留字母、转小写)。 */
function norm(raw: string): string {
  return raw.replace(/[^A-Za-z]/g, '').toLowerCase()
}

function centerX(b: LayoutBox): number {
  return (b.x0 + b.x1) / 2
}

function height(b: LayoutBox): number {
  return Math.max(1, b.y1 - b.y0)
}

function median(values: readonly number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/**
 * 找双栏装订缝:按行 x 中心排序取最大间隙,再校验「两栏都存在、竖直范围高度重叠、
 * 水平确有分隔」。返回分割线 x(列优先分界),找不到返回 null。
 */
export function findColumnSplit(
  lines: readonly { bbox: LayoutBox }[],
  pageWidth: number,
): number | null {
  if (lines.length < 6) return null
  const centers = lines.map((l) => centerX(l.bbox)).sort((a, b) => a - b)
  let bestGap = 0
  let split = 0
  for (let i = 1; i < centers.length; i++) {
    const gap = centers[i] - centers[i - 1]
    if (gap > bestGap) {
      bestGap = gap
      split = (centers[i] + centers[i - 1]) / 2
    }
  }
  const gapThreshold = Math.max(24, pageWidth * 0.05)
  if (bestGap < gapThreshold) return null

  const left = lines.filter((l) => centerX(l.bbox) < split)
  const right = lines.filter((l) => centerX(l.bbox) >= split)
  if (left.length < 3 || right.length < 3) return null

  // 两栏都在竖直方向铺开:y 范围要显著重叠(否则更像上下两块,不是双栏)
  const yRange = (g: readonly { bbox: LayoutBox }[]) => {
    const y0 = Math.min(...g.map((l) => l.bbox.y0))
    const y1 = Math.max(...g.map((l) => l.bbox.y1))
    return [y0, y1] as const
  }
  const [ly0, ly1] = yRange(left)
  const [ry0, ry1] = yRange(right)
  const overlap = Math.min(ly1, ry1) - Math.max(ly0, ry0)
  const union = Math.max(ly1, ry1) - Math.min(ly0, ry0)
  if (union <= 0 || overlap / union < 0.5) return null

  // 水平确有分隔:左栏最右 < 右栏最左
  const leftMaxX1 = Math.max(...left.map((l) => l.bbox.x1))
  const rightMinX0 = Math.min(...right.map((l) => l.bbox.x0))
  if (rightMinX0 - leftMaxX1 < Math.max(12, pageWidth * 0.02)) return null

  return split
}

/**
 * 阅读序重排:命中双栏 → 左栏整体在前、右栏在后(栏内按 y 自上而下);
 * 否则**原样返回**(不做 y 排序,避免打乱引擎已有阅读序)。
 */
export function reorderForReading<T extends { bbox: LayoutBox }>(
  lines: readonly T[],
  pageWidth: number,
): T[] {
  const split = findColumnSplit(lines, pageWidth)
  if (split === null) return [...lines]
  const byY = (a: T, b: T) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0
  const left = lines.filter((l) => centerX(l.bbox) < split).sort(byY)
  const right = lines.filter((l) => centerX(l.bbox) >= split).sort(byY)
  return [...left, ...right]
}

/**
 * 词头候选:行首 token + 行高显著大于正文行高中位数。
 * `isKnown` 供调用方注入词表判定(命中加 0.2 分),缺失则不加分。
 * `columnSplit`(装订缝 x)给定时按**所在栏**判「靠左边缘」——
 * 双栏词汇书的词头两栏都有(左栏 motion…,右栏 automatic…),
 * 若按整页 minX 判边缘,右栏词头会被全部误杀。
 */
export function extractHeadwords(
  lines: readonly LayoutLine[],
  opts: {
    pageWidth: number
    /** 行高比阈值(默认 1.12) */
    minHeightRatio?: number
    isKnown?: (normalized: string) => boolean
    /** 双栏装订缝 x(来自 findColumnSplit);null/缺省 = 单栏 */
    columnSplit?: number | null
  },
): HeadwordCandidate[] {
  const usable = lines.filter((l) => l.text.trim().length > 0)
  if (usable.length < 3) return []
  const baseline = median(usable.map((l) => height(l.bbox)))
  if (baseline <= 0) return []
  const split = opts.columnSplit ?? null
  const inRight = (l: LayoutLine) => split !== null && centerX(l.bbox) >= split
  const leftMin = Math.min(...usable.filter((l) => !inRight(l)).map((l) => l.bbox.x0))
  const rightMinX0s = usable.filter(inRight).map((l) => l.bbox.x0)
  const rightMin = rightMinX0s.length ? Math.min(...rightMinX0s) : Number.POSITIVE_INFINITY
  const minRatio = opts.minHeightRatio ?? 1.12
  const edgeOf = (l: LayoutLine) =>
    (inRight(l) ? rightMin : leftMin) + opts.pageWidth * 0.08

  const out: HeadwordCandidate[] = []
  const seen = new Set<string>()
  lines.forEach((line, lineIndex) => {
    const text = line.text.trim()
    if (!text) return
    const token = text.split(/\s+/)[0]
    // 变体拼写词头(样张实见 "mobilize/-ise")取斜杠前主干;分数/数字 token 本就无字母被拦
    const stem = token.split('/')[0]
    const normalized = norm(stem)
    if (normalized.length < 3 || normalized.length > 20) return
    if (!/^[A-Za-z]/.test(stem)) return
    const ratio = height(line.bbox) / baseline
    if (ratio < minRatio) return
    if (line.bbox.x0 > edgeOf(line)) return
    if (seen.has(normalized)) return
    seen.add(normalized)
    out.push({
      word: stem,
      normalized,
      lineIndex,
      bbox: line.bbox,
      score: ratio + (opts.isKnown?.(normalized) ? 0.2 : 0),
      heightRatio: ratio,
    })
  })
  return out
}
