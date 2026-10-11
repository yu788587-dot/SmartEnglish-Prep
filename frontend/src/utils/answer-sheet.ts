/**
 * M28:试卷答案库的核心逻辑。
 *
 * - 纯函数(可单测):OCR 校对文本 → 结构化答案条目;同卷多份答案的默认选择;
 *   备份导出前的 Blob 剥离(页图片不进 JSON)。
 * - 本地函数层(供 M29 判分):按 paperId 取默认答案、列举/设默认。
 *
 * 解析口径:一行一条答案(答案页的常见形态);支持「1-5 BCDAB」区间写法与
 * 全角数字/字母归一化。不追求复杂排版理解——解析结果在答案详情页可人工改。
 */

import { db, LOCAL_USER_ID } from '@/db'
import type { AnswerItem, AnswerSheet } from '@/db/types'

/** 解析出的条目(尚未分配 id;id 由写入侧生成,便于纯函数测试)。 */
export interface ParsedAnswer {
  number: string
  answer: string
  kind?: string
}

/** 全角 → 半角(数字/字母/常见标点);OCR 中文页面常混全角。 */
export function toHalfWidth(text: string): string {
  return text.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ')
}

const TFNG = /^(TRUE|FALSE|NOT\s*GIVEN)$/i
const SINGLE_LETTER = /^[A-Z]$/

function inferKind(answer: string): string | undefined {
  if (TFNG.test(answer)) return 'tfng'
  if (SINGLE_LETTER.test(answer)) return 'mcq'
  return undefined
}

/** 剥离「答案 / 参考答案 / Answer」标签与残留分隔符。 */
function cleanAnswer(raw: string): string {
  return raw
    .replace(/^(?:标准|参考|正确)?答案\s*[:：.、]?\s*/i, '')
    .replace(/^answers?\s*[:：.、]?\s*/i, '')
    .replace(/^[:：.、,，;；\-–—]+\s*/, '')
    .trim()
}

/** 「1-5 BCDAB」:题号区间 + 连续单字母;字母数与区间长度一致才展开。 */
function expandRange(from: string, to: string, tail: string): ParsedAnswer[] | null {
  const start = Number(from)
  const end = Number(to)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  const letters = tail.replace(/[^A-Za-z]/g, '').toUpperCase()
  const size = end - start + 1
  if (size > 50 || letters.length !== size) return null
  return Array.from({ length: size }, (_, i) => ({
    number: String(start + i),
    answer: letters[i],
    kind: 'mcq',
  }))
}

const RANGE_LINE = /^(?:Q|q)?\.?\s*(\d{1,3})\s*[-–—~至]\s*(\d{1,3})\s*[:：.、]?\s*(.+)$/
const NUMBERED_LINE = /^(?:Q|q\.?|第)?\s*(\d{1,3})\s*(?:题)?\s*[.、,，:：)）\-–—]?\s*(.+)$/

/** 单行「题号 + 答案」解析;非答案行(标题/说明)返回 null。 */
function parseNumberedLine(line: string): ParsedAnswer | null {
  const m = line.match(NUMBERED_LINE)
  if (!m) return null
  const answer = cleanAnswer(m[2])
  if (!answer) return null
  return { number: m[1], answer, kind: inferKind(answer) }
}

/**
 * 把一页(或一段)校对文本解析为条目。
 * 区间行「1-5 BCDAB」展开为逐题;普通行一行一条;未匹配行忽略。
 */
export function parseAnswerItems(text: string): ParsedAnswer[] {
  const out: ParsedAnswer[] = []
  for (const rawLine of text.replace(/\r/g, '').split('\n')) {
    const line = toHalfWidth(rawLine).trim()
    if (!line) continue
    const range = line.match(RANGE_LINE)
    if (range) {
      const expanded = expandRange(range[1], range[2], range[3])
      if (expanded) {
        out.push(...expanded)
        continue
      }
    }
    const one = parseNumberedLine(line)
    if (one) out.push(one)
  }
  return out
}

/** 多页合并:按题号去重(先到先得,跨页重复不重复计数)。 */
export function parseAnswersFromPages(texts: readonly string[]): ParsedAnswer[] {
  const seen = new Set<string>()
  const out: ParsedAnswer[] = []
  for (const text of texts) {
    for (const item of parseAnswerItems(text)) {
      if (seen.has(item.number)) continue
      seen.add(item.number)
      out.push(item)
    }
  }
  return out
}

/** 解析结果 → 答案条目(分配 id;points 等留待人工补充)。 */
export function toAnswerItems(parsed: readonly ParsedAnswer[], makeId: () => string): AnswerItem[] {
  return parsed.map((p) => ({ id: makeId(), number: p.number, answer: p.answer, kind: p.kind }))
}

/** 同卷多份答案:优先 isDefault,否则取最新(供 M29 判分取答案)。 */
export function pickDefaultSheet(sheets: readonly AnswerSheet[]): AnswerSheet | undefined {
  if (sheets.length === 0) return undefined
  const marked = sheets.find((s) => s.isDefault)
  if (marked) return marked
  return [...sheets].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
}

/**
 * 备份导出的剥离:页图片 Blob 不进 JSON(与试卷页口径一致);
 * 页的 blocks 与结构化条目保留(v4 备份契约)。
 */
export function answerSheetForBackup(sheet: AnswerSheet): AnswerSheet {
  return {
    ...sheet,
    pages: sheet.pages.map((p) => ({ index: p.index, blocks: p.blocks })),
  }
}

/* ————— 本地函数层(M29 判分取答案;全部读本地 Dexie,不外发) ————— */

/** 全部答案卷,新的在前。 */
export async function listAnswerSheets(): Promise<AnswerSheet[]> {
  const rows = await db.answerSheets.where('userId').equals(LOCAL_USER_ID).toArray()
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** 绑定到某试卷的答案卷(按默认规则挑一份;无则 undefined)。 */
export async function getAnswerSheetForPaper(paperId: string): Promise<AnswerSheet | undefined> {
  const rows = await db.answerSheets.where('paperId').equals(paperId).toArray()
  return pickDefaultSheet(rows)
}

/** 把某份答案设为同卷默认(同 paperId 的其他答案取消默认)。 */
export async function setDefaultAnswerSheet(sheetId: string): Promise<void> {
  const sheet = await db.answerSheets.get(sheetId)
  if (!sheet) return
  await db.transaction('rw', db.answerSheets, async () => {
    if (sheet.paperId) {
      const siblings = await db.answerSheets.where('paperId').equals(sheet.paperId).toArray()
      for (const s of siblings) {
        const next = { ...s, isDefault: s.id === sheetId }
        if (!next.isDefault) delete (next as Partial<AnswerSheet>).isDefault
        await db.answerSheets.put(next)
      }
    } else {
      await db.answerSheets.put({ ...sheet, isDefault: true })
    }
  })
}