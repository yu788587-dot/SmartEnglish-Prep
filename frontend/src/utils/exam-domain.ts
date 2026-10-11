/**
 * M30:三界面考试域模型(雅思 / 六级 / 四级)。
 *
 * - 域是「界面分区」;库内 ExamType 仍为 4 值,`ielts` 域收纳 ielts_t1 + ielts_t2。
 * - 历史数据(迁移前)缺 examType 的行一律回落默认域,保证迁移尚未跑完时列表也可用。
 * - 本模块全为纯函数,路由映射与过滤都从这里取,便于单测。
 */

import type { ExamType } from '@/db/types'

export type ExamDomain = 'ielts' | 'cet6' | 'cet4'

export const EXAM_DOMAINS: readonly ExamDomain[] = ['ielts', 'cet6', 'cet4']

/** 历史数据迁移默认归属域(方案 B;单一出处,一处可改)。 */
export const LEGACY_DEFAULT_EXAM_TYPE: ExamType = 'ielts_t2'
export const LEGACY_DEFAULT_DOMAIN: ExamDomain = 'ielts'

/** 域 → 收纳的 examType(t2 在前:t1 为小作文,列表默认先看大作文)。 */
const DOMAIN_EXAM_TYPES: Record<ExamDomain, readonly ExamType[]> = {
  ielts: ['ielts_t2', 'ielts_t1'],
  cet6: ['cet6'],
  cet4: ['cet4'],
}

export function isExamDomain(value: unknown): value is ExamDomain {
  return typeof value === 'string' && (EXAM_DOMAINS as readonly string[]).includes(value)
}

export function domainExamTypes(domain: ExamDomain): readonly ExamType[] {
  return DOMAIN_EXAM_TYPES[domain]
}

/** examType → 域;缺失(历史数据)与未知值一律回落默认域。 */
export function domainOfExamType(examType: ExamType | undefined | null): ExamDomain {
  if (examType === 'cet6') return 'cet6'
  if (examType === 'cet4') return 'cet4'
  return LEGACY_DEFAULT_DOMAIN
}

export function examTypeInDomain(examType: ExamType | undefined | null, domain: ExamDomain): boolean {
  return domainOfExamType(examType) === domain
}

/** 域的代表 examType(新数据落库用;ielts 域统一 t2)。 */
export function defaultExamTypeOfDomain(domain: ExamDomain): ExamType {
  if (domain === 'cet6') return 'cet6'
  if (domain === 'cet4') return 'cet4'
  return LEGACY_DEFAULT_EXAM_TYPE
}

/** 域内页面路径:/{domain} 或 /{domain}/{section}(section 可含多段,如 "answers/import")。 */
export function domainPath(domain: ExamDomain, section?: string): string {
  return section ? `/${domain}/${section}` : `/${domain}`
}

/** 侧边栏走域前缀的模块(其余为跨域共享:单词/星空/听写/扫描/搜索/数据/设置)。 */
export const DOMAIN_NAV_KEYS = ['dashboard', 'reading', 'writing', 'translation', 'listening'] as const
export type DomainNavKey = (typeof DOMAIN_NAV_KEYS)[number]

export function isDomainNavKey(key: string): key is DomainNavKey {
  return (DOMAIN_NAV_KEYS as readonly string[]).includes(key)
}

/**
 * 旧路径(M30 前无域前缀)→ 域内路径:原样保留模块与 id 段。
 * `/` 与 `/dashboard` 一律回域首页;`/reading/abc` → `/{domain}/reading/abc`。
 */
export function legacyPathToDomainPath(pathname: string, domain: ExamDomain): string {
  const segs = pathname.split('/').filter(Boolean)
  if (segs.length === 0 || segs[0] === 'dashboard') return domainPath(domain)
  return domainPath(domain, segs.join('/'))
}

/**
 * 顶栏切换域时的跳转目标:
 * - 域内页 → 新域同模块的列表页(详情 id 跨域不存在,不带 id;如 /ielts/reading/abc → /cet6/reading);
 * - 共享页/根路径 → 返回 null 表示仅记忆、不跳转。
 */
export function domainSwitchTarget(pathname: string, next: ExamDomain): string | null {
  const segs = pathname.split('/').filter(Boolean)
  if (!isExamDomain(segs[0])) return null
  return segs[1] ? domainPath(next, segs[1]) : domainPath(next)
}