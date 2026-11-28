/**
 * M18:扫描批次 → 各导入目标的写入构建。
 *
 * 所有目标走 runImport(kind='scan') 单事务提交:
 * - writes 里包含目标数据(notes/examPapers/listeningMaterials)
 *   以及 scanBatches 行本身的更新(importedAs)——撤销时批次的
 *   importedAs 会被还原,新增行被删除。
 *
 * 本模块只做「构建」;提交与撤销由 utils/import-job.ts 负责。
 */

import { LOCAL_USER_ID, newId } from '@/db'
import type {
  AnswerItem,
  AnswerSheet,
  ExamPaper,
  ExamType,
  ImportJob,
  ListeningCue,
  ListeningMaterial,
  Note,
  PaperBlock,
  PaperPage,
  ScanBatch,
} from '@/db/types'
import type { WordInput } from '@/utils/words'
import type { PrescreenedEntry } from '@/utils/scan-vision-merge'
import { buildNewWordNote, mergeWordEntries } from '@/utils/words'
import { parseAnswersFromPages, toAnswerItems } from '@/utils/answer-sheet'
import { LEGACY_DEFAULT_EXAM_TYPE } from '@/utils/exam-domain'
import { normalizeWord } from '@/utils/lexicon'
import { wordKey } from '@/utils/words'
import type { ImportWrite } from '@/utils/import-job'

export type ScanTarget = Exclude<ScanBatch['importedAs'], null>

/* ————— 单词行解析(纯) ————— */

export interface WordRow {
  word: string
  meaning?: string
}

/**
 * 把 OCR 文本按行解析为词条行。
 * 每行取行首英文词作 word,其余部分作 meaning(可剥离 —/:/，等残留分隔符);
 * 剥离序号/圆点前缀;不含字母的行跳过;按 wordKey 去重(先到先得)。
 */
export function linesToWordRows(text: string): WordRow[] {
  const rows: WordRow[] = []
  const seen = new Set<string>()
  for (const rawLine of text.replace(/\r/g, '').split('\n')) {
    let line = rawLine.trim()
    if (!line) continue
    // 剥离常见列表前缀:1. / 1、 / (1) / ① / • / - / ·
    line = line.replace(/^(?:\d+[.、)）]|\(\d+\)|[①②③④⑤⑥⑦⑧⑨⑩]|[•·\-–*])\s*/, '')
    if (!line) continue

    // 行首英文词(撇号/连字符随词),后接两种分隔之一:
    //   a) 紧贴标点(OCR 常见):derive: 派生 / derive, 派生 / derive — 派生
    //   b) 空格后其余部分:expand 扩大;增加 / derivation n. 派生
    const m = line.match(/^([A-Za-z][A-Za-z'\-]*)(?:\s*[—–:：,，、;]\s*(.+)|\s+(.+))?$/)
    if (!m) continue
    const word = m[1].slice(0, 80)
    // OCR 常在释义前残留一个分隔符,剥掉
    const meaning = (m[2] ?? m[3])?.replace(/^[—–:：,，、;；.]\s*/, '').trim() || undefined

    const key = wordKey(word)
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ word, meaning })
  }
  return rows
}

/* ————— 词头驱动解析(M38:词汇书/教材版式)————— */

/** `ocr-layout.HeadwordCandidate` 的最小结构需求(避免导入链依赖几何类型)。 */
export interface HeadwordLike {
  word: string
  normalized: string
}

const POS_HEAD = /^(?:n|v|vt|vi|a|ad|adj|adv|prep|conj|pron|num|int)\b/

