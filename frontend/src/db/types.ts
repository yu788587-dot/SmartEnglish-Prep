/** 与 docs/执行计划.md 第 3 节 ER 图同构;字段注释略,详见执行计划。 */

export type Module = 'reading' | 'writing' | 'translation' | 'listening'

export interface Passage {
  id: string
  title: string
  module: Module
  level: string
  contentMd: string
  source?: string
  createdAt: string // ISO datetime
  /**
   * M30:所属考试域类型。迁移前历史行可能缺失(读取侧按默认域回落);
   * 写入侧(种子/迁移/新导入)都会补齐。
   */
  examType?: ExamType
}

export type QuestionType = 'mcq' | 'tfng' | 'match' | 'gap'

export interface Question {
  id: string
  passageId: string
  type: QuestionType
  stem: string
  options: unknown // { key: string; text: string }[] 或匹配对,按题型解析
  answer: string
  explanation?: string
  order: number
}

export type ExamType = 'ielts_t2' | 'ielts_t1' | 'cet4' | 'cet6'

export interface Topic {
  id: string
  examType: ExamType
  prompt: string
  category?: string
}

export interface Essay {
  id: string
  userId: string
  topicId?: string
  prompt?: string
  content: string
  wordCount: number
  createdAt: string
  updatedAt: string
}

export interface EssayReview {
  id: string
  essayId: string
  model: string
  /** 雅思: {TR,CC,LR,GRA}; CET: {band, notes} */
  scores: unknown
  overall: number
  /** 逐句结构化反馈,见执行计划 6.1 */
  feedback: unknown
  summary?: string
  createdAt: string
}

export interface PracticeRecord {
  id: string
  userId: string
  questionId: string
  passageId: string
  module: Module
  /** 一次交卷产生的所有记录共享同一 attemptId,用于统计每次得分 */
  attemptId: string
  userAnswer: unknown
  isCorrect: boolean
  durationS: number
  createdAt: string
  /** M29:试卷判分的作答来源(题库练习无该字段);备份导入时会被 schema 剥离,不影响判分结果 */
  gradedBy?: 'cloud' | 'manual' | 'auto'
  /** M29:人工纠错前的识别原文(留痕) */
  recognized?: string
}

export interface WrongQuestion {
  id: string
  userId: string
  recordId: string
  questionId: string
  reviewCount: number
  nextReviewAt?: string
  resolved: boolean
}

export interface ListeningCue {
  start: number | null // 秒;纯文本字幕未钉起点时为 null
  end: number | null
  text: string
}

export interface ListeningMaterial {
  id: string
  userId: string
  title: string
  audioName: string
  audioBlob: Blob // 仅存本地设备;体积原因不进 JSON 备份
  durationS: number | null
  cues: ListeningCue[]
  createdAt: string
  /** M30:所属考试域类型;迁移前历史行可能缺失(读取侧按默认域回落) */
  examType?: ExamType
  /** M26:ASR 识别元数据;手工导入字幕的材料没有该字段 */
  asr?: {
    engine: 'local' | 'cloud'
    /** 本地为 whisper 仓库名,云端为服务商模型名 */
    model: string
    recognizedAt: string
    durationMs: number
  }
}

export interface TranslationTopic {
  id: string
  title: string
  sourceText: string
  refTranslation: string
  /** M30:所属考试域类型;迁移前历史行可能缺失(读取侧按默认域回落) */
  examType?: ExamType
}

export interface TranslationExercise {
  id: string
  userId: string
  sourceText: string
  refTranslation?: string
  userTranslation: string
  aiFeedback?: unknown
  createdAt: string
  /** M30:所属考试域类型(新练习写入;历史行缺失时按默认域回落) */
  examType?: ExamType
}

// ——— M39:扫描多模态导入的结构化词条字段(全部可选,旧数据零迁移) ———

/** 单条义项:词性 + 释义(中/英可选) */
export interface WordSense {
  /** 词性缩写,如 n. / vt. / a. / ad. */
  pos: string
  meaningZh: string
  meaningEn?: string
}

/** 例句:英文必填,译文可选 */
export interface WordExample {
  en: string
  zh?: string
}

/** 词条来源元信息(scan-vision = 扫描多模态;ai = 助教补全;manual = 手动) */
export interface NoteEntryMeta {
  source: 'scan-vision' | 'ai' | 'manual'
  /** 识别/生成时的模型名(scan-vision / ai) */
  model?: string
  /** 模型自报置信档(scan-vision) */
  confidence?: 'high' | 'medium' | 'low'
  /** 结构化字段写入时间 */
  enrichedAt?: string
  /** 来源书页标题(如 WORD LIST 19) */
  pageTitle?: string
}

