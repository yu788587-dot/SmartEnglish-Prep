/**
 * M39:扫描页图像 —— 压缩去 EXIF、质量门禁、内容哈希(计划 §4.1/§5)。
 *
 * 隐私硬要求:直接把 File 发出去会带 EXIF(含 GPS)。实现上必须经 Canvas
 * `drawImage → toBlob('image/jpeg')` 重编码,元数据自然剥离;压缩图只在内存
 * 生成,不落库、不进备份。
 *
 * 质量门禁是「提示重拍」而非强制拦截(计划 §5):亮度/对比度用灰度直方图统计,
 * 模糊度用拉普拉斯方差;阈值取保守值,达标即通过,不达标给原因文案。
 */

/** 压缩参数(计划 §4.1:长边 ≤2200、JPEG q=0.85) */
export const SCAN_IMAGE_MAX_LONG = 2200
export const SCAN_IMAGE_QUALITY = 0.85

export interface CompressedScanImage {
  /** 重编码后的 JPEG Blob(无 EXIF/GPS) */
  blob: Blob
  /** dataURL(直连请求的 image_url 用) */
  dataUrl: string
  width: number
  height: number
}

/** Canvas 重编码:只保留「旋转到 upright + 缩放」两步,不做去阴影/二值化(避免失真)。 */
export async function compressForVision(
  file: Blob,
  opts: { maxLong?: number; quality?: number } = {},
): Promise<CompressedScanImage> {
  const maxLong = opts.maxLong ?? SCAN_IMAGE_MAX_LONG
  const quality = opts.quality ?? SCAN_IMAGE_QUALITY
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, maxLong / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * scale))
  const h = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas unavailable')
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('toBlob failed'))),
      'image/jpeg',
      quality,
    )
  })
  // FileReader 同步转 dataURL(toDataURL 会再编码一次,体积不可控)
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('readAsDataURL failed'))
    reader.readAsDataURL(blob)
  })
  return { blob, dataUrl, width: w, height: h }
}

/** 压缩后字节的 SHA-256(hex);缓存键与「外发留痕」用。 */
export async function imageHashOf(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buf)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ————— 质量门禁(纯函数,可单测) —————

export interface PageQuality {
  ok: boolean
  /** 0–255 灰度均值(过暗 / 过曝) */
  brightness: number
  /** 灰度标准差(过低 = 平淡无字迹) */
  contrast: number
  /** 拉普拉斯方差(过低 = 失焦/抖动) */
  blur: number
  reasons: string[]
}

/** 灰度(Rec.601 近似,与 image-preprocess.toGrayscale 口径一致)。 */
export function toGrayData(data: Uint8ClampedArray): Float32Array {
  const gray = new Float32Array(data.length / 4)
  for (let i = 0; i < gray.length; i++) {
    const j = i * 4
    gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]
  }
  return gray
}

/** 拉普拉斯方差:对灰度图做 3×3 卷积 |Δ|,取方差。纸页/字迹边缘越多值越大。 */
export function laplacianVariance(gray: Float32Array, w: number, h: number): number {
  if (w < 3 || h < 3) return 0
  let sum = 0
  let sumSq = 0
  let n = 0
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w]
      sum += lap
      sumSq += lap * lap
      n++
    }
  }
  if (n === 0) return 0
  const mean = sum / n
  return sumSq / n - mean * mean
}

/** 质量评估(纯):阈值保守,只会拦「拍糊/全黑/全白」这类明显不可用页。 */
export function assessPageQuality(gray: Float32Array, w: number, h: number): PageQuality {
  let sum = 0
  let sumSq = 0
  for (let i = 0; i < gray.length; i++) {
    sum += gray[i]
    sumSq += gray[i] * gray[i]
  }
  const n = Math.max(1, gray.length)
  const brightness = sum / n
  const contrast = Math.sqrt(Math.max(0, sumSq / n - brightness * brightness))
  const blur = laplacianVariance(gray, w, h)
  const reasons: string[] = []
  if (brightness < 45) reasons.push('too-dark')
  if (brightness > 235) reasons.push('too-bright')
  if (contrast < 12) reasons.push('low-contrast')
  if (blur < 25) reasons.push('blurry')
  return { ok: reasons.length === 0, brightness, contrast, blur, reasons }
}

/** ImageData 便捷入口(浏览器侧调用)。 */
export function assessPageQualityFromImageData(image: ImageData): PageQuality {
  const gray = toGrayData(image.data)
  return assessPageQuality(gray, image.width, image.height)
}
