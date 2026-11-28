/**
 * M39.1 Spike:真实样张 → 压缩图 → 多模态 JSON → 词头召回(计划 §10 M39.1)。
 *
 * 不上 UI、不写库;与 App 线上链路同源的只有三样——解析指令(SCAN_PAGE_SYSTEM_PROMPT)、
 * 响应 Schema(scanPageSchema)与清洗(normalizePageEntries),全部从
 * src/schemas/scan-vision 导入(不导入 api/ 模块,避免拉进 Dexie)。
 *
 * 环境变量(凭据不进仓库、不落日志):
 *   SEP_VISION_BASE_URL  如 https://api.moonshot.cn/v1(OpenAI 兼容)
 *   SEP_VISION_API_KEY   sk-...
 *   SEP_VISION_MODEL     多模态模型名(必须支持图片输入)
 *
 * 用法:
 *   npx vite-node scripts/scan-vision-spike.ts
 *   npx vite-node scripts/scan-vision-spike.ts -- --names=IMG20250326012354.jpg
 *   npx vite-node scripts/scan-vision-spike.ts -- --maxLong=2200 --quality=0.85
 *
 * 真值:scripts/truth/<name>.json(人工标注,6 页 64 词头)。
 * 产物:--out 目录下的 per-page JSON + _spike.json 汇总(召回/精确率/完整率/污染)。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import {
  SCAN_PAGE_SYSTEM_PROMPT,
  normalizePageEntries,
  scanPageSchema,
  type ScanEntry,
} from '../src/schemas/scan-vision'

const SRC_DIR = 'D:/AIcode/program/3/单词扫描样本实例'
const TRUTH_DIR = fileURLToPath(new URL('./truth', import.meta.url))
const OUT_DIR = process.env.SEP_VISION_OUT ?? 'D:/AIcode/program/3/.probe/vision-spike'

const DEFAULT_PAGES = [
  'IMG20250326012354.jpg',
  'IMG20250326012440.jpg',
  'IMG20250326012450.jpg',
  'IMG20250326012502.jpg',
  'IMG20250401072626.jpg',
  'IMG20250401072635.jpg',
]

function arg(name: string, fallback?: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

interface TruthFile {
  page?: number
  headwords: string[]
}

/** 与 App 预筛同口径的变体匹配:全串归一,或斜杠前主词头归一(recognize/-ise)。 */
function headwordMatches(candidate: string, truth: string): boolean {
  const norm = (s: string) => s.replace(/[^A-Za-z]/g, '').toLowerCase()
  const c = norm(candidate)
  const t = norm(truth)
  if (!c || !t) return false
  if (c === t) return true
  const main = candidate.split('/')[0]
  return norm(main) === t
}

async function compressPage(file: string, maxLong: number, quality: number) {
  const buf = await sharp(file)
    .rotate() // 按 EXIF 转 upright(重编码后 EXIF 剥离)
    .resize({
      width: maxLong,
      height: maxLong,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: Math.round(quality * 100) }) // sharp 取 1–100 整数;脚本参数口径 0–1
    .toBuffer()
  const meta = await sharp(buf).metadata()
  return {
    buf,
    dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
    imageHash: createHash('sha256').update(buf).digest('hex'),
    width: meta.width ?? 0,
    height: meta.height ?? 0,
  }
}

interface ChatContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string }
}

