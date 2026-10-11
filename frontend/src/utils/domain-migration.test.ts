import { describe, expect, it } from 'vitest'
import type { MigrationEntry } from '@/db/types'
import { LEGACY_DEFAULT_EXAM_TYPE } from '@/utils/exam-domain'
import {
  collectMigrationEntries,
  rollbackTargets,
  seedExamTypeById,
  type MigrationCandidate,
} from './domain-migration'

describe('M30 迁移:种子归域表', () => {
  it('内置种子行按 JSON 标注归域(旧安装不能被统一归入默认域)', () => {
    const map = seedExamTypeById()
    expect(map.get('seed-p1')).toBe('ielts_t2')
    expect(map.get('seed-p2')).toBe('cet6')
    expect(map.get('seed-p3')).toBe('cet4')
    expect(map.get('trans-topic-1')).toBe('cet4')
    expect(map.get('trans-topic-2')).toBe('cet6')
    expect(map.get('trans-topic-3')).toBe('ielts_t2')
  })
})

describe('M30 迁移:delta 快照条目', () => {
  const rows: MigrationCandidate[] = [
    { table: 'passages', id: 'own-1', examType: undefined },
    { table: 'passages', id: 'seed-p1', examType: undefined },
    { table: 'passages', id: 'seed-p2', examType: undefined },
    { table: 'passages', id: 'already', examType: 'cet6' }, // 已有域字段:不迁移
    { table: 'listeningMaterials', id: 'mat-1', examType: null },
    { table: 'translationTopics', id: 'trans-topic-1', examType: undefined },
  ]

  it('只收集缺 examType 的行;种子行按种子域,其余归默认域', () => {
    const entries = collectMigrationEntries(rows, seedExamTypeById())
    expect(entries).toEqual([
      { table: 'passages', id: 'own-1', examType: LEGACY_DEFAULT_EXAM_TYPE },
      { table: 'passages', id: 'seed-p1', examType: 'ielts_t2' },
      { table: 'passages', id: 'seed-p2', examType: 'cet6' },
      { table: 'listeningMaterials', id: 'mat-1', examType: LEGACY_DEFAULT_EXAM_TYPE },
      { table: 'translationTopics', id: 'trans-topic-1', examType: 'cet4' },
    ])
  })

  it('无种子表时全部归默认域;已有域的行永不进快照(总数不变)', () => {
    const entries = collectMigrationEntries(rows)
    expect(entries.every((e) => e.examType === LEGACY_DEFAULT_EXAM_TYPE)).toBe(true)
    expect(entries.some((e) => e.id === 'already')).toBe(false)
    expect(entries.length).toBe(rows.length - 1)
  })
})

describe('M30 迁移:回退判定', () => {
  const entries: MigrationEntry[] = [
    { table: 'passages', id: 'a', examType: 'ielts_t2' },
    { table: 'passages', id: 'b', examType: 'cet6' },
    { table: 'listeningMaterials', id: 'a', examType: 'ielts_t2' },
  ]

  it('仅回退「当前值仍等于迁移写入值」的行;手工改过归属的不动', () => {
    const rows = [
      { id: 'a', examType: 'ielts_t2' as const }, // 与写入值一致 → 回退
      { id: 'b', examType: 'ielts_t1' as const }, // 迁移后被手工改过 → 不动
      { id: 'c', examType: undefined }, // 不在快照内(迁移后新增)→ 不动
    ]
    expect(rollbackTargets(entries, 'passages', rows)).toEqual(['a'])
  })

  it('按表隔离:同 id 不同表互不影响', () => {
    const rows = [{ id: 'a', examType: 'ielts_t2' as const }]
    expect(rollbackTargets(entries, 'listeningMaterials', rows)).toEqual(['a'])
    expect(rollbackTargets(entries, 'translationTopics', rows)).toEqual([])
  })
})