/** 剥除 IPA 音标片段(tesseract 无 IPA 能力,音标行必乱码,严禁进词条)。 */
function stripIpa(s: string): string {
  return s
    .replace(/\/[^/\s][^/]*\//g, ' ') // 成对 /.../
    .replace(/\/[^\s/]*/g, ' ') // 未闭合残段 /məʊ...
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * 词头清单 → 词条行。对每个词头,在校对后的文本里定位其所在行
 * (行首 token 归一一致);释义取同行剩余,剩余为空时取下一行
 * (须含中文或以词性缩写开头)。词头行被用户删掉则跳过(尊重校对结果)。
 */
export function headwordsToWordRows(
  headwords: readonly HeadwordLike[],
  text: string,
): WordRow[] {
  const lines = text.replace(/\r/g, '').split('\n')
  const rows: WordRow[] = []
  const seen = new Set<string>()
  for (const hw of headwords) {
    const word = hw.word.replace(/[^A-Za-z'\-]/g, '').slice(0, 80)
    if (!word) continue
    const key = wordKey(word)
    if (seen.has(key)) continue
    const idx = lines.findIndex((l) => {
      const t = l.trim()
      if (!t) return false
      const token = t.split(/\s+/)[0]
      return normalizeWord(token.split('/')[0]) === hw.normalized
    })
    if (idx < 0) continue
    let meaning: string | undefined
    const sameLine = stripIpa(lines[idx].trim().replace(/^[^\s]+/, '')).replace(/^[—–:：,，、;\s]+/, '')
    if (sameLine.length >= 2) {
      meaning = sameLine
    } else {
      const next = stripIpa((lines[idx + 1] ?? '').trim()).replace(/^[—–:：,，、;\s]+/, '')
      if (next && (/[\u4e00-\u9fff]/.test(next) || POS_HEAD.test(next))) meaning = next
    }
    seen.add(key)
    rows.push({ word, meaning: meaning?.slice(0, 120) })
  }
  return rows
}

/* ————— 写入构建(纯,existing 显式传入以便单测) ————— */

export interface WordsBuildResult {
  writes: ImportWrite[]
  /** 因已存在同名词而被跳过的行数 */
  skipped: number
  rows: WordRow[]
}

/**
 * 目标 = 单词本:每行一个新 Note;与 existing 同名(忽略大小写)的行跳过。
 * M38:`pageHeadwords` 给定时该页走「词头驱动」通道(词汇书双栏版式逐行正则
 * 不命中);未给定的页保持 `linesToWordRows` 逐行解析(单词表/手写清单)。
 */
export function buildWordsWrites(
  pagesText: string[],
  existing: readonly Pick<Note, 'word'>[],
  now: string,
  pageHeadwords?: (readonly HeadwordLike[] | undefined)[],
): WordsBuildResult {
  const existingKeys = new Set(existing.map((n) => wordKey(n.word)))
  const writes: ImportWrite[] = []
  const rows: WordRow[] = []
  let skipped = 0
  pagesText.forEach((text, i) => {
    const hw = pageHeadwords?.[i]
    const parsed = hw && hw.length > 0 ? headwordsToWordRows(hw, text) : linesToWordRows(text)
    for (const row of parsed) {
      const key = wordKey(row.word)
      if (existingKeys.has(key)) {
        skipped += 1
        continue
      }
      existingKeys.add(key)
      const note: Note = {
        id: newId(),
        userId: LOCAL_USER_ID,
        word: row.word,
        meaning: row.meaning,
        source: 'scan',
        tags: ['scan'],
        starred: false,
        mastery: 0,
        reviewCount: 0,
        dictationWrong: 0,
        createdAt: now,
        updatedAt: now,
      }
      rows.push(row)
      writes.push({ table: 'notes', id: note.id, after: note })
    }
  })
  return { writes, skipped, rows }
}

/** 目标 = 试卷:整批建一张 ExamPaper,每页一个 passage 块 + 原图。 */
export function buildPaperWrites(
  batch: ScanBatch,
  now: string,
  examType: ExamType = LEGACY_DEFAULT_EXAM_TYPE,
): { writes: ImportWrite[]; paperId: string } {
  const paperId = newId()
  const pages: PaperPage[] = batch.pages.map((p, index) => ({
    index,
    imageBlob: p.imageBlob,
    blocks: [
      {
        kind: 'passage' as const,
        text: p.editedText,
      } satisfies PaperBlock,
    ],
  }))
  const paper: ExamPaper = {
    id: paperId,
    userId: LOCAL_USER_ID,
    title: batch.title,
    examType,
    source: 'scan',
    createdAt: now,
    pages,
    sections: [],
  }
  return { writes: [{ table: 'examPapers', id: paperId, after: paper }], paperId }
}

/** 目标 = 听力字幕:校对后文本按行建 cues(无音频,起点留待钉入)。 */
export function buildSubtitleWrites(
  batch: ScanBatch,
  now: string,
  examType: ExamType = LEGACY_DEFAULT_EXAM_TYPE,
): { writes: ImportWrite[]; materialId: string } {
  const materialId = newId()
  const cues: ListeningCue[] = batch.pages
    .flatMap((p) => p.editedText.replace(/\r/g, '').split('\n'))
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => ({ start: null, end: null, text: l }))
  const material: ListeningMaterial = {
    id: materialId,
    userId: LOCAL_USER_ID,
    title: batch.title,
    audioName: '',
    audioBlob: new Blob(),
    durationS: null,
    cues,
    examType,
    createdAt: now,
  }
  return { writes: [{ table: 'listeningMaterials', id: materialId, after: material }], materialId }
}

/**
 * 目标 = 答案库(M28):整批建一份 AnswerSheet,页复用扫描图(1:1 原件),
 * 答案条目由校对文本解析(M29 判分取答案的数据前置)。
 * examType 由调用方按当前考试域传入(默认域 ielts_t2),可在答案详情页改。
 */
export function buildAnswerWrites(
  batch: ScanBatch,
  now: string,
  examType: ExamType = LEGACY_DEFAULT_EXAM_TYPE,
  makeId: () => string = newId,
): { writes: ImportWrite[]; sheetId: string; items: AnswerItem[] } {
  const sheetId = newId()
  const pages: PaperPage[] = batch.pages.map((p, index) => ({
    index,
    imageBlob: p.imageBlob,
    blocks: [
      {
        kind: 'passage' as const,
        text: p.editedText,
      } satisfies PaperBlock,
    ],
  }))
  const items = toAnswerItems(parseAnswersFromPages(batch.pages.map((p) => p.editedText)), makeId)
  const sheet: AnswerSheet = {
    id: sheetId,
    userId: LOCAL_USER_ID,
    title: batch.title,
    examType,
    source: 'scan',
    createdAt: now,
    pages,
    items,
  }
  return { writes: [{ table: 'answerSheets', id: sheetId, after: sheet }], sheetId, items }
}

/* ————— M39:多模态词条导入(单词本) ————— */

/** 勾选词条 → WordInput(结构化字段全量透传;合并语义由 words.ts 决定)。 */
export function entryToWordInput(card: PrescreenedEntry, model?: string): WordInput {
  const { entry } = card
  return {
    word: entry.word,
    ...(entry.phonetic ? { phonetic: entry.phonetic } : {}),
    senses: entry.senses,
    ...(entry.collocations ? { collocations: entry.collocations } : {}),
    ...(entry.phrases ? { phrases: entry.phrases } : {}),
    ...(entry.derivatives ? { derivatives: entry.derivatives } : {}),
    ...(entry.roots ? { roots: entry.roots } : {}),
    ...(entry.examples ? { examples: entry.examples } : {}),
    source: 'scan',
    tags: ['scan'],
    entryMeta: {
      source: 'scan-vision',
      ...(model ? { model } : {}),
      confidence: entry.confidence,
      enrichedAt: new Date().toISOString(),
    },
  }
}

export interface VisionImportBuild {
  writes: ImportWrite[]
  /** 命中已存在词条、走「只补空」合并的卡片数 */
  mergedCount: number
}

/**
 * 多模态识别结果 → 单词本写入(走 runImport 单事务 + 撤销快照)。
 * 已存在的同名词按 mergeWordEntries「只补空」合并,不覆盖用户已填内容。
 */
export function buildVisionWordsWrites(
  checked: readonly PrescreenedEntry[],
  existing: readonly Note[],
  now: string,
  model?: string,
): VisionImportBuild {
  const byKey = new Map(existing.map((n) => [wordKey(n.word), n]))
  const writes: ImportWrite[] = []
  let mergedCount = 0
  const seen = new Set<string>()
  for (const card of checked) {
    const key = wordKey(card.entry.word)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const input = entryToWordInput(card, model)
    const existingNote = byKey.get(key)
    if (existingNote) {
      mergedCount += 1
      writes.push({
        table: 'notes',
        id: existingNote.id,
        after: mergeWordEntries(existingNote, input, now),
      })
    } else {
      const note = buildNewWordNote(input, now)
      writes.push({ table: 'notes', id: note.id, after: note })
    }
  }
  return { writes, mergedCount }
}

export interface ScanImportBuild {
  label: string
  writes: ImportWrite[]
}

/**
 * 组装一次扫描导入的完整写入集(目标数据 + 批次状态更新)。
 * 调用方拿到后直接 runImport({ kind: 'scan', ...build })。
 *
 * @param existingWords 单词本现有词条(words 目标用,跳过同名行);
 *                      调用前 db.notes.toArray() 取轻量字段即可。
 * @param examType 目标内容归属的考试域类型(试卷/字幕/答案库用;
 *                 调用方按当前考试域传 defaultExamTypeOfDomain(domain))。
 */
export function buildScanImport(
  batch: ScanBatch,
  target: ScanTarget,
  now: string,
  existingWords: readonly Pick<Note, 'word'>[] = [],
  examType: ExamType = LEGACY_DEFAULT_EXAM_TYPE,
  /** M38:与 batch.pages 同序的词头清单(有则该页走词头驱动通道,无则逐行解析) */
  pageHeadwords?: (readonly HeadwordLike[] | undefined)[],
): ScanImportBuild {
  const targetLabel: Record<ScanTarget, string> = {
    words: '单词本',
    paper: '试卷',
    subtitle: '听力字幕',
    answer: '答案库',
  }
  const writes: ImportWrite[] = []
  if (target === 'words') {
    writes.push(
      ...buildWordsWrites(
        batch.pages.map((p) => p.editedText),
        existingWords,
        now,
        pageHeadwords,
      ).writes,
    )
  } else if (target === 'paper') {
    writes.push(...buildPaperWrites(batch, now, examType).writes)
  } else if (target === 'answer') {
    writes.push(...buildAnswerWrites(batch, now, examType).writes)
  } else {
    writes.push(...buildSubtitleWrites(batch, now, examType).writes)
  }
  // 批次状态更新:撤销时 before 快照会把 importedAs 还原为旧值
  writes.push({
    table: 'scanBatches',
    id: batch.id,
    after: { ...batch, importedAs: target } satisfies ScanBatch,
  })
  return {
    label: `扫描批次 · ${batch.pages.length} 页 → ${targetLabel[target]}`,
    writes,
  }
}

/** 「最近导入」的展示辅助:撤销是否可用。转发自 import-job,集中引用。 */
export { isUndoable } from '@/utils/import-job'
export type { ImportJob }
