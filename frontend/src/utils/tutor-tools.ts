/**
 * M20:助教 Function calling 工具集。
 *
 * 五个本地工具(读 3 + 写 2),全部在本机执行、零外部请求:
 * - 读:list_recent_words / search_word / study_stats —— 直接执行,结果回传模型
 * - 写:add_word / mark_word_mastered —— 一律先出 diff 预览,用户确认后才执行
 *
 * 元数据与 diff 构造为纯函数(可单测);执行函数依赖 Dexie,不进单测。
 */

import { db, LOCAL_USER_ID, newId } from '@/db'
import type { Note } from '@/db/types'
import { wordKey } from '@/utils/words'

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
  /** 写操作必须先出 diff 预览并获用户确认 */
  write: boolean
}

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'list_recent_words',
    description: 'List the user\'s recently saved vocabulary entries (word, meaning, mastery).',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'max entries, default 10, max 20' } },
    },
    write: false,
  },
  {
    name: 'search_word',
    description: 'Look up one word in the user\'s local vocabulary notebook by exact (case-insensitive) match.',
    parameters: {
      type: 'object',
      properties: { word: { type: 'string', description: 'the word to look up' } },
      required: ['word'],
    },
    write: false,
  },
  {
    name: 'study_stats',
    description: 'Get local study statistics: total/due/mastered word counts and starred count.',
    parameters: { type: 'object', properties: {} },
    write: false,
  },
  {
    name: 'add_word',
    description:
      'Save a new word to the user\'s vocabulary notebook. WRITE operation — a diff preview is shown to the user for confirmation first.',
    parameters: {
      type: 'object',
      properties: {
        word: { type: 'string' },
        meaning: { type: 'string', description: 'brief meaning, ideally with part of speech' },
        pos: { type: 'string', description: 'part of speech like n./v./adj.' },
        phonetic: { type: 'string', description: 'IPA without slashes' },
      },
      required: ['word'],
    },
    write: true,
  },
  {
    name: 'mark_word_mastered',
    description:
      'Set one word\'s mastery to 5 (mastered). WRITE operation — a diff preview is shown to the user for confirmation first.',
    parameters: {
      type: 'object',
      properties: { word: { type: 'string' } },
      required: ['word'],
    },
    write: true,
  },
]

/** OpenAI function calling 工具定义。 */
export function openaiToolDefs(): unknown[] {
  return TOOL_SPECS.map((s) => ({
    type: 'function',
    function: { name: s.name, description: s.description, parameters: s.parameters },
  }))
}

export function toolSpecOf(name: string): ToolSpec | undefined {
  return TOOL_SPECS.find((s) => s.name === name)
}

/** 宽容解析模型给出的 arguments JSON(截取首尾大括号)。解析失败返回 {}。 */
export function parseToolArgs(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return {}
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1))
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/* ————— diff 预览(纯) ————— */

export interface DiffRow {
  field: string
  before: string
  after: string
}

export interface DiffPreview {
  /** 工具名 */
  tool: string
  /** 人类可读标题,如「存入单词本:expand」 */
  title: string
  rows: DiffRow[]
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v)
}

/**
 * 构造写操作的 diff 预览(不执行)。
 * add_word:全部为新增字段;mark_word_mastered:mastery before→5。
 * 参数缺失(word 为空)返回 null,调用方以 "invalid arguments" 回传模型。
 */
export function buildDiffPreview(
  name: string,
  args: Record<string, unknown>,
  existing?: Pick<Note, 'word' | 'mastery'> | null,
): DiffPreview | null {
  if (name === 'add_word') {
    const word = str(args.word)
    if (!word) return null
    const rows: DiffRow[] = [{ field: 'word', before: '—', after: word }]
    const meaning = str(args.meaning)
    const pos = str(args.pos)
    const phonetic = str(args.phonetic)
    if (meaning) rows.push({ field: 'meaning', before: '—', after: meaning })
    if (pos) rows.push({ field: 'pos', before: '—', after: pos })
    if (phonetic) rows.push({ field: 'phonetic', before: '—', after: phonetic })
    return { tool: name, title: `存入单词本:${word}`, rows }
  }
  if (name === 'mark_word_mastered') {
    const word = str(args.word)
    if (!word) return null
    return {
      tool: name,
      title: `标记已掌握:${word}`,
      rows: [
        { field: 'word', before: str(existing?.word ?? word), after: word },
        { field: 'mastery', before: String(existing?.mastery ?? 0), after: '5' },
      ],
    }
  }
  return null
}

