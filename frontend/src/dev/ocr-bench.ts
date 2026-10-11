/**
 * M27:OCR 开发期基准页（dev-only，不参与生产构建）。
 *
 * 目的:在没有真实样张的仓库里，用**确定性合成场景**衡量 OCR 准确率
 * （CER / WER / 平均置信度 / 分阶段耗时），支持改前(legacy)改后(enhanced)对照。
 *
 * 入口:dev server 下访问 `/scripts/ocr-bench.html`（vite dev 直接服务，
 * index.html 不引用本模块，vite build 不会打包）。
 * 数据:`window.__ocrBench` = { running, done, total, mode, results }。
 */

import { PSM } from 'tesseract.js'
import { DEFAULT_PREPROCESS, preprocessImageFile } from '@/utils/image-preprocess'
import { recognizePage } from '@/utils/ocr'
import { cleanOcrText } from '@/utils/ocr-postprocess'

/**
 * 模式:
 * - single(默认=产品默认):强化预处理 + 自适应去噪 + 混排语言 + 单路 + 清洗;
 * - enhanced:显式开启多路投票(?mode=enhanced),用于对照(实测净收益为负)。
 * legacy(改前)基线已单独存档(见 docs/ocr-bench-legacy.json),不再在本页可跑。
 *
 * 调试旋钮(仅开发用):
 * ?mode=single|enhanced  ?scenario=<场景名>  ?psm=3|6  ?dpi=300|(空=不下发)  ?spaces=1|0  ?matrix=1
 */
type BenchMode = 'enhanced' | 'single'

const qp = new URLSearchParams(location.search)

interface BenchScenario {
  name: string
  /** 真值行（\n 连接后作为参考文本） */
  lines: string[]
  /** 渲染一张带指定退化的页面图 */
  render: () => HTMLCanvasElement
}

interface BenchRow {
  name: string
  mode: BenchMode
  cer: number
  wer: number
  confidence: number
  preprocessMs: number
  ocrMs: number
  totalMs: number
  chars: number
  words: number
  /** 行级投票后的行数 */
  lineCount: number
  /** 识别文本(截断)便于人工核对 */
  sample: string
  /** 清洗前的原始识别文本(截断;诊断用) */
  rawSample: string
}

/* ————— 内容 ————— */

const WORDS = [
  'abandon', 'ability', 'abstract', 'academic', 'accelerate', 'access', 'accommodate',
  'accurate', 'achieve', 'acknowledge', 'acquire', 'adapt', 'adequate', 'adjacent',
  'adjust', 'advocate', 'allocate', 'alter', 'ambiguous', 'analyze', 'annual',
  'anticipate', 'apparent', 'appreciate', 'approach', 'appropriate', 'approximate',
  'arbitrary', 'assess', 'assign', 'assist', 'assume', 'attach', 'attain', 'attitude',
  'attribute', 'authority', 'available', 'avoid', 'aware',
]

const SENTENCES = [
  "The library closes at six o'clock on weekdays.",
  'She takes notes while listening to the radio.',
  'Practice with short passages and check your answers.',
  'A balanced diet improves both memory and mood.',
  'The train arrives at platform nine every morning.',
  'Writing a summary helps you remember new words.',
  'Turn off notifications during your study session.',
  'He borrowed three books about climate change.',
  'Review your mistakes before starting the next test.',
  'Small habits lead to remarkable results over time.',
  'The teacher explained the grammar rule twice.',
  'Keep a journal in English for ten minutes daily.',
]

const DENSE = [
  'Unit 3 — Lesson 12, pages 45-48',
  'Date: 2026-10-11 / Time: 09:30-11:00',
  'Model XR-500 (2024) costs $1,299.99',
  'Well-known phrases: e-mail, up-to-date, self-study',
  'Chapter 7: 25% theory, 75% practice',
  'Score: 8.5 / 9.0 (Listening: 8.0)',
  'ISBN 978-7-121-23456-7, 2nd edition',
  'Temperature range: -10°C to 35°C',
  'Call 400-800-1234 before 5 p.m.',
  'IDs: A1, B2, C3 — case-sensitive',
]

const MIXED_CN = [
  'expand 扩大',
  'accurate 精确的',
  'derive 派生',
  'context 语境',
  'objective 目标',
  'significant 重要的',
  'approach 方法',
  'efficient 高效的',
  'illustrate 说明',
  'component 组成部分',
  'strategy 策略',
  'emphasize 强调',
]

/* ————— 确定性随机 ————— */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* ————— 渲染 ————— */

const PAGE_W = 1240
const PAGE_H = 1754

