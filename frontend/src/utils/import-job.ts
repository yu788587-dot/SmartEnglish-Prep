import { db, LOCAL_USER_ID, newId } from '@/db'
import type { AffectedRow, ImportJob, ImportKind } from '@/db/types'
import { importJobSchema } from '@/schemas/import-job'

/**
 * 导入作业统一底座(M12)。
 *
 * 需求硬要求「所有导入类功能都必须有导入预览与撤销机制」——扫描 OCR(功能一)、
 * 试卷导入(功能三)、搜索导入(功能八)若各造一套,会出现三种互不相同的撤销
 * 语义。这里把四步流程钉死为唯一路径:
 *
 *   1. 校验  validateBatch(schema, rows) —— 整批 Zod,失败零写入
 *   2. 预览  由各模块自己的预览页渲染可编辑数据(不落库)
 *   3. 提交  runImport() —— 单事务写入 + 记录受影响行的 before 快照
 *   4. 撤销  undoImport() —— 反向事务:新增行删除,覆盖行还原旧值
 *
 * 任意一步失败都不会留下半成品数据。
 */

/** 撤销窗口:30 分钟。窗口内「最近导入」提供撤销入口,超时置灰。 */
export const UNDO_WINDOW_MS = 30 * 60 * 1000

/**
 * 允许被导入写入的表(白名单)。
 * 用白名单而非任意表名,防止调用方拼错表名时静默写入错误 store。
 */
const WRITABLE_TABLES = [
  'passages',
  'questions',
  'notes',
  'wordLinks',
  'examPapers',
  'scanBatches',
  'answerSheets',
  'listeningMaterials',
  'aiConversations',
  'settings',
] as const

export type WritableTable = (typeof WRITABLE_TABLES)[number]

export function isWritableTable(name: string): name is WritableTable {
  return (WRITABLE_TABLES as readonly string[]).includes(name)
}

export interface ImportWrite {
  table: WritableTable
  /** 主键值(notes/papers 为 id,settings 为 key) */
  id: string
  /** 待写入的最终值 */
  after: unknown
}

export interface ImportOutcome {
  job: ImportJob
  created: number
  updated: number
}

export class ImportJobError extends Error {
  constructor(public code: 'notFound' | 'alreadyUndone' | 'expired' | 'nothingToUndo') {
    super(code)
    this.name = 'ImportJobError'
  }
}

interface Store {
  get: (pk: string) => Promise<unknown | undefined>
  put: (value: never) => Promise<unknown>
  delete: (pk: string) => Promise<void>
}

function storeOf(table: WritableTable): Store {
  return db[table] as unknown as Store
}

/**
 * 步骤 3:事务化提交一次导入,并记录撤销所需信息。
 *
 * 写入与作业记录在同一事务内,任一条写入失败时整体回滚——包括 importJobs
 * 本身,因此不会留下「记录了但没写进去」或「写进去了没记录」的幽灵状态。
 *
 * 同一 (table,id) 的多条写入以最后一条为准(后写覆盖),快照取的是第一条
 * 写入前的原始值,保证撤销能一次回到导入前的状态。
 */
export async function runImport(args: {
  kind: ImportKind
  label: string
  writes: ImportWrite[]
  userId?: string
}): Promise<ImportOutcome> {
  const { kind, label, writes, userId = LOCAL_USER_ID } = args
  if (!writes.length) throw new ImportJobError('nothingToUndo')

  // 后写覆盖:同一主键只保留最后一条,但快照保留首次写入前的原值
  const ordered = new Map<string, ImportWrite>()
  for (const w of writes) ordered.set(`${w.table}::${w.id}`, w)
  const final = [...ordered.values()]

  const involved = [...new Set(final.map((w) => w.table))]
  const tables = [...involved.map((t) => db[t]), db.importJobs]

  const now = new Date()
  const job: ImportJob = {
    id: newId(),
    userId,
    kind,
    label,
    createdAt: now.toISOString(),
    undoableUntil: new Date(now.getTime() + UNDO_WINDOW_MS).toISOString(),
    affected: [],
    status: 'committed',
  }
  let created = 0
  let updated = 0

  await db.transaction('rw', tables, async () => {
    for (const w of final) {
      const store = storeOf(w.table)
      const before = (await store.get(w.id)) ?? null
      const row: AffectedRow = { table: w.table, id: w.id, before }
      job.affected.push(row)
      await store.put(w.after as never)
      if (before === null) created += 1
      else updated += 1
    }
    await db.importJobs.put(importJobSchema.parse(job))
  })

  return { job, created, updated }
}

/** 撤销是否仍在窗口内。传 now 便于测试。 */
export function isUndoable(job: Pick<ImportJob, 'status' | 'undoableUntil'>, now = Date.now()): boolean {
  return job.status === 'committed' && now <= Date.parse(job.undoableUntil)
}

/**
 * 步骤 4:回滚一次已提交的导入。
 *
 * 逆序还原,避免「先被覆盖的行」在还原时又被后续行覆盖回去。
 * 新增行(before === null)直接删除;被覆盖的行还原为旧值。
 */
export async function undoImport(jobId: string, now = Date.now()): Promise<ImportJob> {
  const job = await db.importJobs.get(jobId)
  if (!job) throw new ImportJobError('notFound')
  if (job.status === 'undone') throw new ImportJobError('alreadyUndone')
  if (now > Date.parse(job.undoableUntil)) throw new ImportJobError('expired')

  const rows = job.affected.filter((r) => isWritableTable(r.table))
  if (!rows.length) throw new ImportJobError('nothingToUndo')

  const tables = [...new Set(rows.map((r) => r.table as WritableTable))].map((t) => db[t])

  await db.transaction('rw', [...tables, db.importJobs], async () => {
    for (const row of [...rows].reverse()) {
      const store = storeOf(row.table as WritableTable)
      // == 覆盖 null 与 undefined 两种「无原始行」的写法
      if (row.before == null) await store.delete(row.id)
      else await store.put(row.before as never)
    }
    await db.importJobs.update(jobId, { status: 'undone' })
  })

  return { ...job, status: 'undone' }
}

/** 「最近导入」列表:新的在前。 */
export async function listRecentImports(userId = LOCAL_USER_ID, limit = 10): Promise<ImportJob[]> {
  const rows = await db.importJobs.where('userId').equals(userId).toArray()
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit)
}

/**
 * 清理过期作业:撤销窗口已过的记录没有回滚价值,但保留 createdAt/label
 * 作为审计线索。这里只回收「超出保留条数的已撤销记录」,避免表无限增长。
 */
export async function pruneImportJobs(userId = LOCAL_USER_ID, keep = 20): Promise<number> {
  const rows = await db.importJobs.where('userId').equals(userId).toArray()
  const stale = rows
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(keep)
    .filter((r) => r.status === 'undone')
  const ids = stale.map((r) => r.id)
  if (ids.length) await db.importJobs.bulkDelete(ids)
  return ids.length
}