async function callModel(
  endpoint: string,
  apiKey: string,
  model: string,
  dataUrl: string,
  pageIndex: number,
  jsonMode: boolean,
): Promise<string> {
  const content: ChatContentPart[] = [
    { type: 'text', text: `Exam domain: CET-6. Page index: ${pageIndex}. Parse this page.` },
    { type: 'image_url', image_url: { url: dataUrl } },
  ]
  const res = await fetch(`${endpoint.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: 'system', content: SCAN_PAGE_SYSTEM_PROMPT },
        { role: 'user', content },
      ],
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] }
  const raw = data.choices?.[0]?.message?.content
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('empty response')
  return raw
}

/** 与 App 降级矩阵同口径:JSON 失败去 response_format 重试一次;429/5xx 退避重试一次。 */
async function parsePage(
  endpoint: string,
  apiKey: string,
  model: string,
  dataUrl: string,
  pageIndex: number,
): Promise<{ entries: ScanEntry[]; retries: string[] }> {
  const retries: string[] = []
  let jsonMode = true
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const raw = await callModel(endpoint, apiKey, model, dataUrl, pageIndex, jsonMode)
      const text = raw.replace(/^\s*```(?:json)?\s*/, '').replace(/\s*```\s*$/, '').trim()
      return { entries: normalizePageEntries(scanPageSchema.parse(JSON.parse(text)).entries), retries }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (/HTTP 4(00|15)/.test(msg) && jsonMode) {
        jsonMode = false
        retries.push('no-json-mode')
        continue
      }
      if (/HTTP (429|5\d\d)/.test(msg) && !retries.includes('backoff')) {
        retries.push('backoff')
        await new Promise((r) => setTimeout(r, 1200))
        continue
      }
      if (e instanceof SyntaxError && jsonMode) {
        jsonMode = false
        retries.push('no-json-mode')
        continue
      }
      throw e
    }
  }
  throw new Error('retries exhausted')
}

interface PageReport {
  file: string
  ms: number
  retries: string[]
  imageW: number
  imageH: number
  imageKB: number
  truthCount: number
  predictedCount: number
  matched: string[]
  missed: string[]
  falsePositives: { word: string; confidence: string }[]
  fieldCompleteness: number
}

async function main() {
  const baseUrl = process.env.SEP_VISION_BASE_URL
  const apiKey = process.env.SEP_VISION_API_KEY
  const model = process.env.SEP_VISION_MODEL
  if (!baseUrl || !apiKey || !model) {
    console.error(
      '缺少环境变量。请设置(凭据不进仓库):\n' +
        '  SEP_VISION_BASE_URL  OpenAI 兼容端点,如 https://api.moonshot.cn/v1\n' +
        '  SEP_VISION_API_KEY   sk-...\n' +
        '  SEP_VISION_MODEL     多模态模型名',
    )
    process.exit(2)
  }

  const maxLong = Number(arg('maxLong', '2200'))
  const quality = Number(arg('quality', '0.85'))
  const namesArg = arg('names')
  const names = namesArg ? namesArg.split(',') : DEFAULT_PAGES
  await mkdir(OUT_DIR, { recursive: true })

  // 全部真值(跨页误入检测用:预测词头命中「其他页」的真值 → 邻页串词)
  const allTruth = new Map<string, Set<string>>()
  for (const name of names) {
    const truth: TruthFile = JSON.parse(await readFile(join(TRUTH_DIR, `${basename(name, '.jpg')}.json`), 'utf8'))
    allTruth.set(name, new Set(truth.headwords.map((w) => w.toLowerCase())))
  }
  const otherPagesTruth = (page: string): Set<string> => {
    const out = new Set<string>()
    for (const [name, words] of allTruth) if (name !== page) for (const w of words) out.add(w)
    return out
  }

  const reports: PageReport[] = []
  for (const name of names) {
    const t0 = Date.now()
    const img = await compressPage(join(SRC_DIR, name), maxLong, quality)
    const { entries, retries } = await parsePage(baseUrl, apiKey, model, img.dataUrl, reports.length + 1)
    const ms = Date.now() - t0
    const truth = allTruth.get(name)!
    const matched = new Set<string>()
    const falsePositives: { word: string; confidence: string }[] = []
    let fieldOk = 0
    for (const e of entries) {
      const hit = [...truth].find((tw) => headwordMatches(e.word, tw))
      if (hit) {
        matched.add(hit)
        if (e.senses.some((s) => s.pos && s.meaningZh)) fieldOk += 1
      } else {
        falsePositives.push({ word: e.word, confidence: e.confidence })
      }
    }
    const report: PageReport = {
      file: name,
      ms,
      retries,
      imageW: img.width,
      imageH: img.height,
      imageKB: Math.round(img.buf.length / 1024),
      truthCount: truth.size,
      predictedCount: entries.length,
      matched: [...matched],
      missed: [...truth].filter((tw) => ![...matched].includes(tw)),
      falsePositives,
      fieldCompleteness: matched.size === 0 ? 0 : fieldOk / matched.size,
    }
    reports.push(report)
    await writeFile(
      join(OUT_DIR, `${basename(name, '.jpg')}.json`),
      JSON.stringify({ ...report, entries }, null, 2),
      'utf8',
    )
    console.log(
      `${name}\ttruth=${truth.size}\tpred=${entries.length}\tmatched=${matched.size}\t` +
        `fp=${falsePositives.length}\tfield=${(report.fieldCompleteness * 100).toFixed(0)}%\t` +
        `${(ms / 1000).toFixed(1)}s${retries.length ? `\tretries=${retries.join(',')}` : ''}`,
    )
  }

  const truthTotal = reports.reduce((s, r) => s + r.truthCount, 0)
  const matchedTotal = reports.reduce((s, r) => s + r.matched.length, 0)
  const predTotal = reports.reduce((s, r) => s + r.predictedCount, 0)
  const fpTotal = reports.reduce((s, r) => s + r.falsePositives.length, 0)
  const fieldTotal = reports.reduce((s, r) => s + r.matched.length * r.fieldCompleteness, 0)
  const neighborHits = reports.reduce(
    (s, r) => s + r.falsePositives.filter((fp) => otherPagesTruth(r.file).has(fp.word.toLowerCase())).length,
    0,
  )
  const watermarkHits = reports.reduce(
    (s, r) => s + r.falsePositives.filter((fp) => /^(oppo|hasselblad|find|x7|ultra|\d+)$/i.test(fp.word)).length,
    0,
  )
  const summary = {
    promptVersion: 'v1',
    model,
    pages: reports.length,
    recall: truthTotal === 0 ? 0 : matchedTotal / truthTotal,
    precision: predTotal === 0 ? 0 : (predTotal - fpTotal) / predTotal,
    fieldCompleteness: matchedTotal === 0 ? 0 : fieldTotal / matchedTotal,
    truthTotal,
    matchedTotal,
    predTotal,
    falsePositives: fpTotal,
    neighborPageHits: neighborHits,
    watermarkHits,
    gate: {
      recallGe80: truthTotal > 0 && matchedTotal / truthTotal >= 0.8,
      fieldGe80: matchedTotal > 0 && fieldTotal / matchedTotal >= 0.8,
      noNeighbor: neighborHits === 0,
      noWatermark: watermarkHits === 0,
    },
  }
  await writeFile(join(OUT_DIR, '_spike.json'), JSON.stringify({ summary, reports }, null, 2), 'utf8')
  console.log(
    `\nSPIKE 召回 ${(summary.recall * 100).toFixed(1)}%  精确率 ${(summary.precision * 100).toFixed(1)}%  ` +
      `字段完整率 ${(summary.fieldCompleteness * 100).toFixed(1)}%  邻页误入 ${neighborHits}  水印误入 ${watermarkHits}\n` +
      `门槛:召回≥80% ${summary.gate.recallGe80 ? '✅' : '❌'}  完整率≥80% ${summary.gate.fieldGe80 ? '✅' : '❌'}  ` +
      `邻页0 ${summary.gate.noNeighbor ? '✅' : '❌'}  水印0 ${summary.gate.noWatermark ? '✅' : '❌'}\n` +
      `详见 ${join(OUT_DIR, '_spike.json')}`,
  )
}

void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
