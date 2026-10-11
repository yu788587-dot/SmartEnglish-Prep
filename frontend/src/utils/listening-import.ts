/**
 * M26:识别字幕 → 单词本写入构建(纯函数)。
 *
 * 复用扫描导入的词条提取(linesToWordRows),但词的来源标记为 listening;
 * 提交与撤销仍走 utils/import-job.ts 的统一导入作业框架。
 *
 * 释义口径:行内除首词外的剩余部分 ≤3 个词时视作释义(与扫描词表一致);
 * 更长时说明这行是成句文本,把整句放进 context(语境),不污染释义字段。
 */

import { LOCAL_USER_ID, newId } from '@/db'
import type { ListeningCue, Note } from '@/db/types'
import { linesToWordRows } from '@/utils/scan-import'
import { wordKey } from '@/utils/words'
import type { ImportWrite } from '@/utils/import-job'

export interface CuesWordBuild {
  writes: ImportWrite[]
  /** 因已存在同名词而跳过的行数 */
  skipped: number
  created: number
}

/** 每句字幕尽管很长,linesToWordRows 每行只取首个英文词为词条。 */
export function buildCuesWordWrites(
  cues: readonly ListeningCue[],
  existing: readonly Pick<Note, 'word'>[],
  now: string,
): CuesWordBuild {
  const existingKeys = new Set(existing.map((n) => wordKey(n.word)))
  const writes: ImportWrite[] = []
  let skipped = 0

  for (const cue of cues) {
    for (const row of linesToWordRows(cue.text)) {
      const key = wordKey(row.word)
      if (existingKeys.has(key)) {
        skipped += 1
        continue
      }
      existingKeys.add(key)

      const remainder = row.meaning
      const isShortMeaning = remainder !== undefined && remainder.split(/\s+/).length <= 3
      const note: Note = {
        id: newId(),
        userId: LOCAL_USER_ID,
        word: row.word,
        meaning: isShortMeaning ? remainder : undefined,
        context: isShortMeaning ? undefined : cue.text,
        source: 'listening',
        tags: ['listening'],
        starred: false,
        mastery: 0,
        reviewCount: 0,
        dictationWrong: 0,
        createdAt: now,
        updatedAt: now,
      }
      writes.push({ table: 'notes', id: note.id, after: note })
    }
  }

  return { writes, skipped, created: writes.length }
}