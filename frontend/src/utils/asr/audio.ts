/**
 * M26:ASR 音频工具(纯函数,可单测)。
 *
 * 运行期的 AudioContext 解码在 asr/recognize.ts 中进行;这里只做
 * 混音 / 重采样 / 切片窗口规划,不依赖浏览器 API,便于 vitest(node) 直测。
 */

/** 多声道取均值混为单声道。 */
export function mixToMono(channels: Float32Array[], length: number): Float32Array {
  if (channels.length === 0) return new Float32Array(0)
  if (channels.length === 1) return channels[0]
  const out = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    let sum = 0
    for (const ch of channels) sum += ch[i] ?? 0
    out[i] = sum / channels.length
  }
  return out
}

/**
 * 线性插值重采样。语音特征对轻度混叠不敏感,不做额外的低通滤波。
 * 目标采样率 16kHz 是 Whisper 的输入要求。
 */
export function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input
  const ratio = fromRate / toRate
  const outLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, input.length - 1)
    const frac = pos - i0
    out[i] = input[i0] * (1 - frac) + input[i1] * frac
  }
  return out
}

export interface AsrWindow {
  startS: number
  endS: number
}

/**
 * 切片窗口规划:30s 窗、2s 重叠(即步长 28s)。
 * ≤ 单窗时长时返回单窗口;空音频返回空数组。
 */
export function planWindows(durationS: number, windowS = 30, overlapS = 2): AsrWindow[] {
  if (durationS <= 0 || windowS <= 0) return []
  if (durationS <= windowS) return [{ startS: 0, endS: durationS }]
  const step = Math.max(0.1, windowS - overlapS)
  const windows: AsrWindow[] = []
  for (let start = 0; start < durationS; start += step) {
    const endS = Math.min(start + windowS, durationS)
    windows.push({ startS: start, endS })
    if (endS >= durationS) break
  }
  return windows
}