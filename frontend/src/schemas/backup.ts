import { z } from 'zod'

/** 备份文件与各表记录的 Zod Schema(执行计划 6.2)。导入必须"先校验、后写入"。 */

export const SCHEMA_VERSION = 6

/**
 * 可导入的备份版本。
 * v2 起 notes 带音标/释义/SRS/墓碑;v3 起新增 wordLinks(单词关系);v4 起新增
 * answerSheets(答案库的结构性答案;页图片 Blob 不进备份);v5 起 passages /
 * translationExercises 带可选 examType(考试域分域,M30);v6 起 notes 带结构化
 * 词条字段(senses/collocations/…/entryMeta,M39,全部 nullish)。旧版归档仍须可读。
 */
export const SUPPORTED_SCHEMA_VERSIONS = [1, 2, 3, 4, 5, SCHEMA_VERSION] as const
export const APP_ID = 'SmartEnglish-Prep'

const iso = z.string().min(1)
const idField = z.string().min(1)

export const passageSchema = z.object({
  id: idField,
  title: z.string(),
  module: z.string(),
  level: z.string(),
  contentMd: z.string(),
  source: z.string().nullish(),
  createdAt: iso,
  /** v5 新增(可选):考试域类型;v1–v4 备份缺省,导入时归默认域 */
  examType: z.string().nullish(),
})

export const questionSchema = z.object({
  id: idField,
  passageId: idField,
  type: z.string(),
  stem: z.string(),
  options: z.unknown(),
  answer: z.string(),
  explanation: z.string().nullish(),
  order: z.number(),
})

export const topicSchema = z.object({
  id: idField,
  examType: z.string(),
  prompt: z.string(),
  category: z.string().nullish(),
})

export const essaySchema = z.object({
  id: idField,
  userId: idField,
  topicId: z.string().nullish(),
  prompt: z.string().nullish(),
  content: z.string(),
  wordCount: z.number(),
  createdAt: iso,
  updatedAt: iso,
})

export const essayReviewSchema = z.object({
  id: idField,
  essayId: idField,
  model: z.string(),
  scores: z.unknown(),
  overall: z.number(),
  feedback: z.unknown(),
  summary: z.string().nullish(),
  createdAt: iso,
})

export const practiceRecordSchema = z.object({
  id: idField,
  userId: idField,
  questionId: idField,
  passageId: idField,
  module: z.string(),
  attemptId: z.string(),
  userAnswer: z.unknown(),
  isCorrect: z.boolean(),
  durationS: z.number(),
  createdAt: iso,
})

export const wrongQuestionSchema = z.object({
  id: idField,
  userId: idField,
  recordId: idField,
  questionId: idField,
  reviewCount: z.number(),
  nextReviewAt: z.string().nullish(),
  resolved: z.boolean(),
})

export const translationExerciseSchema = z.object({
  id: idField,
  userId: idField,
  sourceText: z.string(),
  refTranslation: z.string().nullish(),
  userTranslation: z.string(),
  aiFeedback: z.unknown().nullish(),
  createdAt: iso,
  /** v5 新增(可选):考试域类型;v1–v4 备份缺省,读取侧按默认域回落 */
  examType: z.string().nullish(),
})

export const noteSchema = z.object({
  id: idField,
  userId: idField,
  word: z.string(),
  /** M9 起新增;v1 备份中没有这些键,故一律 nullish */
  phonetic: z.string().nullish(),
  meaning: z.string().nullish(),
  pos: z.string().nullish(),
  example: z.string().nullish(),
  exampleZh: z.string().nullish(),
  context: z.string().nullish(),
  aiExplanation: z.unknown().nullish(),
  tags: z.array(z.string()).nullish(),
  source: z.string().nullish(),
  starred: z.boolean().nullish(),
  mastery: z.number().nullish(),
  reviewCount: z.number().nullish(),
  lastReviewedAt: z.string().nullish(),
  nextReviewAt: z.string().nullish(),
  dictationWrong: z.number().nullish(),
  createdAt: iso,
  updatedAt: z.string().nullish(),
  deletedAt: z.string().nullish(),
  /** M13 新增:母词归属与关系抓取时间 */
  derivedOf: z.string().nullish(),
  linkFetchedAt: z.string().nullish(),
  /** v6 新增(M39):结构化词条字段,全部可选;v1–v5 备份缺省 */
  senses: z
    .array(
      z.object({
        pos: z.string(),
        meaningZh: z.string(),
        meaningEn: z.string().nullish(),
      }),
    )
    .nullish(),
  collocations: z.array(z.string()).nullish(),
  phrases: z.array(z.string()).nullish(),
  derivatives: z.array(z.string()).nullish(),
  roots: z.array(z.string()).nullish(),
  examples: z
    .array(
      z.object({
        en: z.string(),
        zh: z.string().nullish(),
      }),
    )
    .nullish(),
  entryMeta: z
    .object({
      source: z.string(),
      model: z.string().nullish(),
      confidence: z.string().nullish(),
      enrichedAt: z.string().nullish(),
      pageTitle: z.string().nullish(),
    })
    .nullish(),
})

