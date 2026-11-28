/**
 * M39:词条卡片预筛与合并(计划 §8.2,用户已确认口径)。
 *
 * 自动进卡片,不强制逐条确认;默认勾选 high / medium;
 * 默认不勾:low、已在单词本、归一后长度 < 3、疑似非词头(水印/页码/品牌)。
 * 跨页同名词条合并(义项并集,≤5),已存在的词条只补空字段。
 *
 * 预筛是纯函数:输入清洗后的词条与现有单词本快照,输出卡片状态,可单测。
 */

import type { ScanEntry } from '@/schemas/scan-vision'
import { normalizeWord } from '@/utils/lexicon'
import { wordKey } from '@/utils/words'

export type PrescreenReason = 'low-confidence' | 'exists' | 'too-short' | 'suspect'

export interface PrescreenedEntry {
  /** 卡片稳定标识(词头可被用户编辑,不能拿 word 当 key) */
  id: string
  entry: ScanEntry
  /** 与单词本同名(忽略大小写);勾选导入时走「只补空」合并 */
  exists: boolean
  /** 跨页去重后本卡代表的页序(0 起);合并来源页(调试/展示用) */
  pageIndex: number
  /** 卡片默认勾选状态 */
  checked: boolean
  /** 未勾原因(勾选时为 undefined) */
  reason?: PrescreenReason
  /** 合并进来的重复页(同词出现在多页) */
  mergedPages: number[]
}

/**
 * 手机水印 / 品牌字 / 纯页码:命中即视为非词头。
 * 注意不设罗马数字分支——civil/did/mix 等真实词全由 [ivxlcdm] 字母构成,会误伤;
 * 页码主要靠 digits 分支 + 模型指令双层拦截,漏网词用户可勾掉。
 */
const NON_HEADWORD_RE =
  /^(?:oppo|redmi|honor|huawei|xiaomi|vivo|iphone|samsung|pixel|mi\s?\d+|\d{1,4})$/i

export function suspectHeadword(word: string): boolean {
  return NON_HEADWORD_RE.test(word.trim())
}

/**
 * 全量预筛 + 合并(纯)。
 *
 * @param pages 每页清洗后的词条(与批次页序对齐,可含 undefined = 该页失败)
 * @param existing 单词本现有词条(轻量字段即可)
 */
export function prescreenEntries(
  pages: readonly (readonly ScanEntry[] | undefined)[],
  existing: readonly { word: string }[],
): PrescreenedEntry[] {
  const existingKeys = new Set(existing.map((n) => wordKey(n.word)))
  const byKey = new Map<string, PrescreenedEntry>()

  pages.forEach((entries, pageIndex) => {
    for (const entry of entries ?? []) {
      const key = normalizeWord(entry.word)
      if (!key) continue
      const seen = byKey.get(key)
      if (seen) {
        // 跨页同名:并义项(≤5,按 pos+meaningZh 去重),记录来源页
        const sigs = new Set(seen.entry.senses.map((s) => `${s.pos} ${s.meaningZh}`))
        for (const s of entry.senses) {
          if (seen.entry.senses.length >= 5) break
          const sig = `${s.pos} ${s.meaningZh}`
          if (!sigs.has(sig)) {
            seen.entry.senses.push(s)
            sigs.add(sig)
          }
        }
        if (!seen.entry.phonetic && entry.phonetic) seen.entry.phonetic = entry.phonetic
        if (!seen.mergedPages.includes(pageIndex)) seen.mergedPages.push(pageIndex)
        continue
      }
      const exists = existingKeys.has(key)
      let reason: PrescreenReason | undefined
      if (exists) reason = 'exists'
      else if (entry.confidence === 'low') reason = 'low-confidence'
      else if (key.length < 3) reason = 'too-short'
      else if (suspectHeadword(entry.word)) reason = 'suspect'
      byKey.set(key, {
        id: `e${byKey.size}`,
        entry,
        exists,
        pageIndex,
        checked: reason === undefined,
        ...(reason ? { reason } : {}),
        mergedPages: [pageIndex],
      })
    }
  })
  return [...byKey.values()]
}

/** 勾选状态由用户改过后的统计(顶部「已选 M 条」)。 */
export function countChecked(entries: readonly PrescreenedEntry[]): number {
  return entries.filter((e) => e.checked).length
}
