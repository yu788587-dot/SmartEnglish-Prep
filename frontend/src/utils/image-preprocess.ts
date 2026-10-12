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
 *
 * M31 退化保护:去墨背景(estimateBackground)把纸面压得极干净时,比值几乎全部
 * 落在纸面尖峰 1.000 上;若墨迹占比 < 2%,2% 分位也会落进尖峰 → lo≈hi →
 * span 钳到 0.05 后整页纸面被压成近黑(实测 clean-words CER 92.5%、
 * shadow-diag+rot 225% 的根因)。此时改用「纸面以下 0.5 即达黑点」假定动态范围,
 * 保证纸面仍映射为白。
 */
export function divideByBackground(gray: Uint8ClampedArray, bg: Uint8ClampedArray): Uint8ClampedArray {
  const n = gray.length
  const ratio = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    ratio[i] = bg[i] > 8 ? gray[i] / bg[i] : gray[i] / 8 // 背景过暗时防除零爆炸
  }
  // 分位拉伸(含退化保护)
  const sorted = Float32Array.from(ratio).sort()
  const loP = sorted[Math.floor(n * 0.02)] ?? 0
  const hi = sorted[Math.min(n - 1, Math.floor(n * 0.98))] ?? 1
  const lo = hi - loP < 0.05 ? hi - 0.5 : loP
  const span = Math.max(hi - lo, 0.05)
  const out = new Uint8ClampedArray(n)
  for (let i = 0; i < n; i++) {
    out[i] = ((ratio[i] - lo) / span) * 255
  }
  return out
}

/** 可分离灰度最大值滤波(膨胀):方形窗口最大值 = 先横后纵两趟一维最大值。 */
export function maxFilterGray(gray: Uint8ClampedArray, w: number, h: number, r: number): Uint8ClampedArray {
  if (r <= 0) return gray.slice()
  const tmp = new Uint8ClampedArray(w * h)
  const out = new Uint8ClampedArray(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = 0
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w - 1, x + r)
      for (let xx = x0; xx <= x1; xx++) {
        const v = gray[y * w + xx]
        if (v > m) m = v
      }
      tmp[y * w + x] = m
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let m = 0
      const y0 = Math.max(0, y - r)
      const y1 = Math.min(h - 1, y + r)
      for (let yy = y0; yy <= y1; yy++) {
        const v = tmp[yy * w + x]
        if (v > m) m = v
      }
      out[y * w + x] = m
    }
  }
  return out
}

/**
 * M31:光照背景估计(去阴影用的分母图)。
 * 旧版纯 boxBlur 会把墨迹混进背景 → 字周围背景偏暗 → 除法在字周过曝成光晕;
 * 改为「降采样 4× → 最大值滤波(膨胀掉深色墨迹,只留光照)→ 盒式模糊 → 双线性上采样」。
 */
export function estimateBackground(gray: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const sw = Math.max(8, Math.round(w / 4))
  const sh = Math.max(8, Math.round(h / 4))
  const xs = w / sw
  const ys = h / sh
  const small = new Uint8ClampedArray(sw * sh)
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor(y * ys)
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * ys))
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor(x * xs)
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * xs))
      let sum = 0
      let n = 0
      for (let yy = y0; yy < y1 && yy < h; yy++) {
        for (let xx = x0; xx < x1 && xx < w; xx++) {
          sum += gray[yy * w + xx]
          n += 1
        }
      }
      small[y * sw + x] = n > 0 ? sum / n : 255
    }
  }
  // 窗口半径 3(小图)≈ 全分辨率 12px,大于任何笔画宽度;再模糊平滑光照
  const dilated = maxFilterGray(small, sw, sh, 3)
  const r = Math.max(4, Math.round(Math.max(sw, sh) / 16))
  const smoothed = boxBlur(dilated, sw, sh, r)
  // 双线性上采样
  const out = new Uint8ClampedArray(w * h)
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) / ys - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(sh - 1, y0 + 1)
    const wy = fy - y0
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) / xs - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(sw - 1, x0 + 1)
      const wx = fx - x0
      const top = smoothed[y0 * sw + x0] * (1 - wx) + smoothed[y0 * sw + x1] * wx
      const bottom = smoothed[y1 * sw + x0] * (1 - wx) + smoothed[y1 * sw + x1] * wx
      out[y * w + x] = top * (1 - wy) + bottom * wy
    }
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
 * M27:增加「置信门限」——最优角度的剖面方差必须显著高于 0°(默认 1.15×),
 * 否则返回 0°(宁可不转,也不要把低对比/纹理噪声误判成倾斜而毁掉版式)。
 *
 * @param maxAngle 最大候选角度(度)
 * @param step 候选角度步长(度)
 * @param minGain 最优方差相对 0° 的最小增益倍数
 * @returns 估计的页面倾斜角度(度,正值 = 顺时针倾斜)
 */