/** M13:单词关系。ai 与 manual 的来源不可被规则覆盖。 */
export const wordLinkSchema = z.object({
  id: idField,
  userId: idField,
  fromWord: z.string(),
  toWord: z.string(),
  relation: z.string(),
  source: z.string(),
  confidence: z.number().nullish(),
  createdAt: iso,
})

export const dictationRecordSchema = z.object({
  id: idField,
  userId: idField,
  noteId: idField,
  attemptId: idField,
  userAnswer: z.string(),
  isCorrect: z.boolean(),
  createdAt: iso,
})

/** M28:答案库。页对象只保留结构性 blocks(图片 Blob 不进 JSON,与试卷页口径一致)。 */
export const answerItemSchema = z.object({
  id: idField,
  number: z.string(),
  answer: z.string(),
  kind: z.string().nullish(),
  points: z.number().nullish(),
  /** 位置框:值域 0–1 的页面相对比例(M29 逐题裁图用,可选) */
  box: z
    .object({
      page: z.number(),
      x: z.number(),
      y: z.number(),
      w: z.number(),
      h: z.number(),
    })
    .nullish(),
})

export const answerSheetPageSchema = z.object({
  index: z.number(),
  blocks: z.array(
    z.object({
      kind: z.string(),
      text: z.string(),
      refId: z.string().nullish(),
    }),
  ),
})

export const answerSheetSchema = z.object({
  id: idField,
  userId: idField,
  title: z.string(),
  examType: z.string(),
  source: z.string(),
  paperId: z.string().nullish(),
  isDefault: z.boolean().nullish(),
  createdAt: iso,
  pages: z.array(answerSheetPageSchema).default([]),
  items: z.array(answerItemSchema).default([]),
})

export const aiCacheEntrySchema = z.object({
  keyHash: z.string().min(1),
  kind: z.string(),
  payload: z.unknown(),
  createdAt: iso,
  hits: z.number(),
})

export const studySessionSchema = z.object({
  id: idField,
  userId: idField,
  module: z.string(),
  startAt: iso,
  durationS: z.number(),
})

export const aiConversationSchema = z.object({
  id: idField,
  userId: idField,
  roleMode: z.string(),
  messages: z.unknown(),
  updatedAt: iso,
})

export const settingSchema = z.object({
  key: z.string(),
  value: z.string(),
})

/** 备份文件结构(6.2)。AI 配置的 apiKey 导出时被抹除(隐私),导入时空值不覆盖本地。 */
export const backupFileSchema = z.object({
  app: z.literal(APP_ID),
  schemaVersion: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(SCHEMA_VERSION),
  ]),
  exportedAt: iso,
  data: z.object({
    passages: z.array(passageSchema),
    questions: z.array(questionSchema),
    topics: z.array(topicSchema),
    essays: z.array(essaySchema),
    essayReviews: z.array(essayReviewSchema),
    practiceRecords: z.array(practiceRecordSchema),
    wrongQuestions: z.array(wrongQuestionSchema),
    translationExercises: z.array(translationExerciseSchema),
    notes: z.array(noteSchema),
    // v2 新增表:旧版备份里没有这个键,缺省为空数组以便继续导入
    dictationRecords: z.array(dictationRecordSchema).default([]),
    // v3 新增表:单词关系。纯数据,可安全进 JSON。
    // examPapers / scanBatches 不进备份——它们的页对象可携带 Blob(与
    // listeningMaterials 同一处置原则),跨设备请从原始文件重新导入。
    wordLinks: z.array(wordLinkSchema).default([]),
    // v4 新增表:答案库的结构性答案(题号/答案/条目)。页图片 Blob 已在导出时
    // 剥离(见 utils/answer-sheet.ts 的 answerSheetForBackup),故可安全进 JSON。
    answerSheets: z.array(answerSheetSchema).default([]),
    studySessions: z.array(studySessionSchema),
    aiConversations: z.array(aiConversationSchema),
    settings: z.array(settingSchema),
  }),
})

export type BackupFile = z.infer<typeof backupFileSchema>
export type BackupData = BackupFile['data']

export const BACKUP_TABLE_KEYS = [
  'passages',
  'questions',
  'topics',
  'essays',
  'essayReviews',
  'practiceRecords',
  'wrongQuestions',
  'translationExercises',
  'notes',
  'dictationRecords',
  'wordLinks',
  'answerSheets',
  'studySessions',
  'aiConversations',
  'settings',
] as const

export type BackupTableKey = (typeof BACKUP_TABLE_KEYS)[number]
