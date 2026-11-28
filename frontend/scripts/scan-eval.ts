/**
 * 真实样张评测（开发期脚本，不进构建）。
 *
 * 口径尽量贴近 App 现有链路：
 *   1) 按 image-preprocess.preprocessImageFile 的步骤复刻预处理（sharp 代替 canvas）
 *   2) tesseract.js eng+chi_sim / PSM6 / preserve spaces / dpi300
 *   3) applyLayoutPostprocess + cleanOcrText + 两条导入解析
 *
 * 用法：
 *   npx vite-node scripts/scan-eval.ts -- --limit=2
 *   npx vite-node scripts/scan-eval.ts -- --names=IMG20250326012354.jpg,IMG20250501021717.jpg
 *   npx vite-node scripts/scan-eval.ts -- --maxLong=3000
 */

import sharp from 'sharp'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { createWorker, PSM } from 'tesseract.js'
import {
  binarize,
  contentBBox,
  contrastStretch,
  divideByBackground,
  downsampleBin,
  estimateBackground,
  estimateNoiseLevel,
  estimateSkew,
  median3,
  normalizeScale,
  sauvolaBinarize,
  toGrayscale,
} from '../src/utils/image-preprocess'
import { applyLayoutPostprocess, type OcrPageResult } from '../src/utils/ocr'
import { cleanOcrText } from '../src/utils/ocr-postprocess'
import { headwordsToWordRows, linesToWordRows } from '../src/utils/scan-import'

const SRC_DIR = 'D:/AIcode/program/3/单词扫描样本实例'
const OUT_DIR = 'D:/AIcode/program/3/.probe/eval-out'

function arg(name: string, fallback?: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

function writeGray(rgba: Uint8ClampedArray, gray: Uint8ClampedArray) {
  for (let i = 0; i < gray.length; i++) {
    const j = i * 4
    rgba[j] = gray[i]
    rgba[j + 1] = gray[i]
    rgba[j + 2] = gray[i]
  }
}

async function toJpeg(rgba: Uint8ClampedArray, w: number, h: number, quality = 95): Promise<Buffer> {
  return sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
    raw: { width: w, height: h, channels: 4 },
  })
    .jpeg({ quality })
    .toBuffer()
}

/** 复刻 preprocessImageFile：尺度归一 → 去阴影 → 去噪门控 → 纠偏 → 裁边。 */
async function appPreprocess(input: string, maxLong: number, denoise: boolean): Promise<{ buf: Buffer; steps: string[] }> {
  const steps: string[] = []
  const base = await sharp(input).rotate().toBuffer({ resolveWithObject: true })
  const scale = normalizeScale(base.info.width, base.info.height, 1000, maxLong, 2200)
  const w = Math.max(1, Math.round(base.info.width * scale))
  const h = Math.max(1, Math.round(base.info.height * scale))
  steps.push(`resize ${base.info.width}x${base.info.height}->${w}x${h}`)
  let buf = await sharp(base.data).resize(w, h, { fit: 'fill' }).jpeg({ quality: 95 }).toBuffer()

  // 1) 去阴影
  {
    const raw = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const rgba = new Uint8ClampedArray(raw.data)
    const gray = toGrayscale(rgba)
    const bg = estimateBackground(gray, raw.info.width, raw.info.height)
    const flat = divideByBackground(gray, bg)
    writeGray(rgba, flat)
    buf = await toJpeg(rgba, raw.info.width, raw.info.height)
    steps.push('shadow')
  }

  // 2) 去噪门控
  {
    const raw = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const rgba = new Uint8ClampedArray(raw.data)
    const gray = toGrayscale(rgba)
    const noise = estimateNoiseLevel(gray, raw.info.width, raw.info.height)
    steps.push(`noise ${(noise * 100).toFixed(2)}%`)
    if (denoise && noise > 0.002) {
      const denoised = median3(gray, raw.info.width, raw.info.height)
      writeGray(rgba, denoised)
      buf = await toJpeg(rgba, raw.info.width, raw.info.height)
      steps.push('denoise')
    }
  }

  // 3) 纠偏
  {
    const raw = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const w2 = raw.info.width
    const h2 = raw.info.height
    const gray = toGrayscale(new Uint8ClampedArray(raw.data))
    const stretched = contrastStretch(gray)
    const mask = sauvolaBinarize(stretched, w2, h2)
    const bin = downsampleBin(mask, 400)
    const angle = estimateSkew(bin, 8, 0.25)
    steps.push(`skew ${angle.toFixed(2)}°`)
    if (Math.abs(angle) >= 0.5) {
      buf = await sharp(buf).rotate(-angle, { background: '#ffffff' }).jpeg({ quality: 95 }).toBuffer()
      steps.push('rotate')
    }
  }

  // 4) 裁边
  {
    const raw = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const w2 = raw.info.width
    const h2 = raw.info.height
    const gray = toGrayscale(new Uint8ClampedArray(raw.data))
    const bin = downsampleBin(binarize(gray, w2, h2), 400)
    const relMargin = Math.max(2, Math.round(Math.min(bin.w, bin.h) * 0.03))
    const bbox = contentBBox(bin, 0.005, relMargin)
    if (bbox) {
      const sx = w2 / bin.w
      const sy = h2 / bin.h
      const x0 = Math.max(0, Math.floor(bbox.x0 * sx))
      const y0 = Math.max(0, Math.floor(bbox.y0 * sy))
      const cw = Math.min(w2 - x0, Math.ceil((bbox.x1 - bbox.x0 + 1) * sx))
      const ch = Math.min(h2 - y0, Math.ceil((bbox.y1 - bbox.y0 + 1) * sy))
      if (cw > 32 && ch > 32 && (cw < w2 || ch < h2)) {
        buf = await sharp(buf).extract({ left: x0, top: y0, width: cw, height: ch }).jpeg({ quality: 95 }).toBuffer()
        steps.push(`crop ${cw}x${ch}`)
      }
    }
  }

  return { buf, steps }
}

