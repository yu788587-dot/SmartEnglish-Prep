/**
 * M39:扫描多模态整页理解 —— 响应 Schema + 校验后清洗(计划 §7.2/§7.3)。
 *
 * 模型返回 { entries: [...] };Zod 先兜住形状(防渲染崩溃),再做归一化清洗:
 * 去控制字符、trim、word 只留字母/连字符/斜杠、按 normalizeWord 去重、
 * 同词多义项合并(senses ≤5)。清洗是纯函数,不依赖运行环境,可单测。
 */

import { z } from 'zod'
import { normalizeWord } from '@/utils/lexicon'

/**
 * 解析指令(计划 §7.2 草案定稿)。放纯模块:
 * api/scan-vision.ts 复用;scripts/scan-vision-spike.ts(Node 侧)也直接导入,
 * 保证「评测口径 = App 口径」——脚本不能导入 api 模块(会拉进 Dexie)。
 */
export const SCAN_VISION_PROMPT_VERSION = 'v1'

export const SCAN_PAGE_SYSTEM_PROMPT = `You are a vocabulary-book page parser for a Chinese English-exam study app.
You receive ONE photographed page of a printed vocabulary book (CET-4/6 or IELTS).

Extract ONLY dictionary entries whose headword is typeset as a headword:
a large / bold / colored term at the start of a block, optionally followed by
a superscript number and an IPA transcription.

Do NOT extract:
- running text, example sentences, exercises, or 记/考/题/用/派/辨 notes as headwords;
- the facing page visible at the edge, QR codes, watermarks, publisher text, page numbers.

Return a SINGLE JSON object and nothing else.

Rules:
1. word: lowercase headword; strip superscript numerals; keep variant spellings as "mobilize/-ise".
2. phonetic: IPA WITHOUT slashes; omit if unreadable.
3. senses: 1-5 items, each {"pos","meaningZh","meaningEn?"}; pos like "n.", "vt.", "a.".
4. collocations / phrases / derivatives / roots / examples: copy from the page when present;
   omit when absent; NEVER invent content that is not visible.
5. confidence: "high" if headword and meaning are clearly legible, "medium" if partial,
   "low" if guessed.
6. evidence: a short verbatim snippet from the page supporting the entry (<=120 chars).
7. entries: at most 40, in reading order (left column top->bottom, then right column).

If the page is unreadable, return {"entries":[]}.`

export const scanSenseSchema = z.object({
  pos: z.string().max(20),
  meaningZh: z.string().max(200),
  meaningEn: z.string().max(200).optional(),
})

export const scanExampleSchema = z.object({
  en: z.string().max(300),
  zh: z.string().max(300).optional(),
})

export const scanEntrySchema = z.object({
  word: z.string().min(1).max(60),
  phonetic: z.string().max(120).optional(),
  senses: z.array(scanSenseSchema).min(1).max(5),
  collocations: z.array(z.string().max(120)).max(6).optional(),
  phrases: z.array(z.string().max(160)).max(6).optional(),
  derivatives: z.array(z.string().max(120)).max(8).optional(),
  roots: z.array(z.string().max(160)).max(4).optional(),
  examples: z.array(scanExampleSchema).max(2).optional(),
  confidence: z.enum(['high', 'medium', 'low']),
  evidence: z.string().max(200).optional(),
})

export const scanPageSchema = z.object({
  entries: z.array(scanEntrySchema).max(40),
})

export type ScanSense = z.infer<typeof scanSenseSchema>
export type ScanExample = z.infer<typeof scanExampleSchema>
export type ScanEntry = z.infer<typeof scanEntrySchema>
export type ScanPageResponse = z.infer<typeof scanPageSchema>

/** 去控制字符 + trim(模型偶发输出 \u0000 / 零宽字符)。 */
function scrub(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200c\u200d\ufeff]/g, '').trim()
}

/** 词头归一:只留字母 / 连字符 / 斜杠(保留 mobilize/-ise 变体写法)。 */
export function normalizeHeadword(raw: string): string {
  return scrub(raw)
    .replace(/[^A-Za-z'\-/]/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 60)
}

/** 清洗单条义项;任何字段清空后整条丢弃。 */
function scrubSense(s: ScanSense): ScanSense | null {
  const pos = scrub(s.pos)
  const meaningZh = scrub(s.meaningZh)
  if (!pos || !meaningZh) return null
  const meaningEn = s.meaningEn ? scrub(s.meaningEn) : undefined
  return { pos, meaningZh, ...(meaningEn ? { meaningEn } : {}) }
}

function scrubList(items: string[] | undefined, max: number): string[] | undefined {
  const cleaned = (items ?? []).map(scrub).filter((s) => s.length > 0)
  return cleaned.length > 0 ? cleaned.slice(0, max) : undefined
}

/** 清洗单条词条;word 或 senses 清洗后为空则返回 null(整条丢弃)。 */
export function scrubEntry(entry: ScanEntry): ScanEntry | null {
  const word = normalizeHeadword(entry.word)
  const senses = entry.senses
    .map(scrubSense)
    .filter((s): s is ScanSense => s !== null)
    .slice(0, 5)
  if (!word || senses.length === 0) return null
  const examples = (entry.examples ?? [])
    .map((ex) => {
      const en = scrub(ex.en)
      if (!en) return null
      const zh = ex.zh ? scrub(ex.zh) : undefined
      return { en, ...(zh ? { zh } : {}) } satisfies ScanExample
    })
    .filter((ex): ex is ScanExample => ex !== null)
    .slice(0, 2)
  return {
    word,
    senses,
    ...(entry.phonetic ? { phonetic: scrub(entry.phonetic).replace(/^\/|\/$/g, '') } : {}),
    ...(scrubList(entry.collocations, 6) ? { collocations: scrubList(entry.collocations, 6) } : {}),
    ...(scrubList(entry.phrases, 6) ? { phrases: scrubList(entry.phrases, 6) } : {}),
    ...(scrubList(entry.derivatives, 8) ? { derivatives: scrubList(entry.derivatives, 8) } : {}),
    ...(scrubList(entry.roots, 4) ? { roots: scrubList(entry.roots, 4) } : {}),
    ...(examples.length > 0 ? { examples } : {}),
    confidence: entry.confidence,
    ...(entry.evidence ? { evidence: scrub(entry.evidence).slice(0, 200) } : {}),
  }
}

/**
 * 校验后清洗:逐条 scrubEntry;按 normalizeWord 去重(先到先得),
 * 同词重复时把后续词条的义项并入首个(senses 上限 5),其他字段不覆盖。
 */
export function normalizePageEntries(entries: readonly ScanEntry[]): ScanEntry[] {
  const byKey = new Map<string, ScanEntry>()
  for (const raw of entries) {
    const entry = scrubEntry(raw)
    if (!entry) continue
    const key = normalizeWord(entry.word)
    if (!key) continue
    const seen = byKey.get(key)
    if (!seen) {
      byKey.set(key, entry)
      continue
    }
    // 同词合并:补义项(去重,≤5),音标/其他字段以先到为准
    const existingPos = new Set(seen.senses.map((s) => `${s.pos} ${s.meaningZh}`))
    for (const s of entry.senses) {
      if (seen.senses.length >= 5) break
      const sig = `${s.pos} ${s.meaningZh}`
      if (!existingPos.has(sig)) {
        seen.senses.push(s)
        existingPos.add(sig)
      }
    }
    if (!seen.phonetic && entry.phonetic) seen.phonetic = entry.phonetic
  }
  return [...byKey.values()]
}
