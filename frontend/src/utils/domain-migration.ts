/**
 * M30 历史数据迁移(方案 B:历史行归入考试域,可回退;执行计划 10.4 W7)。
 *
 * 迁移不放进 Dexie upgrade 回调,而是做成一次性启动任务:
 * ① 先落一份 delta 快照(受影响行的 examType 写入值,不含行内容 / Blob);
 * ② 单事务批量补 examType(种子行按种子 JSON 的域标注归位,其余行归默认域);
 * ③ Dexie settings 打标记 `migration.m30-domain`(done / rolled-back);
 * ④ 设置页「回退迁移」:单事务按快照恢复(删除迁移写入的键)+ 置 rolled-back。
 *
 * 回退只动 examType:迁移后被用户手工改过归属的行不覆盖;
 * Blob(音频 / 图片)完全不参与迁移,不受影响。
 */

import { db, newId } from '@/db'
import type { ExamType, MigrationEntry, MigrationSnapshot, MigrationTable } from '@/db/types'
import readingSeeds from '@/seeds/reading-seeds.json'
import translationSeeds from '@/seeds/translation-topics.json'
import { LEGACY_DEFAULT_EXAM_TYPE } from '@/utils/exam-domain'

export const DOMAIN_MIGRATION_KEY = 'migration.m30-domain'
export const DOMAIN_MIGRATION_KIND = 'm30-domain'

export type DomainMigrationStatus = 'absent' | 'done' | 'rolled-back'

/** 参与迁移的三张表(其余表本就有域字段,或无域语义)。 */
export const MIGRATION_TABLES: readonly MigrationTable[] = [
  'passages',
  'translationTopics',
  'listeningMaterials',
]

export interface DomainMigrationInfo {
  status: DomainMigrationStatus
  /** 最近一次迁移影响的表行数(快照条目数);无快照为 0 */
  affected: number
}

/* ————— 纯函数(导出供单测) ————— */

export interface MigrationCandidate {
  table: MigrationTable
  id: string
  examType?: ExamType | null
}

/** 内置种子行的归域标注(旧安装的种子行不能被统一归入默认域,按种子 JSON 归位)。 */
export function seedExamTypeById(): Map<string, ExamType> {
  const map = new Map<string, ExamType>()
  for (const p of readingSeeds.passages) map.set(p.id, p.examType as ExamType)
  for (const t of translationSeeds.topics) map.set(t.id, t.examType as ExamType)
  return map
}

/** 缺 examType 的行 → delta 快照条目;已有域字段的行不迁移、不进快照。 */
export function collectMigrationEntries(
  candidates: readonly MigrationCandidate[],
  seedMap: ReadonlyMap<string, ExamType> = new Map(),
): MigrationEntry[] {
  const entries: MigrationEntry[] = []
  for (const row of candidates) {
    if (row.examType != null) continue
    entries.push({
      table: row.table,
      id: row.id,
      examType: seedMap.get(row.id) ?? LEGACY_DEFAULT_EXAM_TYPE,
    })
  }
  return entries
}

/**
 * 回退判定:某表内「当前值仍等于迁移写入值」的行 id。
 * 迁移后被手工改过归属的行不动,避免覆盖用户修改。
 */
export function rollbackTargets(
  entries: readonly MigrationEntry[],
  table: MigrationTable,
  rows: readonly { id: string; examType?: ExamType }[],
): string[] {
  const written = new Map(
    entries.filter((e) => e.table === table).map((e) => [e.id, e.examType] as const),
  )
  return rows
    .filter((row) => written.get(row.id) !== undefined && row.examType === written.get(row.id))
    .map((row) => row.id)
}

/* ————— Dexie 读写 ————— */

export async function getDomainMigrationStatus(): Promise<DomainMigrationStatus> {
  const row = await db.settings.get(DOMAIN_MIGRATION_KEY)
  if (!row) return 'absent'
  try {
    const value = JSON.parse(row.value) as unknown
    if (value === 'done' || value === 'rolled-back') return value
  } catch {
    // 脏值按未迁移处理
  }
  return 'absent'
}

async function setDomainMigrationStatus(status: 'done' | 'rolled-back'): Promise<void> {
  await db.settings.put({ key: DOMAIN_MIGRATION_KEY, value: JSON.stringify(status) })
}