export interface Note {
  id: string
  userId: string
  word: string
  /** 音标(IPA,不含斜杠);优先取 AI 透视镜结果 */
  phonetic?: string
  /** 简明中文释义;取自 AI 结果的首个义项,可手改 */
  meaning?: string
  /** 词性,如 n. / v. / adj. */
  pos?: string
  /** 例句(英文) */
  example?: string
  /** 例句译文 */
  exampleZh?: string
  context?: string
  aiExplanation?: unknown
  tags?: string[]
  /** 来源模块:reading / writing / translation / manual */
  source?: string
  /** M39:多义项(canonical;读取侧优先于 pos/meaning 兼容字段) */
  senses?: WordSense[]
  /** M39:搭配,最多 6 */
  collocations?: string[]
  /** M39:短语,最多 6 */
  phrases?: string[]
  /** M39:派生词,最多 8 */
  derivatives?: string[]
  /** M39:词根/词缀说明,最多 4 */
  roots?: string[]
  /** M39:例句,最多 2 */
  examples?: WordExample[]
  /** M39:结构化字段来源元信息 */
  entryMeta?: NoteEntryMeta
  /** 星标:优先进入复习与听写队列 */
  starred?: boolean
  /** SRS 档位 0–5;0 = 陌生,5 = 已掌握 */
  mastery?: number
  reviewCount?: number
  lastReviewedAt?: string
  nextReviewAt?: string
  /** 听写累计错误次数,用于「常错词」排序 */
  dictationWrong?: number
  createdAt: string
  /** 增量合并依据;旧记录缺失时一律回落到 createdAt */
  updatedAt?: string
  /** 软删除墓碑:跨设备导入时不会「复活」已删词条 */
  deletedAt?: string
  /** 母词 note id:衍生词详情页据此提供「返回母词」 */
  derivedOf?: string
  /** 关系数据(衍生词/同根/近义)的抓取时间;非空则不再重复请求模型 */
  linkFetchedAt?: string
}

// ——— M13:单词关系(星空图的边) ———

export type WordRelation = 'derivative' | 'cognate' | 'synonym' | 'antonym' | 'collocation'

/** 关系来源:ai = 模型生成,rule = 后缀规则兜底,manual = 用户标注。后两者不可被 ai 覆盖。 */
export type WordLinkSource = 'ai' | 'rule' | 'manual'

export interface WordLink {
  id: string
  userId: string
  /** 归一化前的原始词条(展示用);查重用 wordKey() */
  fromWord: string
  toWord: string
  relation: WordRelation
  source: WordLinkSource
  confidence?: number
  createdAt: string
}

// ——— M13:试卷(整张呈现) ———

export type PaperBlockKind = 'heading' | 'instructions' | 'passage' | 'question' | 'image'

export interface PaperBlock {
  kind: PaperBlockKind
  text: string
  /** 题块 → questions.id;篇章块 → passages.id */
  refId?: string
}

export interface PaperSection {
  id: string
  title: string
  /** 题型标签,如 单选 / 判断 / 匹配 / 填空 */
  kind?: string
  /** 覆盖的 block 下标区间(左闭右闭) */
  blockRange: [number, number]
}

export interface PaperPage {
  index: number
  /** 扫描原卷图片;有则整卷视图渲染原图,得到真正的 1:1 原件感 */
  imageBlob?: Blob
  blocks: PaperBlock[]
}

export interface ExamPaper {
  id: string
  userId: string
  title: string
  examType: ExamType
  source?: string
  createdAt: string
  pages: PaperPage[]
  sections: PaperSection[]
}

// ——— M28:试卷答案库(判分数据前置,供 M29 取答案) ———

/** 答案来源:scan = 扫描页拍摄链路;album = 相册选图;file = 文件选择 */
export type AnswerSource = 'scan' | 'album' | 'file'

/** 结构化答案条目;box 为可选位置框(M29 逐题裁图用,值域为 0–1 的页面相对比例)。 */
export interface AnswerItem {
  id: string
  /** 卷面题号,保留原写法(如 "1" / "12a" / "T1") */
  number: string
  answer: string
  /** 题型;解析时可推断(mcq/tfng),允许缺省 */
  kind?: string
  /** 分值(可选) */
  points?: number
  box?: { page: number; x: number; y: number; w: number; h: number }
}

/**
 * 答案卷:页结构与试卷同构(复用 PaperPage),另带结构化答案条目。
 * 页图片 Blob 仅存本地(与试卷同口径,不进 JSON 备份);条目等结构数据进备份。
 */
export interface AnswerSheet {
  id: string
  userId: string
  title: string
  examType: ExamType
  source: AnswerSource
  /** 关联试卷(列表页可绑定/解绑);同一试卷可挂多份答案 */
  paperId?: string
  /** 同卷多份答案时标记默认;取答案函数层优先取默认,否则取最新 */
  isDefault?: boolean
  createdAt: string
  pages: PaperPage[]
  items: AnswerItem[]
}

// ——— M29:试卷手写作答(笔迹) ———

/** 笔迹点:页面归一化坐标(0–1,页宽=1);p 为压感 0–1(pen 指针才有) */
export interface InkPoint {
  x: number
  y: number
  p?: number
}

export type InkTool = 'pen' | 'highlighter'

export interface InkStroke {
  id: string
  tool: InkTool
  color: string
  /** 线宽(相对页宽归一化),渲染时 × 显示宽(px) */
  width: number
  points: InkPoint[]
}