interface RenderOpts {
  fontPx?: number
  lineHeight?: number
  ink?: string
  paper?: string
  rotateDeg?: number
  shadow?: 'h' | 'diag' | null
  blurPx?: number
  noise?: number
  shear?: boolean
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function renderPage(lines: string[], opts: RenderOpts = {}): HTMLCanvasElement {
  const {
    fontPx = 26,
    lineHeight = 44,
    ink = '#101010',
    paper = '#ffffff',
    rotateDeg = 0,
    shadow = null,
    blurPx = 0,
    noise = 0,
    shear = false,
  } = opts

  const base = makeCanvas(PAGE_W, PAGE_H)
  const bctx = base.getContext('2d')!
  bctx.fillStyle = paper
  bctx.fillRect(0, 0, PAGE_W, PAGE_H)
  bctx.fillStyle = ink
  bctx.font = `${fontPx}px Georgia, "Times New Roman", serif`
  bctx.textBaseline = 'top'
  const startY = 140
  lines.forEach((line, i) => {
    bctx.fillText(line, 84, startY + i * lineHeight)
  })
  if (blurPx > 0) {
    // 二次绘制实现模糊（ctx.filter 在绘制源上生效）
    const blurred = makeCanvas(PAGE_W, PAGE_H)
    const c2 = blurred.getContext('2d')!
    c2.filter = `blur(${blurPx}px)`
    c2.drawImage(base, 0, 0)
    bctx.clearRect(0, 0, PAGE_W, PAGE_H)
    bctx.fillStyle = paper
    bctx.fillRect(0, 0, PAGE_W, PAGE_H)
    bctx.drawImage(blurred, 0, 0)
  }

  const out = makeCanvas(PAGE_W, PAGE_H)
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, PAGE_W, PAGE_H)
  ctx.save()
  ctx.translate(PAGE_W / 2, PAGE_H / 2)
  ctx.rotate((rotateDeg * Math.PI) / 180)
  if (shear) ctx.transform(1, 0.018, 0.012, 1, 0, 0)
  ctx.drawImage(base, -PAGE_W / 2, -PAGE_H / 2)
  ctx.restore()

  if (shadow) {
    const grad =
      shadow === 'h'
        ? ctx.createLinearGradient(0, 0, PAGE_W, 0)
        : ctx.createLinearGradient(0, 0, PAGE_W, PAGE_H)
    grad.addColorStop(0, 'rgba(0,0,0,0.38)')
    grad.addColorStop(0.55, 'rgba(0,0,0,0.12)')
    grad.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, PAGE_W, PAGE_H)
  }

  if (noise > 0) {
    const rand = mulberry32(20261011)
    const count = Math.round(PAGE_W * PAGE_H * noise)
    for (let i = 0; i < count; i++) {
      const x = Math.floor(rand() * PAGE_W)
      const y = Math.floor(rand() * PAGE_H)
      const v = Math.floor(rand() * 120)
      ctx.fillStyle = `rgb(${v},${v},${v})`
      ctx.fillRect(x, y, 1, 1)
    }
  }
  return out
}

function canvasToBlob(canvas: HTMLCanvasElement, quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', quality)
  })
}

/* ————— 场景 ————— */

const SCENARIOS: BenchScenario[] = [
  { name: 'clean-words', lines: WORDS, render: () => renderPage(WORDS) },
  { name: 'clean-sentences', lines: SENTENCES, render: () => renderPage(SENTENCES) },
  { name: 'rot+2.5', lines: WORDS, render: () => renderPage(WORDS, { rotateDeg: 2.5 }) },
  { name: 'rot-3', lines: WORDS, render: () => renderPage(WORDS, { rotateDeg: -3 }) },
  { name: 'shadow-h', lines: SENTENCES, render: () => renderPage(SENTENCES, { shadow: 'h' }) },
  {
    name: 'shadow-diag+rot',
    lines: WORDS,
    render: () => renderPage(WORDS, { shadow: 'diag', rotateDeg: -1.8 }),
  },
  {
    name: 'lowcontrast',
    lines: WORDS,
    render: () => renderPage(WORDS, { ink: '#6e6e6e', paper: '#cfcfcf' }),
  },
  { name: 'blur', lines: WORDS, render: () => renderPage(WORDS, { blurPx: 0.8 }) },
  { name: 'noise', lines: WORDS, render: () => renderPage(WORDS, { noise: 0.004, blurPx: 0.4 }) },
  {
    name: 'smalltext',
    lines: SENTENCES,
    render: () => renderPage(SENTENCES, { fontPx: 16, lineHeight: 28 }),
  },
  { name: 'dense-num-hyphen', lines: DENSE, render: () => renderPage(DENSE, { fontPx: 24 }) },
  { name: 'mixed-cn-en', lines: MIXED_CN, render: () => renderPage(MIXED_CN) },
]

/* ————— 指标 ————— */