export function estimateSkew(
  img: BinImage,
  maxAngle = 6,
  step = 0.5,
  minGain = 1.15,
): number {
  let bestAngle = 0
  let bestVar = -1
  for (let deg = -maxAngle; deg <= maxAngle + 1e-9; deg += step) {
    const v = shearedRowProfileVariance(img, deg)
    if (v > bestVar) {
      bestVar = v
      bestAngle = deg
    }
  }
  const zeroVar = shearedRowProfileVariance(img, 0)
  if (bestAngle === 0 || bestVar < zeroVar * minGain) return 0
  // 行结构判据:墨迹应高度集中在少数「行峰」里(行峰墨迹占比 ≥35%);
  // 均匀墨面/纹理噪声没有峰,即使方差最高的角度也不足为凭 → 返回 0(不旋转)。
  const prof = shearedRowProfile(img, bestAngle)
  let total = 0
  for (const c of prof) total += c
  if (total === 0) return 0
  const peakThreshold = (total / prof.length) * 3
  let peakInk = 0
  for (const c of prof) if (c >= peakThreshold) peakInk += c
  if (peakInk / total < 0.35) return 0
  return bestAngle
}

/**
 * 把每个墨迹像素按旋转后的行坐标 y' = y − x·tan(θ) 分箱,返回行剖面。
 * 文字行与水平对齐时行剖面有最尖锐的峰,方差最大。
 */
function shearedRowProfile(img: BinImage, deg: number): Float64Array {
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
  return profile
}

function shearedRowProfileVariance(img: BinImage, deg: number): number {
  return variance(shearedRowProfile(img, deg))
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

/* ————— M27:预处理强化(纯函数,可单测) ————— */

/** 3×3 中值滤波(去椒盐噪点、保边)。 */
export function median3(gray: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(gray.length)
  const win = new Uint8Array(9)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let k = 0
      for (let dy = -1; dy <= 1; dy++) {
        const yy = clamp(y + dy, 0, h - 1)
        for (let dx = -1; dx <= 1; dx++) {
          win[k++] = gray[yy * w + clamp(x + dx, 0, w - 1)]
        }
      }
      // 9 元素插入排序取中值
      for (let i = 1; i < 9; i++) {
        const v = win[i]
        let j = i - 1
        while (j >= 0 && win[j] > v) {
          win[j + 1] = win[j]
          j--
        }
        win[j + 1] = v
      }
      out[y * w + x] = win[4]
    }
  }
  return out
}

/** 轻度锐化(unsharp):out = g + amount·(g − 四邻均值)。 */
export function sharpen3(
  gray: Uint8ClampedArray,
  w: number,
  h: number,
  amount = 0.5,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(gray.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = gray[y * w + x]
      const blur =
        (gray[clamp(y - 1, 0, h - 1) * w + x] +
          gray[clamp(y + 1, 0, h - 1) * w + x] +
          gray[y * w + clamp(x - 1, 0, w - 1)] +
          gray[y * w + clamp(x + 1, 0, w - 1)]) /
        4
      out[y * w + x] = c + amount * (c - blur)
    }
  }
  return out
}

/**
 * 噪点水平估计:抽样统计「孤立脉冲点」(椒盐噪点)占比。
 * 判据:与 3×3 中值差异 > 72(明显离群)且 8 邻域中 ≥6 个像素与中心差异 ≥ 50
 * (即四周几乎全是另一层灰度);笔画边缘会有多个同色邻居,不计入。
 * M27 旧口径(仅看中值差异)把笔画边缘/字尖也算作噪点(干净页 0.24%–0.45%、
 * 椒盐页仅 0.59%,不可分离)→ 门控从未触发;M31 加孤立性判据后可稳定分离。
 */
