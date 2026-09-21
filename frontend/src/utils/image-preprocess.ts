/**
 * M18 扫描 OCR 导入:Canvas 预处理(去阴影 / 纠偏 / 裁边)。
 *
 * 分层:纯矩阵函数(可单测,vitest node 环境跑)+ Canvas 胶水(preprocessImageFile,
 * 依赖 DOM,不进单测)。Canvas 胶水只做「取像素 → 调纯函数 → 写回像素」,
 * 所有算法判定都在纯函数里。
 */

/** 二值图:1 = 墨迹,0 = 纸面。行主序,data[y * w + x]。 */
export interface BinImage {
  w: number
  h: number
  data: Uint8Array
}

/* ————— 纯函数(可单测) ————— */

/** RGBA → 逐像素亮度(Rec. 601 luma)。 */
export function toGrayscale(rgba: Uint8ClampedArray): Uint8ClampedArray {
  const n = rgba.length / 4
  const out = new Uint8ClampedArray(n)
  for (let i = 0; i < n; i++) {
    const j = i * 4
    out[i] = (rgba[j] * 299 + rgba[j + 1] * 587 + rgba[j + 2] * 114) / 1000
  }
  return out
}

/**
 * Otsu 全局阈值:双峰直方图取类间方差最大的分割点。
 * 返回 0–255 的阈值;t 像素 > 阈值记为墨迹候选(纸面深墨常见)。
 */
export function otsuThreshold(gray: Uint8ClampedArray): number {
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  const total = gray.length
  let sumAll = 0
  for (let t = 0; t < 256; t++) sumAll += t * hist[t]

  let wB = 0
  let sumB = 0
  let best = 0
  let bestVar = -1
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (wB === 0) continue
    const wF = total - wB
    if (wF === 0) break
    sumB += t * hist[t]
    const mB = sumB / wB
    const mF = (sumAll - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > bestVar) {
      bestVar = between
      best = t
    }
  }
  return best
}

/** 可分离盒式模糊(半径 r 的方形窗口,两次一维扫)。用于估算光照背景。 */
export function boxBlur(gray: Uint8ClampedArray, w: number, h: number, r: number): Uint8ClampedArray {
  if (r <= 0) return gray.slice()
  const tmp = new Float32Array(w * h)
  const out = new Uint8ClampedArray(w * h)
  const win = r * 2 + 1
  // 横向
  for (let y = 0; y < h; y++) {
    let acc = 0
    const row = y * w
    for (let x = -r; x <= r; x++) acc += gray[row + clamp(x, 0, w - 1)]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / win
      acc += gray[row + clamp(x + r + 1, 0, w - 1)] - gray[row + clamp(x - r, 0, w - 1)]
    }
  }
  // 纵向
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, h - 1) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / win
      acc += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x]
    }
  }
  return out
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * 去阴影核心:原图 ÷ 光照背景,再按 2%–98% 分位拉伸对比度。
 * 阴影是乘性光照,除法能把它压平;分位拉伸恢复纸面对比。
 */
export function divideByBackground(gray: Uint8ClampedArray, bg: Uint8ClampedArray): Uint8ClampedArray {
  const n = gray.length
  const ratio = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    ratio[i] = bg[i] > 8 ? gray[i] / bg[i] : gray[i] / 8 // 背景过暗时防除零爆炸
  }
  // 分位拉伸
  const sorted = Float32Array.from(ratio).sort()
  const lo = sorted[Math.floor(n * 0.02)] ?? 0
  const hi = sorted[Math.min(n - 1, Math.floor(n * 0.98))] ?? 1
  const span = Math.max(hi - lo, 0.05)
  const out = new Uint8ClampedArray(n)
  for (let i = 0; i < n; i++) {
    out[i] = ((ratio[i] - lo) / span) * 255
  }
  return out
}

/** 灰度 → 二值图(阈值法,默认 Otsu);暗 = 墨迹 = 1(<= 阈值)。 */
export function binarize(gray: Uint8ClampedArray, w: number, h: number, threshold?: number): BinImage {
  const t = threshold ?? otsuThreshold(gray)
  const data = new Uint8Array(w * h)
  for (let i = 0; i < gray.length; i++) data[i] = gray[i] <= t ? 1 : 0
  return { w, h, data }
}