async function latestSnapshot(): Promise<MigrationSnapshot | undefined> {
  const rows = await db.migrationSnapshots
    .where('kind')
    .equals(DOMAIN_MIGRATION_KIND)
    .sortBy('createdAt')
  return rows[rows.length - 1]
}

export async function getDomainMigrationInfo(): Promise<DomainMigrationInfo> {
  const status = await getDomainMigrationStatus()
  if (status === 'absent') return { status, affected: 0 }
  const snapshot = await latestSnapshot()
  return { status, affected: snapshot?.entries.length ?? 0 }
}

async function collectCandidates(): Promise<MigrationCandidate[]> {
  const [passages, topics, materials] = await Promise.all([
    db.passages.toArray(),
    db.translationTopics.toArray(),
    db.listeningMaterials.toArray(),
  ])
  return [
    ...passages.map((r) => ({ table: 'passages' as const, id: r.id, examType: r.examType })),
    ...topics.map((r) => ({ table: 'translationTopics' as const, id: r.id, examType: r.examType })),
    ...materials.map((r) => ({ table: 'listeningMaterials' as const, id: r.id, examType: r.examType })),
  ]
}

/** 执行迁移(单事务:快照 + 补字段 + 标记 done);条目为空也会打标记并落空快照。 */
export async function runDomainMigration(): Promise<{ migrated: number }> {
  const entries = collectMigrationEntries(await collectCandidates(), seedExamTypeById())
  const snapshot: MigrationSnapshot = {
    id: newId(),
    kind: DOMAIN_MIGRATION_KIND,
    createdAt: new Date().toISOString(),
    entries,
  }
  await db.transaction(
    'rw',
    [db.passages, db.translationTopics, db.listeningMaterials, db.migrationSnapshots, db.settings],
    async () => {
      await db.migrationSnapshots.put(snapshot)
      for (const table of MIGRATION_TABLES) {
        const store =
          table === 'passages'
            ? db.passages
            : table === 'translationTopics'
              ? db.translationTopics
              : db.listeningMaterials
        for (const entry of entries.filter((e) => e.table === table)) {
          await store.update(entry.id, { examType: entry.examType } as never)
        }
      }
      await setDomainMigrationStatus('done')
    },
  )
  return { migrated: entries.length }
}

/** 启动任务:仅在「未迁移」时执行一次;StrictMode 双调用由 inflight 去重。 */
let inflight: Promise<{ migrated: number } | null> | null = null

export function ensureDomainMigration(): Promise<{ migrated: number } | null> {
  inflight ??= (async () => {
    if ((await getDomainMigrationStatus()) !== 'absent') return null
    return runDomainMigration()
  })().finally(() => {
    inflight = null
  })
  return inflight
}

/** 回退迁移:按快照删除迁移写入的 examType 键 + 置 rolled-back。 */
export async function rollbackDomainMigration(): Promise<{ restored: number } | null> {
  if ((await getDomainMigrationStatus()) !== 'done') return null
  const snapshot = await latestSnapshot()
  if (!snapshot) return null

  async function revertRows<S extends { id: string; examType?: ExamType }>(
    table: MigrationTable,
    rows: readonly S[],
    put: (row: S) => Promise<unknown>,
  ): Promise<number> {
    const targets = new Set(rollbackTargets(snapshot!.entries, table, rows))
    let count = 0
    for (const row of rows) {
      if (!targets.has(row.id)) continue
      const next = { ...row }
      delete next.examType
      await put(next)
      count += 1
    }
    return count
  }

  let restored = 0
  await db.transaction(
    'rw',
    [db.passages, db.translationTopics, db.listeningMaterials, db.settings],
    async () => {
      restored += await revertRows('passages', await db.passages.toArray(), (r) => db.passages.put(r))
      restored += await revertRows('translationTopics', await db.translationTopics.toArray(), (r) =>
        db.translationTopics.put(r),
      )
      restored += await revertRows('listeningMaterials', await db.listeningMaterials.toArray(), (r) =>
        db.listeningMaterials.put(r),
      )
      await setDomainMigrationStatus('rolled-back')
    },
  )
  return { restored }
}

/** 回退后重新执行迁移(以当前库内状态生成新快照)。 */
export async function redoDomainMigration(): Promise<{ migrated: number }> {
  return runDomainMigration()
}