export function estimateNoiseLevel(gray: Uint8ClampedArray, w: number, h: number): number {
  const win = new Uint8Array(9)
  let sampled = 0
  let specks = 0
  for (let y = 1; y < h - 1; y += 3) {
    for (let x = 1; x < w - 1; x += 3) {
      let k = 0
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        for (let dx = -1; dx <= 1; dx++) win[k++] = gray[yy * w + (x + dx)]
      }
      const center = win[4]
      const copy = Array.from(win).sort((a, b) => a - b)
      const med = copy[4]
      sampled += 1
      if (Math.abs(center - med) <= 72) continue
      // 孤立性:8 邻域中至少 6 个与中心差异 ≥ 50(斑点四周是纸面)
      let far = 0
      for (let i = 0; i < 9; i++) {
        if (i === 4) continue
        if (Math.abs(win[i] - center) >= 50) far += 1
      }
      if (far >= 6) specks += 1
    }
  }
  return sampled === 0 ? 0 : specks / sampled
}

/** 对比度分位拉伸(默认 2%–98%),把纸面/墨迹拉满动态范围。 */
export function contrastStretch(
  gray: Uint8ClampedArray,
  loPct = 0.02,
  hiPct = 0.98,
): Uint8ClampedArray {
  const n = gray.length
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < n; i++) hist[gray[i]]++
  let acc = 0
  let lo = 0
  let hi = 255
  const loTarget = n * loPct
  const hiTarget = n * hiPct
  for (let t = 0; t < 256; t++) {
    acc += hist[t]
    if (acc >= loTarget) {
      lo = t
      break
    }
  }
  acc = 0
  for (let t = 0; t < 256; t++) {
    acc += hist[t]
    if (acc >= hiTarget) {
      hi = t
      break
    }
  }
  const span = Math.max(hi - lo, 1)
  const out = new Uint8ClampedArray(n)
  for (let i = 0; i < n; i++) out[i] = ((gray[i] - lo) / span) * 255
  return out
}

function integralImages(
  gray: Uint8ClampedArray,
  w: number,
  h: number,
): { sum: Float64Array; sq: Float64Array } {
  const sum = new Float64Array((w + 1) * (h + 1))
  const sq = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let rowSum = 0
    let rowSq = 0
    for (let x = 0; x < w; x++) {
      const v = gray[y * w + x]
      rowSum += v
      rowSq += v * v
      sum[(y + 1) * (w + 1) + (x + 1)] = sum[y * (w + 1) + (x + 1)] + rowSum
      sq[(y + 1) * (w + 1) + (x + 1)] = sq[y * (w + 1) + (x + 1)] + rowSq
    }
  }
  return { sum, sq }
}

function rectSum(integral: Float64Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  const W = w + 1
  return (
    integral[(y1 + 1) * W + (x1 + 1)] -
    integral[y0 * W + (x1 + 1)] -
    integral[(y1 + 1) * W + x0] +
    integral[y0 * W + x0]
  )
}

/**
 * Sauvola 自适应二值化:局部均值与标准差决定阈值,对阴影/低对比文档鲁棒。
 * k 越大越保守(更少像素被判定为墨迹)。
 */
export function sauvolaBinarize(
  gray: Uint8ClampedArray,
  w: number,
  h: number,
  opts: { window?: number; k?: number } = {},
): BinImage {
  const raw = opts.window ?? Math.round(Math.min(w, h) / 24)
  const win = Math.max(9, raw % 2 === 0 ? raw + 1 : raw)
  const k = opts.k ?? 0.34
  const R = 128
  const { sum, sq } = integralImages(gray, w, h)
  const r = Math.floor(win / 2)
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r)
    const y1 = Math.min(h - 1, y + r)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w - 1, x + r)
      const area = (x1 - x0 + 1) * (y1 - y0 + 1)
      const m = rectSum(sum, w, x0, y0, x1, y1) / area
      const varianceLocal = Math.max(0, rectSum(sq, w, x0, y0, x1, y1) / area - m * m)
      const std = Math.sqrt(varianceLocal)
      const t = m * (1 + k * (std / R - 1))
      data[y * w + x] = gray[y * w + x] <= t ? 1 : 0
    }
  }
  return { w, h, data }
}