/**
 * 笔迹图层:按「试卷 × 页」分图层(layerKey = `page:{index}`)。
 * 阅读视图是同一页面坐标系的视窗裁剪,不另存笔迹 —— 双视图共见、判分裁剪一致。
 * 矢量数据仅存本地,不进 JSON 备份(锚在试卷页上,与 examPapers 同口径)。
 */
export interface InkLayer {
  id: string
  userId: string
  paperId: string
  layerKey: string
  strokes: InkStroke[]
  updatedAt: string
}

// ——— M29:试卷阅读篇目(本地版面分析自动裁剪 + 人工调整) ———

/** 裁剪框:值域 0–1 的页面相对比例 */
export interface SegmentBox {
  page: number
  x: number
  y: number
  w: number
  h: number
}

export interface ReadingSegment {
  id: string
  userId: string
  paperId: string
  /** 阅读顺序(1 起) */
  seq: number
  box: SegmentBox
  /** 自动检测产出 / 人工新增或调整 */
  source: 'auto' | 'manual'
  createdAt: string
}

export interface StudySession {
  id: string
  userId: string
  module: Module
  startAt: string
  durationS: number
}

export interface DictationRecord {
  id: string
  userId: string
  /** → notes.id,听写的词条 */
  noteId: string
  /** 一次听写产生的所有记录共享同一 attemptId,用于统计本次正确率 */
  attemptId: string
  userAnswer: string
  isCorrect: boolean
  createdAt: string
}

export type RoleMode = string // 'strict-examiner' | 'encouraging-tutor' | 自定义

export interface AiConversation {
  id: string
  userId: string
  roleMode: RoleMode
  messages: unknown // { role, content }[]
  updatedAt: string
}

export interface Setting {
  key: string
  value: string // JSON 字符串
}

// ——— M12:导入作业(所有导入的预览与撤销底座) ———

export type ImportKind = 'scan' | 'paper' | 'words' | 'backup'

export interface AffectedRow {
  table: string
  id: string
  /**
   * 提交前的行快照;null/undefined = 本次新增,撤销时删除而非回滚。
   * 允许 undefined 是为了兼容早期写入时缺该键的记录。
   */
  before?: unknown | null
}

export interface ImportJob {
  id: string
  userId: string
  kind: ImportKind
  /** 人类可读的批次名,如「扫描批次 · 3 页」 */
  label: string
  createdAt: string
  /** 超过此时间后不再提供撤销入口 */
  undoableUntil: string
  affected: AffectedRow[]
  status: 'committed' | 'undone'
}

// ——— M18:扫描批次(功能一 OCR 的落库结构;此处先立表,M18 填充实现) ———

export interface ScanPage {
  id: string
  /** 预处理后的图片(去阴影 / 纠偏 / 裁边);原图不另存,控制体积 */
  imageBlob: Blob
  /** OCR 原始输出 */
  rawText: string
  /** 用户校对后的文本;未校对时等于 rawText */
  editedText: string
  /** 0–100;低于阈值时在预览页水洗提示重点校对 */
  confidence: number
  /** 识别引擎,便于后续对比质量 */
  engine: string
  createdAt: string
}

/** 扫描产物可去往的模块(M28 追加 answer:答案库)。 */
export type ScanImportTarget = 'paper' | 'words' | 'subtitle' | 'answer' | null

export interface ScanBatch {
  id: string
  userId: string
  title: string
  pages: ScanPage[]
  createdAt: string
  /** 已落地到哪个模块;null 表示仅保存未导入 */
  importedAs: ScanImportTarget
  /** 关联的导入作业,用于撤销 */
  importJobId?: string
}

// ——— M13:AI 响应缓存 ———

export interface AiCacheEntry {
  keyHash: string
  kind: string
  payload: unknown
  createdAt: string
  hits: number
}

// ——— M21:搜索历史(仅标题与摘要片段,不缓存全文;轻量缓存,不进备份) ———

export type SearchSource = 'local' | 'dict' | 'web'

export interface SearchRecord {
  id: string
  userId: string
  source: SearchSource
  /** 触发查询的词(外发查询词留痕) */
  query: string
  title: string
  /** 摘要片段(外部结果已剥离 HTML 高亮标记) */
  snippet: string
  /** dict = 词典 entry 的词;web = 页面标题对应的可打开 URL */
  link?: string
  createdAt: string
}

// ——— M30:历史数据迁移快照(方案 B:历史行归入考试域 + 可回退) ———

/** 参与迁移的三张表(其余表本就有域字段,或无域语义)。 */
export type MigrationTable = 'passages' | 'translationTopics' | 'listeningMaterials'

/**
 * 单条受影响行的 delta 快照:只记「迁移写入了哪个 examType」。
 * 迁移前这些行都没有 examType(缺失才进快照),回退 = 删除该键;
 * 不复制行内容,Blob(音频/图片)完全不参与迁移。
 */
export interface MigrationEntry {
  table: MigrationTable
  id: string
  /** 迁移写入的 examType(种子行按种子标注归域,其余行归默认域) */
  examType: ExamType
}

/** 迁移快照表行;kind 用于区分迁移批次(如 'm30-domain')。 */
export interface MigrationSnapshot {
  id: string
  kind: string
  createdAt: string
  entries: MigrationEntry[]
}
