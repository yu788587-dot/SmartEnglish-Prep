import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isUndoable } from './import-job'
import { importJobSchema, validateBatch } from '@/schemas/import-job'
import type { ImportJob } from '@/db/types'

/** 撤销窗口判定是纯逻辑,单测覆盖窗口内 / 超时 / 已撤销三种状态。 */
describe('isUndoable', () => {
  const base: ImportJob = {
    id: 'job-1',
    userId: 'local',
    kind: 'scan',
    label: '扫描批次 · 3 页',
    createdAt: '2026-01-01T00:00:00.000Z',
    undoableUntil: '2026-01-01T00:30:00.000Z',
    affected: [{ table: 'notes', id: 'n1', before: null }],
    status: 'committed',
  }

  it('窗口内可撤销', () => {
    expect(isUndoable(base, Date.parse('2026-01-01T00:29:00.000Z'))).toBe(true)
  })

  it('恰好到期的瞬间仍可撤销(<=)', () => {
    expect(isUndoable(base, Date.parse('2026-01-01T00:30:00.000Z'))).toBe(true)
  })

  it('超过窗口不可撤销', () => {
    expect(isUndoable(base, Date.parse('2026-01-01T00:30:01.000Z'))).toBe(false)
  })

  it('已撤销过的作业不可重复撤销', () => {
    expect(isUndoable({ ...base, status: 'undone' }, Date.parse('2026-01-01T00:01:00.000Z'))).toBe(
      false,
    )
  })
})

describe('validateBatch', () => {
  const rowSchema = z.object({ word: z.string().min(1), meaning: z.string().nullish() })

  it('全部合格则返回解析后的数据', () => {
    const res = validateBatch(rowSchema, [{ word: 'derive' }, { word: 'adapt', meaning: '适应' }])
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.data.map((d) => d.word)).toEqual(['derive', 'adapt'])
  })

  it('含不合格行时整体失败,不返回任何数据', () => {
    const res = validateBatch(rowSchema, [{ word: 'derive' }, { word: '' }])
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.issues[0].index).toBe(1)
      expect(res.issues[0].path).toBe('word')
    }
  })

  it('空批次视为合格', () => {
    expect(validateBatch(rowSchema, []).ok).toBe(true)
  })

  it('问题条数受 maxIssues 限制,避免脏数据刷爆预览页', () => {
    const rows = Array.from({ length: 40 }, () => ({ word: '' }))
    const res = validateBatch(rowSchema, rows, 5)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.issues).toHaveLength(5)
  })
})

describe('importJobSchema', () => {
  const job: ImportJob = {
    id: 'job-1',
    userId: 'local',
    kind: 'words',
    label: '搜索导入 · 6 词',
    createdAt: '2026-01-01T00:00:00.000Z',
    undoableUntil: '2026-01-01T00:30:00.000Z',
    affected: [{ table: 'notes', id: 'n1', before: { word: 'old' } }],
    status: 'committed',
  }

  it('接受合法的作业记录', () => {
    expect(importJobSchema.safeParse(job).success).toBe(true)
  })

  it('拒绝未知 kind', () => {
    expect(importJobSchema.safeParse({ ...job, kind: 'mystery' }).success).toBe(false)
  })

  it('兼容早期缺 before 键的记录', () => {
    const legacy = {
      ...job,
      affected: [{ table: 'notes', id: 'n1' }],
    }
    expect(importJobSchema.safeParse(legacy).success).toBe(true)
  })
})