/**
 * 尺度归一:短边目标 ≥ minShort;长边超 maxLong 收缩;放大时受 hardLong 约束。
 * 返回相对原始尺寸的缩放系数(1 = 不变)。
 */
export function normalizeScale(
  w: number,
  h: number,
  minShort = 1000,
  maxLong = 1800,
  hardLong = 2200,
): number {
  const short = Math.min(w, h)
  const long = Math.max(w, h)
  let scale = 1
  if (long > maxLong) scale = maxLong / long
  const shortAfter = short * scale
  if (shortAfter < minShort) {
    scale = Math.min(scale * (minShort / shortAfter), hardLong / long)
  }
  return Math.round(scale * 1000) / 1000
}

/* ————— Canvas 胶水(依赖 DOM,不进单测) ————— */

export interface PreprocessOptions {
  /** 去阴影(除法 + 分位拉伸) */
  shadow: boolean
  /** 纠偏(投影方差估角 + canvas 旋转) */
  deskew: boolean
  /** 自动裁边(内容包围盒,按短边 3% 留白) */
  crop: boolean
  /** 高噪点图的中值去噪(M27;默认开,但只在噪点水平超阈值时生效) */
  denoise?: boolean
}

export const DEFAULT_PREPROCESS: PreprocessOptions = {
  shadow: true,
  deskew: true,
  crop: true,
}

/** 长边上限:OCR 精度与内存的平衡点(M27:短边再归一到 ≥1000,见 normalizeScale)。 */
const MAX_DIM = 1800
/** 放大型归一化的长边硬上限(防内存爆)。 */
const HARD_LONG = 2200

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

function drawToCanvas(src: ImageBitmap | HTMLImageElement, scale: number): HTMLCanvasElement {
  const natW = (src as ImageBitmap).width
  const natH = (src as ImageBitmap).height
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
 * 预处理管线:尺度归一(短边 ≥1000 / 长边 ≤1800) → 去阴影 → 去噪/锐化
 * → 纠偏 → 按短边 3% 留白裁边 → JPEG Blob。
 * 每步开关独立(shadow / deskew / crop;denoise 默认开)。失败时抛错由调用方提示。
 */
export async function preprocessImageFile(file: Blob, opts: PreprocessOptions = DEFAULT_PREPROCESS): Promise<Blob> {
  const src = await loadBitmap(file)
  const natW = (src as ImageBitmap).width
  const natH = (src as ImageBitmap).height
  let canvas = drawToCanvas(src, normalizeScale(natW, natH, 1000, MAX_DIM, HARD_LONG))
  if ('close' in src && typeof src.close === 'function') src.close()

  let ctx = canvas.getContext('2d', { willReadFrequently: true })!

  // 1) 去阴影(M31:背景估计改为「最大值滤波膨胀去墨 + 模糊」,消除字周光晕)
  if (opts.shadow) {
    const { width: w, height: h } = canvas
    const img = ctx.getImageData(0, 0, w, h)
    const gray = toGrayscale(img.data)
    const bg = estimateBackground(gray, w, h)
    const flat = divideByBackground(gray, bg)
    for (let i = 0; i < flat.length; i++) {
      const j = i * 4
      img.data[j] = flat[i]
      img.data[j + 1] = flat[i]
      img.data[j + 2] = flat[i]
    }
    ctx.putImageData(img, 0, 0)
  }

  // 1.5) M27/M31:仅「高噪点(孤立椒盐脉冲)图」才做中值去噪(其余不动,保住笔画)。
  //     M27 门控口径过宽(把笔画边缘算作噪点 0.2–0.45%,而椒盐页仅 0.59%)→ 从未触发;
  //     M31 用「孤立性」判据后干净页 ≈ 0、椒盐页 ≈ 0.3–0.6%,阈值放到 0.2%。
  //     实测:锐化会把模糊/JPEG 图的振铃放大到伤识别(blur 场景 CER 19.8%→60.7%),
  //    因此默认不锐化(sharpen3 保留为可选工具)。
  if (opts.denoise !== false) {
    const { width: w, height: h } = canvas
    const img = ctx.getImageData(0, 0, w, h)
    const gray = toGrayscale(img.data)
    const noise = estimateNoiseLevel(gray, w, h)
    if (noise > 0.002) {
      const denoised = median3(gray, w, h)
      for (let i = 0; i < denoised.length; i++) {
        const j = i * 4
        img.data[j] = denoised[i]
        img.data[j + 1] = denoised[i]
        img.data[j + 2] = denoised[i]
      }
      ctx.putImageData(img, 0, 0)
    }
  }

  // 2) 纠偏:降采样估角 → 整页旋转(estimateSkew 正值 = 内容顺时针倾斜,
  //    需反向旋转才能摆平)
  //    M27:掩膜改用「对比度拉伸 + Sauvola」,并提高角度门限(0.5° + 1.15× 增益),
  //    避免低对比/噪声图被误判出倾角而毁掉版式。
  if (opts.deskew) {
    const { width: w, height: h } = canvas
    const img = ctx.getImageData(0, 0, w, h)
    const stretched = contrastStretch(toGrayscale(img.data))
    const mask = sauvolaBinarize(stretched, w, h)
    const bin = downsampleBin(mask, 400)
    const angle = estimateSkew(bin, 8, 0.25)
    if (Math.abs(angle) >= 0.5) {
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
    // M27:裁边留白改为按短边长度的 3%(2%–4% 区间)
    const relMargin = Math.max(2, Math.round(Math.min(bin.w, bin.h) * 0.03))
    const bbox = contentBBox(bin, 0.005, relMargin)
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

  return canvasToJpeg(canvas)
}

/* ————— M27:OCR 多路变体 ————— */

export interface OcrVariant {
  kind: 'enhanced' | 'binarized' | 'upscaled'
  blob: Blob
  /** 相对主图的几何缩放(投票时把该路 bbox 映射回主图坐标) */
  scale: number
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality = 0.9): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('canvas toBlob failed'))),
      'image/jpeg',
      quality,
    )
  })
}