function levenshtein(a: string[], b: string[]): number {
  const n = a.length
  const m = b.length
  if (n === 0) return m
  if (m === 0) return n
  let prev = new Array<number>(m + 1)
  let cur = new Array<number>(m + 1)
  for (let j = 0; j <= m; j++) prev[j] = j
  for (let i = 1; i <= n; i++) {
    cur[0] = i
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    const swap = prev
    prev = cur
    cur = swap
  }
  return prev[m]
}

function normalizeForMetric(text: string): string {
  return text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n+/g, '\n').trim()
}

function computeCer(ref: string, hyp: string): number {
  const r = Array.from(normalizeForMetric(ref).replace(/\s/g, ''))
  const h = Array.from(normalizeForMetric(hyp).replace(/\s/g, ''))
  if (r.length === 0) return h.length === 0 ? 0 : 1
  return levenshtein(r, h) / r.length
}

function computeWer(ref: string, hyp: string): number {
  const r = normalizeForMetric(ref).split(/\s+/).filter(Boolean)
  const h = normalizeForMetric(hyp).split(/\s+/).filter(Boolean)
  if (r.length === 0) return h.length === 0 ? 0 : 1
  return levenshtein(r, h) / r.length
}

/* ————— 运行 ————— */

interface BenchState {
  running: boolean
  done: number
  total: number
  mode: BenchMode
  results: BenchRow[]
}

const state: BenchState = { running: false, done: 0, total: 0, mode: 'enhanced', results: [] }
;(window as unknown as { __ocrBench: BenchState }).__ocrBench = state

const statusEl = document.getElementById('status')!
const tableEl = document.getElementById('table')!
const shotsEl = document.getElementById('shots')!

function setStatus(text: string) {
  statusEl.textContent = text
}

interface RunOpts {
  mode: BenchMode
  psm?: PSM
  dpi?: string | null
  preserveSpaces?: boolean
  /** 预处理是否含中值去噪+锐化(默认 true) */
  denoise?: boolean
  /** 识别语言(默认 eng) */
  lang?: 'eng' | 'eng+chi_sim'
  /** 结果行名前缀(矩阵对比用) */
  label?: string
}

async function runScenario(opts: RunOpts, scenario: BenchScenario): Promise<BenchRow> {
  const canvas = scenario.render()
  const file = await canvasToBlob(canvas)

  const t0 = performance.now()
  const processed = await preprocessImageFile(file, {
    ...DEFAULT_PREPROCESS,
    denoise: opts.denoise !== false,
  })
  const t1 = performance.now()
  const result = await recognizePage(processed, {
    lang: opts.lang ?? 'eng+chi_sim',
    multiRoute: opts.mode === 'enhanced',
    ...(opts.psm ? { psm: opts.psm } : {}),
    ...(opts.dpi !== undefined ? { dpi: opts.dpi } : {}),
    ...(opts.preserveSpaces !== undefined ? { preserveSpaces: opts.preserveSpaces } : {}),
  })
  const t2 = performance.now()
  const text = cleanOcrText(result.text, { lang: 'eng' })

  const ref = scenario.lines.join('\n')
  return {
    name: opts.label ? `${opts.label}·${scenario.name}` : scenario.name,
    mode: opts.mode,
    cer: computeCer(ref, text),
    wer: computeWer(ref, text),
    confidence: result.confidence,
    preprocessMs: Math.round(t1 - t0),
    ocrMs: Math.round(t2 - t1),
    totalMs: Math.round(t2 - t0),
    chars: normalizeForMetric(ref).replace(/\s/g, '').length,
    words: normalizeForMetric(ref).split(/\s+/).filter(Boolean).length,
    lineCount: result.lines.length,
    sample: text.replace(/\n/g, ' | ').slice(0, 160),
    rawSample: result.text.replace(/\n/g, ' | ').slice(0, 200),
  }
}

function renderTable() {
  const rows = state.results
    .map(
      (r) =>
        `<tr><td class="name">${r.name}</td><td>${(r.cer * 100).toFixed(1)}%</td><td>${(
          r.wer * 100
        ).toFixed(1)}%</td><td>${r.confidence.toFixed(1)}</td><td>${r.preprocessMs}</td><td>${
          r.ocrMs
        }</td><td>${r.totalMs}</td></tr>`,
    )
    .join('')
  tableEl.innerHTML = `<table><thead><tr><th class="name">场景</th><th>CER</th><th>WER</th><th>置信度</th><th>预处理ms</th><th>OCR ms</th><th>总 ms</th></tr></thead><tbody>${rows}</tbody></table>`
}

