/**
 * 逐词时间窗估算:M17 听力沉浸字幕。
 *
 * SRT 通常只有句级时间码;要实现卡拉 OK 式逐词高亮,需在句内按词长比例
 * 分配时间窗。这不是真正的 ASR 对齐,UI 应标注「按句长估算」。
 *
 * 估算逻辑:句总时长 × (词字符数 / 句总字符数) = 该词的时长窗口。
 * 标点不参与拆词(按空白拆),且对 CJK 字符逐字分配——
 * 中文字幕每个字等宽分配,英文按单词长度比例分配。
 */

export interface WordTiming {
  /** 词或字原文 */
  word: string
  /** 起始秒 */
  start: number
  /** 结束秒 */
  end: number
}

export interface TimingCue {
  start: number | null
  end: number | null
  text: string
}

/**
 * 纯文本是否有 CJK 字符(中日韩统一表意文字)。
 * 有 CJK 时按字拆分,否则按空白拆词。
 */
function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text)
}

/**
 * 将字幕文本拆为词/字单元,用于时间分配。
 * - CJK 文本:逐字拆分(每个字一个单元)
 * - 拉丁文本:按空白拆词,并剥离首尾标点
 */
export function splitTokens(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (hasCjk(trimmed)) {
    // 逐字,跳过空白与标点
    return Array.from(trimmed).filter((ch) => /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\w]/.test(ch))
  }
  return trimmed
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map((w) => w.replace(/^[^\w]+|[^\w]+$/g, '')) // 剥离首尾标点
    .filter((w) => w.length > 0)
}

/**
 * 按词/字长度比例估算每个单元的起止时间。
 *
 * @returns 词时间窗数组;若 start 或 end 为 null、时长 <= 0、文本为空则返回 null
 */
export function estimateWordTimings(cue: TimingCue): WordTiming[] | null {
  if (cue.start === null || cue.end === null) return null
  const duration = cue.end - cue.start
  if (duration <= 0) return null

  const tokens = splitTokens(cue.text)
  if (tokens.length === 0) return null

  const totalChars = tokens.reduce((sum, w) => sum + w.length, 0)
  if (totalChars === 0) return null

  let elapsed = cue.start
  return tokens.map((word) => {
    const proportion = word.length / totalChars
    const wordDuration = duration * proportion
    const timing: WordTiming = { word, start: elapsed, end: elapsed + wordDuration }
    elapsed += wordDuration
    return timing
  })
}

/**
 * 在给定时间点,返回已高亮的词数(0 到 timings.length)。
 * 用于卡拉 OK 式逐词高亮。
 */
export function activeWordCount(timings: WordTiming[], time: number): number {
  let count = 0
  for (const t of timings) {
    if (time >= t.start) count++
    else break
  }
  return count
}