/** 最近邻下采样(降采样加速纠偏/裁边估计)。 */
export function downsampleBin(img: BinImage, targetW: number): BinImage {
  if (img.w <= targetW) return img
  const scale = img.w / targetW
  const targetH = Math.max(1, Math.round(img.h / scale))
  const data = new Uint8Array(targetW * targetH)
  for (let y = 0; y < targetH; y++) {
    const sy0 = Math.floor(y * scale)
    const sy1 = Math.min(img.h, Math.max(sy0 + 1, Math.floor((y + 1) * scale)))
    for (let x = 0; x < targetW; x++) {
      const sx0 = Math.floor(x * scale)
      const sx1 = Math.min(img.w, Math.max(sx0 + 1, Math.floor((x + 1) * scale)))
      let ink = 0
      let count = 0
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          ink += img.data[sy * img.w + sx]
          count++
        }
      }
      // 任一像素是墨迹即视为墨迹(保守,防止细笔画在降采样中消失)
      data[y * targetW + x] = ink > 0 ? 1 : 0
    }
  }
  return { w: targetW, h: targetH, data }
}

/** 行/列墨迹密度剖面(0–1),供裁边与纠偏用。 */
export function rowInkProfile(img: BinImage): number[] {
  const profile = new Array<number>(img.h).fill(0)
  for (let y = 0; y < img.h; y++) {
    let ink = 0
    for (let x = 0; x < img.w; x++) ink += img.data[y * img.w + x]
    profile[y] = ink / img.w
  }
  return profile
}

export function colInkProfile(img: BinImage): number[] {
  const profile = new Array<number>(img.w).fill(0)
  for (let x = 0; x < img.w; x++) {
    let ink = 0
    for (let y = 0; y < img.h; y++) ink += img.data[y * img.w + x]
    profile[x] = ink / img.h
  }
  return profile
}

export interface BBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/**
 * 内容包围盒(自动裁边):忽略墨迹密度低于 threshold 的空白行/列,
 * 留 margin 像素边距。整页空白返回 null(不裁)。
 */
export function contentBBox(img: BinImage, threshold = 0.005, margin = 8): BBox | null {
  const rows = rowInkProfile(img)
  const cols = colInkProfile(img)
  const rowHit = rows.map((v) => v > threshold)
  const colHit = cols.map((v) => v > threshold)
  const y0 = rowHit.indexOf(true)
  const y1 = rowHit.lastIndexOf(true)
  const x0 = colHit.indexOf(true)
  const x1 = colHit.lastIndexOf(true)
  if (y0 < 0 || x0 < 0) return null
  return {
    x0: Math.max(0, x0 - margin),
    y0: Math.max(0, y0 - margin),
    x1: Math.min(img.w - 1, x1 + margin),
    y1: Math.min(img.h - 1, y1 + margin),
  }
}

/**
 * 纠偏角度估计:对候选角度做行剪切投影,取投影剖面方差最大者。
 * 文字行与水平对齐时,行投影剖面波动最大;页面倾斜时波动被抹平。
 *
 * @param maxAngle 最大候选角度(度)
 * @param step 候选角度步长(度)
 * @returns 估计的页面倾斜角度(度,正值 = 顺时针倾斜)
 */
export function estimateSkew(img: BinImage, maxAngle = 6, step = 0.5): number {
  let bestAngle = 0
  let bestVar = -1
  for (let deg = -maxAngle; deg <= maxAngle + 1e-9; deg += step) {
    const v = shearedRowProfileVariance(img, deg)
    if (v > bestVar) {
      bestVar = v
      bestAngle = deg
    }
  }
  return bestAngle
}

/**
 * 把每个墨迹像素按旋转后的行坐标 y' = y − x·tan(θ) 分箱,返回行剖面方差。
 * 文字行与水平对齐时行剖面有最尖锐的峰,方差最大。
 */
function shearedRowProfileVariance(img: BinImage, deg: number): number {
  const tan = Math.tan((deg * Math.PI) / 180)
  const shift = Math.ceil(Math.abs(img.w * tan))
  const profile = new Float64Array(img.h + shift + 1)
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (!img.data[y * img.w + x]) continue
      const bin = Math.round(y - x * tan) + shift
      profile[bin] += 1
    }
  }
  return variance(profile)
}

function variance(a: Float64Array | number[]): number {
  const n = a.length
  if (n === 0) return 0
  let mean = 0
  for (let i = 0; i < n; i++) mean += a[i]
  mean /= n
  let v = 0
  for (let i = 0; i < n; i++) {
    const d = a[i] - mean
    v += d * d
  }
  return v / n
}

/* ————— Canvas 胶水(依赖 DOM,不进单测) ————— */

export interface PreprocessOptions {
  /** 去阴影(除法 + 分位拉伸) */
  shadow: boolean
  /** 纠偏(投影方差估角 + canvas 旋转) */
  deskew: boolean
  /** 自动裁边(内容包围盒) */
  crop: boolean
}

