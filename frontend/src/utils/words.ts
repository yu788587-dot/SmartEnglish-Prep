import { db, LOCAL_USER_ID, newId } from '@/db'
import type { Note, NoteEntryMeta, WordExample, WordSense } from '@/db/types'

/** 词条的规范化比较键:忽略大小写与首尾空白,用于去重与查重。 */
export function wordKey(word: string): string {
  return word.trim().toLowerCase()
}

/** 排序与增量比较用的时间戳:旧记录没有 updatedAt,一律回落到 createdAt。 */
export function updatedAtOf(note: Pick<Note, 'updatedAt' | 'createdAt'>): string {
  return note.updatedAt ?? note.createdAt
}

export interface WordInput {
  word: string
  phonetic?: string
  meaning?: string
  pos?: string
  example?: string
  exampleZh?: string
  context?: string
  source?: string
  tags?: string[]
  aiExplanation?: unknown
  /** M39:结构化字段(scan-vision / AI 补全写入;合并时只补空) */
  senses?: WordSense[]
  collocations?: string[]
  phrases?: string[]
  derivatives?: string[]
  roots?: string[]
  examples?: WordExample[]
  entryMeta?: NoteEntryMeta
}

function clean(v: string | undefined): string | undefined {
  const s = v?.trim()
  return s ? s : undefined
}

/** 数组字段「只补空」:目标非空保留原值(拷贝防别名),否则取传入值。 */
function fillList<T>(target: readonly T[] | undefined, incoming: readonly T[] | undefined): T[] | undefined {
  if (target && target.length > 0) return [...target]
  return incoming && incoming.length > 0 ? [...incoming] : undefined
}

/**
 * 把 senses / examples 兼容投影到旧字段(pos/meaning/example/exampleZh),只补空 ——
 * 列表、听写、导出等旧消费方不改也能用;详情页优先读 senses。
 */
function projectLegacyFields(note: Note): Note {
  const first = note.senses?.[0]
  const firstExample = note.examples?.[0]
  return {
    ...note,
    pos: note.pos ?? first?.pos,
    meaning: note.meaning ?? first?.meaningZh,
    example: note.example ?? firstExample?.en,
    exampleZh: note.exampleZh ?? firstExample?.zh,
  }
}

/** 新词条的 Note 构建(纯);saveWord 负责落库。 */
export function buildNewWordNote(input: WordInput, now: string, makeId: () => string = newId): Note {
  const word = clean(input.word)?.slice(0, 80)
  if (!word) throw new Error('word is required')
  return projectLegacyFields({
    id: makeId(),
    userId: LOCAL_USER_ID,
    word,
    phonetic: clean(input.phonetic),
    meaning: clean(input.meaning),
    pos: clean(input.pos),
    example: clean(input.example),
    exampleZh: clean(input.exampleZh),
    context: clean(input.context),
    aiExplanation: input.aiExplanation,
    tags: input.tags ?? [],
    source: input.source ?? 'manual',
    senses: fillList(undefined, input.senses),
    collocations: fillList(undefined, input.collocations),
    phrases: fillList(undefined, input.phrases),
    derivatives: fillList(undefined, input.derivatives),
    roots: fillList(undefined, input.roots),
    examples: fillList(undefined, input.examples),
    entryMeta: input.entryMeta,
    starred: false,
    mastery: 0,
    reviewCount: 0,
    dictationWrong: 0,
    createdAt: now,
    updatedAt: now,
  })
}

/** 同名合并(纯,existing 显式传入以便单测):已填字段不覆盖,只补空。 */
export function mergeWordEntries(existing: Note, input: WordInput, now: string): Note {
  return projectLegacyFields({
    ...existing,
    phonetic: existing.phonetic ?? clean(input.phonetic),
    meaning: existing.meaning ?? clean(input.meaning),
    pos: existing.pos ?? clean(input.pos),
    example: existing.example ?? clean(input.example),
    exampleZh: existing.exampleZh ?? clean(input.exampleZh),
    context: existing.context ?? clean(input.context),
    aiExplanation: existing.aiExplanation ?? input.aiExplanation,
    tags: input.tags?.length ? input.tags : existing.tags,
    senses: fillList(existing.senses, input.senses),
    collocations: fillList(existing.collocations, input.collocations),
    phrases: fillList(existing.phrases, input.phrases),
    derivatives: fillList(existing.derivatives, input.derivatives),
    roots: fillList(existing.roots, input.roots),
    examples: fillList(existing.examples, input.examples),
    entryMeta: existing.entryMeta ?? input.entryMeta,
    deletedAt: undefined,
    updatedAt: now,
  })
}

/**
 * 存入单词本。
 *
 * 同名词条(忽略大小写)走合并而非新建:已人工填写的字段不被覆盖,
 * 只补齐缺失项——这样「阅读存词」不会冲掉用户在单词本里改过的释义。
 * 已删除的词条再次存入等同于主动恢复(清掉墓碑)。
 */
export async function saveWord(input: WordInput): Promise<{ note: Note; merged: boolean }> {
  const word = clean(input.word)?.slice(0, 80)
  if (!word) throw new Error('word is required')

  const now = new Date().toISOString()
  const key = wordKey(word)
  const existing = await db.notes
    .filter((n) => n.userId === LOCAL_USER_ID && wordKey(n.word) === key)
    .first()

  if (existing) {
    const merged = mergeWordEntries(existing, input, now)
    await db.notes.put(merged)
    return { note: merged, merged: true }
  }

  const note = buildNewWordNote(input, now)
  await db.notes.put(note)
  return { note, merged: false }
}

/** 软删除:保留墓碑,避免跨设备导入时被复活。 */
export async function deleteWord(id: string): Promise<void> {
  await db.notes.update(id, { deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
}

export async function updateWord(id: string, patch: Partial<Note>): Promise<void> {
  await db.notes.update(id, { ...patch, updatedAt: new Date().toISOString() })
}
