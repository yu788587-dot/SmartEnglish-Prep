import { z } from 'zod'

/**
 * 单词关系(星空图的边)的 Zod Schema(M13)。
 *
 * 沿用项目铁律:AI 输出一律 JSON Schema + Zod 校验,失败重试一次后降级。
 * 关系来源三分:
 *   ai     —— 模型生成(覆盖派生词 / 同根词 / 近义 / 反义 / 搭配)
 *   rule  —— 后缀规则兜底(无 Key / 离线时仍让星空有边可看)
 *   manual —— 用户手工标注,优先级最高,任何自动来源都不得覆盖
 */

export const wordRelationSchema = z.enum([
  'derivative',
  'cognate',
  'synonym',
  'antonym',
  'collocation',
])

export const derivedLinkSchema = z.object({
  /** 关联词条(原始大小写,展示用) */
  word: z.string().min(1).max(80),
  relation: wordRelationSchema,
  /** 共享词干,供详情页本地化展示;规则来源必带 */
  sharedStem: z.string().nullish(),
  source: z.enum(['ai', 'rule', 'manual']),
  /** 0–1;规则兜底给较低值,用于 UI 标注「由规则推断」 */
  confidence: z.number().min(0).max(1).nullish(),
})

export const wordLinksPayloadSchema = z.object({
  /** 词条的规范词形 */
  word: z.string().min(1),
  /** 该词自身的母词(若它是衍生词),没有则为空 */
  derivedFrom: z.string().nullish(),
  links: z.array(derivedLinkSchema).max(30),
})

export type DerivedLink = z.infer<typeof derivedLinkSchema>
export type WordLinksPayload = z.infer<typeof wordLinksPayloadSchema>
