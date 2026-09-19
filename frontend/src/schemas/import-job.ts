import { z } from 'zod'

/**
 * 导入作业的 Zod Schema(M12)。
 *
 * 项目的导入铁律是「先校验、后写入」——因此这里只描述「作业」本身的结构,
 * 具体业务数据(试卷 / 单词 / 扫描文本)由各自的 schema 负责校验。
 * 一个 importJob 记录一次已经落地的导入,用于「最近导入」列表与撤销。
 */

export const importKindSchema = z.enum(['scan', 'paper', 'words', 'backup'])

export const affectedRowSchema = z.object({
  table: z.string().min(1),
  id: z.string().min(1),
  /** 提交前的行快照;null/undefined 表示本次新增——撤销时删除而非回滚 */
  before: z.unknown().nullish(),
})

export const importJobSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  kind: importKindSchema,
  label: z.string(),
  createdAt: z.string().min(1),
  /** 超过此时间后撤销入口置灰(过期不删记录,保留审计痕迹) */
  undoableUntil: z.string().min(1),
  affected: z.array(affectedRowSchema),
  status: z.enum(['committed', 'undone']),
})

export interface ValidationIssue {
  index: number
  path: string
  message: string
}

export type BatchValidation<T> = { ok: true; data: T[] } | { ok: false; issues: ValidationIssue[] }

/**
 * 整批校验:任何一行不合格即整体失败,不写入任何数据。
 *
 * 失败原因带行号与字段路径,直接对接 DataPage 既有的「拒绝原因列表」展示样式。
 * maxIssues 限制问题条数,避免几千行脏数据把预览页刷爆。
 */
export function validateBatch<T>(
  schema: z.ZodType<T>,
  rows: unknown[],
  maxIssues = 50,
): BatchValidation<T> {
  const data: T[] = []
  const issues: ValidationIssue[] = []

  rows.forEach((row, index) => {
    const parsed = schema.safeParse(row)
    if (parsed.success) {
      data.push(parsed.data)
      return
    }
    // 每行最多报 3 个问题,先报前面更致命的
    for (const issue of parsed.error.issues.slice(0, 3)) {
      issues.push({
        index,
        path: issue.path.join('.') || '(root)',
        message: issue.message,
      })
    }
  })

  if (issues.length) return { ok: false, issues: issues.slice(0, maxIssues) }
  return { ok: true, data }
}
