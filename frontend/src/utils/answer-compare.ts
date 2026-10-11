/**
 * M29:判分比对规则 —— 纯函数(可单测)。
 *
 * 归一化链:去首尾空白 → 全角转半角 → 小写 → 去掉空白与连字符/常见标点。
 * 等价词:内置集合(T≈TRUE、F≈FALSE、NG≈NOT GIVEN、Y≈YES、N≈NO)
 * + 用户自定义(每项形如 "T=TRUE" 或 "colour=color",同组互相等价)。
 * 选择题(单字母)即字母比对;填空题按去空白后的整串比对(可配等价词)。
 */

import { toHalfWidth } from './answer-sheet'

/** 内置等价组(均为归一化后的形式)。 */
export const DEFAULT_EQUIVALENCE_GROUPS: readonly string[][] = [
  ['t', 'true'],
  ['f', 'false'],
  ['ng', 'notgiven', 'not given'],
  ['y', 'yes'],
  ['n', 'no'],
]

/** 归一化单值:半角/小写/去空白与连字符标点。 */
export function normalizeAnswer(raw: string): string {
  return toHalfWidth(String(raw))
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, '')
    .replace(/[-–—_'’"“”.,;:!?，。；：！？、()（）[\]【】]/g, '')
}

/**
 * 解析用户自定义等价词组:每项 "A=B=C" → 归一化后的成员数组;
 * 单项(<2 个成员)忽略;去重;上限 50 组。
 */
export function parseEquivalenceGroups(entries: readonly string[]): string[][] {
  const out: string[][] = []
  for (const entry of entries.slice(0, 50)) {
    const members = [...new Set(entry.split(/[=＝]/).map((s) => normalizeAnswer(s)).filter(Boolean))]
    if (members.length >= 2) out.push(members)
  }
  return out
}

function buildGroups(custom?: readonly string[]): string[][] {
  return [...DEFAULT_EQUIVALENCE_GROUPS, ...(custom ? parseEquivalenceGroups(custom) : [])]
}

/** 取等价组内的规范形(组内第一个成员);不在任何组则返回自身。 */
export function canonicalForm(normalized: string, groups: readonly string[][]): string {
  for (const group of groups) {
    if (group.includes(normalized)) return group[0]
  }
  return normalized
}

/**
 * 判分比对:归一化后相等,或落在同一等价组视为正确。
 * 空答案一律判错(交白卷不算对)。
 */
export function compareAnswer(
  userAnswer: string,
  expected: string,
  opts: { equivalents?: readonly string[] } = {},
): boolean {
  const user = normalizeAnswer(userAnswer)
  const exp = normalizeAnswer(expected)
  if (!user || !exp) return false
  if (user === exp) return true
  const groups = buildGroups(opts.equivalents)
  return canonicalForm(user, groups) === canonicalForm(exp, groups)
}

/** 规范化展示:识别结果清理(去首尾空白与多余换行,供输入框回填)。 */
export function tidyRecognized(raw: string): string {
  return String(raw).replace(/\s+/g, ' ').trim()
}