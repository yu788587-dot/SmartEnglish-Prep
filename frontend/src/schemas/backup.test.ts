import { describe, expect, it } from 'vitest'
import { APP_ID, BACKUP_TABLE_KEYS, SCHEMA_VERSION, SUPPORTED_SCHEMA_VERSIONS, backupFileSchema } from './backup'

/** M28:备份契约 v4 的兼容性(旧版可读 / 新版结构校验 / 答案条目拒绝脏数据)。 */
function baseData() {
  return {
    passages: [],
    questions: [],
    topics: [],
    essays: [],
    essayReviews: [],
    practiceRecords: [],
    wrongQuestions: [],
    translationExercises: [],
    notes: [],
    studySessions: [],
    aiConversations: [],
    settings: [],
  }
}

function fileWith(schemaVersion: number, data: Record<string, unknown>) {
  return { app: APP_ID, schemaVersion, exportedAt: '2026-10-11T00:00:00.000Z', data }
}

describe('备份契约版本', () => {
  it('当前版本为 4,且 1–4 均可导入', () => {
    expect(SCHEMA_VERSION).toBe(4)
    expect([...SUPPORTED_SCHEMA_VERSIONS]).toEqual([1, 2, 3, 4])
  })

  it('answerSheets 是备份表之一(DataPage 表格文案对齐)', () => {
    expect(BACKUP_TABLE_KEYS).toContain('answerSheets')
  })
})

describe('backupFileSchema 兼容性', () => {
  it('v3 旧备份(无 answerSheets 键)仍可导入,缺省为空数组', () => {
    const parsed = backupFileSchema.safeParse(fileWith(3, baseData()))
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.data.answerSheets).toEqual([])
  })

  it('v1 旧备份仍可导入', () => {
    expect(backupFileSchema.safeParse(fileWith(1, baseData())).success).toBe(true)
  })

  it('v4 备份带答案卷时通过校验', () => {
    const sheet = {
      id: 'a1',
      userId: 'local',
      title: '六级答案',
      examType: 'cet6',
      source: 'file',
      paperId: 'p1',
      isDefault: true,
      createdAt: '2026-10-11T00:00:00.000Z',
      // 导出时已剥离 imageBlob:只剩结构性 blocks
      pages: [{ index: 0, blocks: [{ kind: 'passage', text: '1. A' }] }],
      items: [{ id: 'i1', number: '1', answer: 'A', kind: 'mcq', points: 1 }],
    }
    const parsed = backupFileSchema.safeParse(
      fileWith(4, { ...baseData(), answerSheets: [sheet] }),
    )
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.data.answerSheets[0].items[0].answer).toBe('A')
  })

  it('答案条目缺题号/答案时整份备份被拒绝(先校验后写入)', () => {
    const bad = {
      id: 'a1',
      userId: 'local',
      title: '坏答案',
      examType: 'cet6',
      source: 'file',
      createdAt: '2026-10-11T00:00:00.000Z',
      pages: [],
      items: [{ id: 'i1', number: '1' }],
    }
    const parsed = backupFileSchema.safeParse(fileWith(4, { ...baseData(), answerSheets: [bad] }))
    expect(parsed.success).toBe(false)
  })

  it('未支持的高版本被拒绝', () => {
    expect(backupFileSchema.safeParse(fileWith(99, baseData())).success).toBe(false)
  })
})