interface PageOut {
  file: string
  ms: number
  procMs: number
  steps: string[]
  procW: number
  procH: number
  conf: number
  lines: number
  columnsDetected: boolean
  headwords: { word: string; ratio: number; lineIndex: number }[]
  rowsLine: { word: string; meaning?: string }[]
  rowsHead: { word: string; meaning?: string }[]
  text: string
}

async function main() {
  const limit = Number(arg('limit', '0'))
  const maxLong = Number(arg('maxLong', '1800'))
  const psmArg = Number(arg('psm', '6'))
  const denoiseArg = arg('denoise', '1') !== '0'
  const namesArg = arg('names')
  const all = (await readdir(SRC_DIR)).filter((f) => /\.jpe?g$/i.test(f)).sort()
  const names = namesArg ? namesArg.split(',') : limit > 0 ? all.slice(0, limit) : all
  const outDir = join(OUT_DIR, `psm${psmArg}-l${maxLong}`)
  await mkdir(outDir, { recursive: true })

  const worker = await createWorker('eng+chi_sim', 1, {
    cachePath: 'D:/AIcode/program/3/.probe/.tess-cache',
  })
  await worker.setParameters({
    tessedit_pageseg_mode: String(psmArg) as PSM,
    preserve_interword_spaces: '1',
    user_defined_dpi: '300',
  })

  const results: PageOut[] = []
  for (const name of names) {
    const t0 = Date.now()
    const { buf, steps } = await appPreprocess(join(SRC_DIR, name), maxLong, denoiseArg)
    const procMs = Date.now() - t0
    const t1 = Date.now()
    const { data } = await worker.recognize(buf, {}, { blocks: true })
    const ocrMs = Date.now() - t1
    const meta = await sharp(buf).metadata()
    const blocks =
      (data as unknown as { blocks?: { paragraphs?: { lines?: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }).blocks ?? []
    const lines: OcrPageResult['lines'] = []
    const words: OcrPageResult['words'] = []
    for (const b of blocks) {
      for (const p of b.paragraphs ?? []) {
        for (const l of p.lines ?? []) {
          const text = (l.text ?? '').trim()
          if (!text) continue
          lines.push({ text, confidence: l.confidence, bbox: l.bbox, source: 'enhanced' })
        }
      }
    }
    const result: OcrPageResult = {
      text: lines.map((l) => l.text).join('\n'),
      confidence: data.confidence,
      segments: lines.map((l) => ({ text: l.text, confidence: l.confidence })),
      lines,
      words,
    }
    const post = applyLayoutPostprocess(result)
    const cleaned = cleanOcrText(post.text, { lang: 'mixed' })
    const out: PageOut = {
      file: name,
      ms: Date.now() - t0,
      procMs,
      steps,
      procW: meta.width ?? 0,
      procH: meta.height ?? 0,
      conf: Math.round(post.confidence),
      lines: post.lines.length,
      columnsDetected: post.columnsDetected ?? false,
      headwords: (post.headwords ?? []).map((h) => ({ word: h.word, ratio: h.heightRatio, lineIndex: h.lineIndex })),
      rowsLine: linesToWordRows(cleaned),
      rowsHead: headwordsToWordRows(post.headwords ?? [], cleaned),
      text: cleaned,
    }
    results.push(out)
    await writeFile(join(outDir, `${basename(name, '.jpg')}.json`), JSON.stringify(out, null, 2), 'utf8')
    console.log(
      `${name}\tconf=${out.conf}\tlines=${out.lines}\tcol=${out.columnsDetected}\thw=${out.headwords.length}\trowsLine=${out.rowsLine.length}\trowsHead=${out.rowsHead.length}\t${out.ms}ms (proc ${procMs}, ocr ${ocrMs})`,
    )
  }
  await worker.terminate()
  await writeFile(join(outDir, '_summary.json'), JSON.stringify(results, null, 2), 'utf8')
  console.log(`\nDONE ${results.length} pages -> ${outDir}`)
}

void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
