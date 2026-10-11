import Dexie, { type EntityTable } from 'dexie'
import type {
  AiCacheEntry,
  AiConversation,
  AnswerSheet,
  DictationRecord,
  Essay,
  EssayReview,
  ExamPaper,
  ImportJob,
  InkLayer,
  ListeningMaterial,
  MigrationSnapshot,
  Passage,
  PracticeRecord,
  Question,
  ReadingSegment,
  SearchRecord,
  Setting,
  StudySession,
  Topic,
  TranslationExercise,
  TranslationTopic,
  Note,
  ScanBatch,
  WordLink,
  WrongQuestion,
} from './types'

/**
 * 本地优先数据库(Web: IndexedDB / APK: Capacitor SQLite,见 M8 adapter)。
 * 主键统一为 UUID 字符串,便于导出/导入与后端同构。
 */
export const db = new Dexie('SmartEnglishPrep') as Dexie & {
  passages: EntityTable<Passage, 'id'>
  questions: EntityTable<Question, 'id'>
  topics: EntityTable<Topic, 'id'>
  translationTopics: EntityTable<TranslationTopic, 'id'>
  essays: EntityTable<Essay, 'id'>
  essayReviews: EntityTable<EssayReview, 'id'>
  practiceRecords: EntityTable<PracticeRecord, 'id'>
  wrongQuestions: EntityTable<WrongQuestion, 'id'>
  translationExercises: EntityTable<TranslationExercise, 'id'>
  notes: EntityTable<Note, 'id'>
  studySessions: EntityTable<StudySession, 'id'>
  aiConversations: EntityTable<AiConversation, 'id'>
  settings: EntityTable<Setting, 'key'>
  listeningMaterials: EntityTable<ListeningMaterial, 'id'>
  dictationRecords: EntityTable<DictationRecord, 'id'>
  importJobs: EntityTable<ImportJob, 'id'>
  wordLinks: EntityTable<WordLink, 'id'>
  examPapers: EntityTable<ExamPaper, 'id'>
  scanBatches: EntityTable<ScanBatch, 'id'>
  aiCache: EntityTable<AiCacheEntry, 'keyHash'>
  searchResults: EntityTable<SearchRecord, 'id'>
  answerSheets: EntityTable<AnswerSheet, 'id'>
  inkLayers: EntityTable<InkLayer, 'id'>
  readingSegments: EntityTable<ReadingSegment, 'id'>
  migrationSnapshots: EntityTable<MigrationSnapshot, 'id'>
}

db.version(1).stores({
  // 索引仅声明用于查询的字段;主键 id 不需要显式声明
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
})

// v2:翻译话题种子表(M4)
db.version(2).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
})

// v3:听力素材表(M5,音频 Blob 仅存本地)
db.version(3).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
})

// v4: 单词本扩展字段(M9:音标/释义/SRS/墓碑)
db.version(4).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
})

// v5: 听写记录表(M10)
db.version(5).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
})

// v6:导入作业表(M12:所有导入的预览与撤销底座)
db.version(6).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
  importJobs: 'id, userId, kind, createdAt, status',
})

// v7:单词关系表与试卷表(M13:星空图的边 + 整张试卷的骨架)
db.version(7).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
  importJobs: 'id, userId, kind, createdAt, status',
  wordLinks: 'id, userId, fromWord, toWord, relation, source',
  examPapers: 'id, userId, examType, createdAt',
  scanBatches: 'id, userId, createdAt',
})

// v8:AI 响应缓存表(M13:高频固定问题的本地命中)
db.version(8).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
  importJobs: 'id, userId, kind, createdAt, status',
  wordLinks: 'id, userId, fromWord, toWord, relation, source',
  examPapers: 'id, userId, examType, createdAt',
  scanBatches: 'id, userId, createdAt',
  aiCache: 'keyHash, kind, createdAt',
})

// v9:搜索历史表(M21:外部源结果仅存标题与摘要,不缓存全文;不进备份)
db.version(9).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
  importJobs: 'id, userId, kind, createdAt, status',
  wordLinks: 'id, userId, fromWord, toWord, relation, source',
  examPapers: 'id, userId, examType, createdAt',
  scanBatches: 'id, userId, createdAt',
  aiCache: 'keyHash, kind, createdAt',
  searchResults: 'id, userId, source, createdAt',
})

// v10:试卷答案库(M28:答案卷 + 结构化答案条目;页图片 Blob 仅存本地)
db.version(10).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
  importJobs: 'id, userId, kind, createdAt, status',
  wordLinks: 'id, userId, fromWord, toWord, relation, source',
  examPapers: 'id, userId, examType, createdAt',
  scanBatches: 'id, userId, createdAt',
  aiCache: 'keyHash, kind, createdAt',
  searchResults: 'id, userId, source, createdAt',
  answerSheets: 'id, userId, paperId, examType, createdAt',
})

// v11:试卷笔迹图层与阅读篇目(M29:手写作答 + 阅读裁剪;均为本地矢量/结构数据,不进 JSON 备份)
db.version(11).stores({
  passages: 'id, module, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
  importJobs: 'id, userId, kind, createdAt, status',
  wordLinks: 'id, userId, fromWord, toWord, relation, source',
  examPapers: 'id, userId, examType, createdAt',
  scanBatches: 'id, userId, createdAt',
  aiCache: 'keyHash, kind, createdAt',
  searchResults: 'id, userId, source, createdAt',
  answerSheets: 'id, userId, paperId, examType, createdAt',
  inkLayers: 'id, userId, paperId, [paperId+layerKey]',
  readingSegments: 'id, userId, paperId, seq',
})

// v12:三界面考试域(M30:passages/translationTopics/listeningMaterials 追加 examType 索引
// + 迁移快照表 migrationSnapshots)。历史数据的补字段不放进 upgrade 回调,
// 由 utils/domain-migration.ts 的一次性启动任务完成(快照 + 可回退,见执行计划 10.4 W7)。
db.version(12).stores({
  passages: 'id, module, examType, level, createdAt',
  questions: 'id, passageId, type',
  topics: 'id, examType, category',
  translationTopics: 'id, examType',
  essays: 'id, userId, topicId, createdAt',
  essayReviews: 'id, essayId, createdAt',
  practiceRecords: 'id, userId, questionId, passageId, module, isCorrect, createdAt',
  wrongQuestions: 'id, recordId, questionId, nextReviewAt, resolved',
  translationExercises: 'id, userId, createdAt',
  notes: 'id, userId, word, createdAt, updatedAt, nextReviewAt, starred, deletedAt',
  studySessions: 'id, userId, module, startAt',
  aiConversations: 'id, userId, roleMode, updatedAt',
  settings: 'key',
  listeningMaterials: 'id, userId, examType, createdAt',
  dictationRecords: 'id, userId, noteId, attemptId, isCorrect, createdAt',
  importJobs: 'id, userId, kind, createdAt, status',
  wordLinks: 'id, userId, fromWord, toWord, relation, source',
  examPapers: 'id, userId, examType, createdAt',
  scanBatches: 'id, userId, createdAt',
  aiCache: 'keyHash, kind, createdAt',
  searchResults: 'id, userId, source, createdAt',
  answerSheets: 'id, userId, paperId, examType, createdAt',
  inkLayers: 'id, userId, paperId, [paperId+layerKey]',
  readingSegments: 'id, userId, paperId, seq',
  migrationSnapshots: 'id, kind, createdAt',
})

/** 单用户模式下的固定 user_id,为多用户扩展预留。 */
export const LOCAL_USER_ID = 'local'

export function newId(): string {
  return crypto.randomUUID()
}