/**
 * 主图 → 送 OCR 的多路变体:
 * - enhanced:预处理后的主图本身;
 * - binarized:自适应二值化版(阴影/低对比兜底);
 * - upscaled:2× 放大版(小字兜底;放大不足 1.25× 时省略)。
 */
export async function makeOcrVariants(
  primary: Blob,
  opts?: { maxLong?: number },
): Promise<OcrVariant[]> {
  const maxLong = opts?.maxLong ?? 3000
  const src = await loadBitmap(primary)
  const w = (src as ImageBitmap).width
  const h = (src as ImageBitmap).height
  const canvas = drawToCanvas(src, 1)
  if ('close' in src && typeof src.close === 'function') src.close()
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const gray = toGrayscale(ctx.getImageData(0, 0, w, h).data)

  const variants: OcrVariant[] = [{ kind: 'enhanced', blob: primary, scale: 1 }]

  const bin = sauvolaBinarize(gray, w, h)
  const binCanvas = makeCanvas(w, h)
  const bctx = binCanvas.getContext('2d')!
  const bimg = bctx.createImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    const v = bin.data[i] ? 0 : 255
    const j = i * 4
    bimg.data[j] = v
    bimg.data[j + 1] = v
    bimg.data[j + 2] = v
    bimg.data[j + 3] = 255
  }
  bctx.putImageData(bimg, 0, 0)
  variants.push({ kind: 'binarized', blob: await canvasToJpeg(binCanvas), scale: 1 })

  const upScale = Math.min(2, maxLong / Math.max(w, h))
  if (upScale >= 1.25) {
    const up = makeCanvas(Math.round(w * upScale), Math.round(h * upScale))
    const uctx = up.getContext('2d')!
    uctx.imageSmoothingEnabled = true
    uctx.imageSmoothingQuality = 'high'
    uctx.fillStyle = '#ffffff'
    uctx.fillRect(0, 0, up.width, up.height)
    uctx.drawImage(canvas, 0, 0, up.width, up.height)
    variants.push({ kind: 'upscaled', blob: await canvasToJpeg(up), scale: upScale })
  }
  return variants
}
