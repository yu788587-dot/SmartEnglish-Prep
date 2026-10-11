/**
 * M26:ASR 后处理(纯函数,可单测)。
 *
 * 流程:Whisper 分片输出(窗内相对时间戳)→ fillMissingTimestamps(补全时间)
 * → mergeWindowSegments(跨窗去重/裁剪)→ toCues(清洗成 ListeningCue)。
 */

import type { ListeningCue } from '@/db/types'

/** 全局时间轴上的原始段(时间已换算为全局秒,文本未清洗)。 */
export interface RawSegment {
  start: number
  end: number
  text: string
}

/** 折叠空白、清理标点前空格;不改词形(数字/日期保留模型输出形态)。 */
export function normalizeAsrText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .trim()
}

/** 纯噪声段:[BLANK_AUDIO] / (music) / ♪ / 仅标点等。 */
export function isNoiseSegment(text: string): boolean {
  const t = text.trim()
  if (!t) return true
  if (/^\[[^\]]*\]$/.test(t)) return true
  if (/^\([^)]*\)$/.test(t)) return true
  // 不含任何字母或数字(♪ ✿ —— 等)
  if (!/[\p{L}\p{N}]/u.test(t)) return true
  return false
}

interface NullableEntry {
  text: string
  start: number | null
  end: number | null
}

/**
 * 把 Whisper 窗内 chunk 换算为全局时间轴段:
 * - timestamp 为 null 的段,在前后已知边界之间按文本长度比例分配;
 * - 已知时间戳钳制到 [windowStartS, windowEndS] 且保证 end > start。
 */
export function fillMissingTimestamps(
  chunks: readonly { timestamp: [number, number] | null; text?: string }[],
  windowStartS: number,
  windowEndS: number,
): RawSegment[] {
  const entries: NullableEntry[] = chunks
    .map((c) => ({
      text: normalizeAsrText(c.text ?? ''),
      start: c.timestamp ? windowStartS + c.timestamp[0] : null,
      end: c.timestamp ? windowStartS + c.timestamp[1] : null,
    }))
    .filter((e) => e.text.length > 0)

  for (const e of entries) {
    if (e.start !== null && e.end !== null) {
      e.start = Math.max(windowStartS, Math.min(e.start, windowEndS))
      e.end = Math.max(e.start + 0.2, Math.min(e.end, windowEndS))
    }
  }

  // 为缺时间戳的连续段块分配时间
  const n = entries.length
  let i = 0
  while (i < n) {
    if (entries[i].start !== null) {
      i += 1
      continue
    }
    let j = i
    while (j < n && entries[j].start === null) j += 1
    const blockStart = i > 0 ? (entries[i - 1].end ?? windowStartS) : windowStartS
    const blockEnd = j < n ? (entries[j].start ?? windowEndS) : windowEndS
    const span = Math.max(0.2, blockEnd - blockStart)
    const totalChars = entries.slice(i, j).reduce((s, e) => s + e.text.length, 0) || 1
    let cursor = blockStart
    for (let k = i; k < j; k += 1) {
      const dur = span * (entries[k].text.length / totalChars)
      entries[k].start = cursor
      entries[k].end = cursor + dur
      cursor += dur
    }
    i = j
  }

  return entries.map((e) => ({ start: e.start ?? windowStartS, end: e.end ?? windowEndS, text: e.text }))
}

export interface AsrWindowResult {
  /** 窗起点(全局秒);窗内段已换算为全局时间 */
  startS: number
  segments: RawSegment[]
}

/**
 * 跨窗合并:
 * 1. 完全落在本窗前 overlapS 重叠区内的段 = 上一窗已覆盖,丢弃;
 * 2. 相邻重复文本去重;与上一段时间重叠的裁剪起点;
 * 3. 裁剪后不足 0.2s 的碎段丢弃。
 */
export function mergeWindowSegments(windows: readonly AsrWindowResult[], overlapS = 2): RawSegment[] {
  const kept: RawSegment[] = []
  windows.forEach((w, idx) => {
    const pieces = [...w.segments].sort((a, b) => a.start - b.start)
    for (const seg of pieces) {
      if (idx > 0 && seg.end <= w.startS + overlapS) continue
      kept.push({ ...seg })
    }
  })
  kept.sort((a, b) => a.start - b.start)

  const out: RawSegment[] = []
  for (const seg of kept) {
    const prev = out[out.length - 1]
    if (prev && seg.start < prev.end - 0.05) {
      // 与最近 3 段比较:重叠区内的重复文本通常来自上一窗末段
      const segText = normalizeAsrText(seg.text).toLowerCase()
      const isDuplicate = out
        .slice(-3)
        .some((o) => normalizeAsrText(o.text).toLowerCase() === segText)
      if (isDuplicate || seg.end <= prev.end + 0.05) continue
      seg.start = prev.end
      if (seg.end - seg.start < 0.2) continue
    }
    out.push(seg)
  }
  return out
}

/** 段 → ListeningCue:清噪声、限制到音频时长内、排序。 */
export function toCues(segments: readonly RawSegment[], durationS: number | null): ListeningCue[] {
  const cues: ListeningCue[] = []
  for (const seg of segments) {
    const text = normalizeAsrText(seg.text)
    if (isNoiseSegment(text)) continue
    let start = Math.max(0, seg.start)
    let end = Math.max(seg.end, start + 0.2)
    if (durationS !== null && durationS > 0) {
      start = Math.min(start, durationS)
      end = Math.min(end, durationS)
    }
    if (end <= start) end = start + 0.3
    cues.push({ start, end, text })
  }
  return cues.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
}