/* ————— 执行(依赖 Dexie,不进单测) ————— */

function clip(v: string, max = 2000): string {
  return v.length > max ? `${v.slice(0, max)}…` : v
}

/** 执行读工具,返回回传给模型的内容(JSON 字符串)。未知工具返回错误提示。 */
export async function executeReadTool(name: string, args: Record<string, unknown>): Promise<string> {
  if (name === 'list_recent_words') {
    const limitRaw = typeof args.limit === 'number' ? Math.floor(args.limit) : 10
    const limit = Math.max(1, Math.min(20, limitRaw))
    const notes = await db.notes
      .filter((n) => n.userId === LOCAL_USER_ID && !n.deletedAt)
      .reverse()
      .sortBy('updatedAt')
    const rows = notes
      .slice(0, limit)
      .map((n) => ({ word: n.word, meaning: n.meaning ?? '', mastery: n.mastery ?? 0 }))
    return clip(JSON.stringify({ entries: rows }))
  }
  if (name === 'search_word') {
    const key = wordKey(str(args.word))
    if (!key) return JSON.stringify({ found: false })
    const note = await db.notes
      .filter((n) => n.userId === LOCAL_USER_ID && !n.deletedAt && wordKey(n.word) === key)
      .first()
    if (!note) return JSON.stringify({ found: false })
    return clip(
      JSON.stringify({
        found: true,
        word: note.word,
        phonetic: note.phonetic ?? '',
        pos: note.pos ?? '',
        meaning: note.meaning ?? '',
        example: note.example ?? '',
        mastery: note.mastery ?? 0,
      }),
    )
  }
  if (name === 'study_stats') {
    const notes = await db.notes.filter((n) => n.userId === LOCAL_USER_ID && !n.deletedAt).toArray()
    const now = Date.now()
    const due = notes.filter((n) => n.nextReviewAt && Date.parse(n.nextReviewAt) <= now).length
    const mastered = notes.filter((n) => (n.mastery ?? 0) >= 5).length
    const starred = notes.filter((n) => n.starred).length
    return clip(JSON.stringify({ totalNotes: notes.length, due, mastered, starred }))
  }
  return JSON.stringify({ error: `unknown tool ${name}` })
}

/** 执行写工具(必须在用户确认 diff 预览后才调用),返回回传给模型的内容。 */
export async function performWriteTool(name: string, args: Record<string, unknown>): Promise<string> {
  if (name === 'add_word') {
    const word = str(args.word).slice(0, 80)
    if (!word) return JSON.stringify({ ok: false, error: 'word is required' })
    const key = wordKey(word)
    const existing = await db.notes
      .filter((n) => n.userId === LOCAL_USER_ID && wordKey(n.word) === key)
      .first()
    if (existing) {
      // 合并缺失字段,不覆盖人工内容
      const now = new Date().toISOString()
      const merged: Note = {
        ...existing,
        phonetic: existing.phonetic ?? (str(args.phonetic) || undefined),
        meaning: existing.meaning ?? (str(args.meaning) || undefined),
        pos: existing.pos ?? (str(args.pos) || undefined),
        deletedAt: undefined,
        updatedAt: now,
      }
      await db.notes.put(merged)
      return JSON.stringify({ ok: true, merged: true, word: merged.word })
    }
    const now = new Date().toISOString()
    const note: Note = {
      id: newId(),
      userId: LOCAL_USER_ID,
      word,
      phonetic: str(args.phonetic) || undefined,
      meaning: str(args.meaning) || undefined,
      pos: str(args.pos) || undefined,
      tags: ['tutor'],
      source: 'manual',
      starred: false,
      mastery: 0,
      reviewCount: 0,
      dictationWrong: 0,
      createdAt: now,
      updatedAt: now,
    }
    await db.notes.put(note)
    return JSON.stringify({ ok: true, merged: false, word: note.word })
  }
  if (name === 'mark_word_mastered') {
    const key = wordKey(str(args.word))
    if (!key) return JSON.stringify({ ok: false, error: 'word is required' })
    const note = await db.notes
      .filter((n) => n.userId === LOCAL_USER_ID && !n.deletedAt && wordKey(n.word) === key)
      .first()
    if (!note) return JSON.stringify({ ok: false, error: 'word not found' })
    await db.notes.update(note.id, { mastery: 5, updatedAt: new Date().toISOString() })
    return JSON.stringify({ ok: true, word: note.word, mastery: 5 })
  }
  return JSON.stringify({ error: `unknown write tool ${name}` })
}