export const DEFAULT_PREPROCESS: PreprocessOptions = {
  shadow: true,
  deskew: true,
  crop: true,
}

/** 长边上限:OCR 精度与内存的平衡点。 */
const MAX_DIM = 1800

async function loadBitmap(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file)
    } catch {
      // fall through to <img>
    }
  }
  const url = URL.createObjectURL(file)
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('image decode failed'))
      img.src = url
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function drawToCanvas(src: ImageBitmap | HTMLImageElement, maxDim: number): HTMLCanvasElement {
  const natW = (src as ImageBitmap).width
  const natH = (src as ImageBitmap).height
  const scale = Math.min(1, maxDim / Math.max(natW, natH))
  const w = Math.max(1, Math.round(natW * scale))
  const h = Math.max(1, Math.round(natH * scale))
  const canvas = makeCanvas(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(src as CanvasImageSource, 0, 0, w, h)
  return canvas
}

/**
 * 预处理管线:缩放 → 去阴影 → 纠偏 → 裁边 → JPEG Blob。
 * 每步开关独立;全关时仅做缩放。失败时抛错由调用方提示。
 */
export async function preprocessImageFile(file: Blob, opts: PreprocessOptions = DEFAULT_PREPROCESS): Promise<Blob> {
  const src = await loadBitmap(file)
  let canvas = drawToCanvas(src, MAX_DIM)
  if ('close' in src && typeof src.close === 'function') src.close()

  let ctx = canvas.getContext('2d', { willReadFrequently: true })!

  // 1) 去阴影
  if (opts.shadow) {
    const { width: w, height: h } = canvas
    const img = ctx.getImageData(0, 0, w, h)
    const gray = toGrayscale(img.data)
    const bg = boxBlur(gray, w, h, Math.max(8, Math.round(Math.max(w, h) / 16)))
    const flat = divideByBackground(gray, bg)
    for (let i = 0; i < flat.length; i++) {
      const j = i * 4
      img.data[j] = flat[i]
      img.data[j + 1] = flat[i]
      img.data[j + 2] = flat[i]
    }
    ctx.putImageData(img, 0, 0)
  }

  // 2) 纠偏:降采样估角 → 整页旋转(estimateSkew 正值 = 内容顺时针倾斜,
  //    需反向旋转才能摆平)
  if (opts.deskew) {
    const { width: w, height: h } = canvas
    const img = ctx.getImageData(0, 0, w, h)
    const bin = downsampleBin(binarize(toGrayscale(img.data), w, h), 400)
    const angle = estimateSkew(bin)
    if (Math.abs(angle) >= 0.3) {
      const rad = (angle * Math.PI) / 180
      const cos = Math.abs(Math.cos(rad))
      const sin = Math.abs(Math.sin(rad))
      const nw = Math.round(w * cos + h * sin)
      const nh = Math.round(w * sin + h * cos)
      const rotated = makeCanvas(nw, nh)
      const rctx = rotated.getContext('2d', { willReadFrequently: true })!
      rctx.fillStyle = '#ffffff'
      rctx.fillRect(0, 0, nw, nh)
      rctx.translate(nw / 2, nh / 2)
      rctx.rotate(-rad)
      rctx.drawImage(canvas, -w / 2, -h / 2)
      canvas = rotated
      ctx = rctx
    }
  }

  // 3) 裁边:内容包围盒
  if (opts.crop) {
    const { width: w, height: h } = canvas
    const img = ctx.getImageData(0, 0, w, h)
    const bin = downsampleBin(binarize(toGrayscale(img.data), w, h), 400)
    const bbox = contentBBox(bin, 0.005, 8)
    if (bbox) {
      // bbox 在降采样坐标系,映射回原尺寸
      const sx = w / bin.w
      const sy = h / bin.h
      const x0 = Math.max(0, Math.floor(bbox.x0 * sx))
      const y0 = Math.max(0, Math.floor(bbox.y0 * sy))
      const cw = Math.min(w - x0, Math.ceil((bbox.x1 - bbox.x0 + 1) * sx))
      const ch = Math.min(h - y0, Math.ceil((bbox.y1 - bbox.y0 + 1) * sy))
      if (cw > 32 && ch > 32 && (cw < w || ch < h)) {
        const cropped = makeCanvas(cw, ch)
        cropped.getContext('2d')!.drawImage(canvas, x0, y0, cw, ch, 0, 0, cw, ch)
        canvas = cropped
        ctx = canvas.getContext('2d', { willReadFrequently: true })!
      }
    }
  }

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('canvas toBlob failed'))),
      'image/jpeg',
      0.9,
    )
  })
}