/** 矩阵配置 v3:deskew 置信门限 + 锐化减半后的「语言/去噪」对照(单路,12 场景)。 */
const MATRIX: RunOpts[] = [
  { mode: 'single', psm: PSM.SINGLE_BLOCK, dpi: '300', preserveSpaces: true, denoise: true, lang: 'eng+chi_sim', label: 'E-mix-full' },
  { mode: 'single', psm: PSM.SINGLE_BLOCK, dpi: '300', preserveSpaces: true, denoise: true, lang: 'eng', label: 'F-eng-full' },
  { mode: 'single', psm: PSM.SINGLE_BLOCK, dpi: '300', preserveSpaces: true, denoise: false, lang: 'eng+chi_sim', label: 'D-mix-nodenoise' },
]

async function run(mode: BenchMode) {
  if (state.running) return
  const scenarioFilter = qp.get('scenario')
  const scenarios = scenarioFilter
    ? SCENARIOS.filter((s) => s.name === scenarioFilter)
    : SCENARIOS
  const matrix = qp.has('matrix')
  state.running = true
  state.mode = mode
  state.results = []
  state.total = matrix ? MATRIX.length * scenarios.length : scenarios.length
  state.done = 0

  // 预热：让 worker / 语言包缓存就绪（避免首场景计时含下载）
  setStatus('预热中（worker + 语言包）…')
  try {
    const warm = await canvasToBlob(renderPage(['warm up']))
    await preprocessImageFile(warm, DEFAULT_PREPROCESS)
    await recognizePage(warm)
  } catch (err) {
    setStatus(`预热失败: ${err instanceof Error ? err.message : String(err)}`)
  }

  const runList: { opts: RunOpts; scenario: BenchScenario }[] = []
  if (matrix) {
    for (const opts of MATRIX) {
      for (const scenario of scenarios) runList.push({ opts, scenario })
    }
  } else {
    const base: RunOpts = {
      mode,
      ...(qp.get('psm') ? { psm: qp.get('psm') as PSM } : {}),
      ...(qp.has('dpi') ? { dpi: (qp.get('dpi') || null) as string | null } : {}),
      ...(qp.has('spaces') ? { preserveSpaces: qp.get('spaces') === '1' } : {}),
    }
    for (const scenario of scenarios) runList.push({ opts: base, scenario })
  }

  for (const { opts, scenario } of runList) {
    setStatus(`运行 ${state.done + 1}/${state.total}：${opts.label ?? opts.mode}·${scenario.name} …`)
    try {
      const row = await runScenario(opts, scenario)
      state.results.push(row)
      state.done += 1
      renderTable()
    } catch (err) {
      state.results.push({
        name: opts.label ? `${opts.label}·${scenario.name}` : scenario.name,
        mode: opts.mode,
        cer: 1,
        wer: 1,
        confidence: 0,
        preprocessMs: 0,
        ocrMs: 0,
        totalMs: 0,
        chars: 0,
        words: 0,
        lineCount: 0,
        sample: `ERROR: ${err instanceof Error ? err.message : String(err)}`,
        rawSample: '',
      })
      state.done += 1
      renderTable()
    }
  }

  if (matrix) {
    // 每个配置的平均值汇总
    const byLabel = new Map<string, BenchRow[]>()
    for (const r of state.results) {
      const label = r.name.split('·')[0]
      const list = byLabel.get(label) ?? []
      list.push(r)
      byLabel.set(label, list)
    }
    const summary = [...byLabel.entries()]
      .map(([label, rows]) => {
        const avg = (fn: (r: BenchRow) => number) => rows.reduce((s, r) => s + fn(r), 0) / rows.length
        return `${label}: CER ${(avg((r) => r.cer) * 100).toFixed(1)}% / WER ${(
          avg((r) => r.wer) * 100
        ).toFixed(1)}% / 置信 ${avg((r) => r.confidence).toFixed(1)} / ${Math.round(
          avg((r) => r.totalMs),
        )}ms`
      })
      .join(' ｜ ')
    setStatus(`矩阵完成。${summary}`)
    state.running = false
    return
  }

  const n = state.results.length || 1
  const sum = (fn: (r: BenchRow) => number) => state.results.reduce((s, r) => s + fn(r), 0)
  setStatus(
    `完成（${mode}）。平均 CER ${((sum((r) => r.cer) / n) * 100).toFixed(1)}%，平均 WER ${(
      (sum((r) => r.wer) / n) *
      100
    ).toFixed(1)}%，平均置信度 ${(sum((r) => r.confidence) / n).toFixed(1)}，平均总耗时 ${Math.round(
      sum((r) => r.totalMs) / n,
    )}ms。`,
  )
  state.running = false

  // 附上最后一张图，供截图核对
  shotsEl.innerHTML = ''
  const last = SCENARIOS[SCENARIOS.length - 1].render()
  const img = document.createElement('img')
  img.src = last.toDataURL('image/jpeg', 0.7)
  shotsEl.appendChild(img)
}

const modeParam = qp.get('mode')
const mode: BenchMode = modeParam === 'enhanced' ? 'enhanced' : 'single'
void run(mode)