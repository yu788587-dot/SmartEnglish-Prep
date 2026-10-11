import { describe, it, expect } from 'vitest'
import { linesToWordRows, buildWordsWrites, buildScanImport, buildAnswerWrites } from './scan-import'
import type { ScanBatch } from '@/db/types'

describe('linesToWordRows', () => {
  it('解析「word 释义」行', () => {
    const rows = linesToWordRows('expand 扩大;增加')
    expect(rows).toEqual([{ word: 'expand', meaning: '扩大;增加' }])
  })

  it('解析长破折号与冒号分隔', () => {
    expect(linesToWordRows('derive — 派生')[0]).toEqual({ word: 'derive', meaning: '派生' })
    expect(linesToWordRows('derive: 派生')[0]).toEqual({ word: 'derive', meaning: '派生' })
    expect(linesToWordRows('derive, 派生')[0]).toEqual({ word: 'derive', meaning: '派生' })
  })

  it('剥离序号与圆点前缀', () => {
    const rows = linesToWordRows('1. happy 开心的\n2、sad 悲伤的\n• angry 生气的\n(4) calm 平静的')
    expect(rows.map((r) => r.word)).toEqual(['happy', 'sad', 'angry', 'calm'])
  })

  it('纯单词行(无释义)', () => {
    expect(linesToWordRows('expansion')).toEqual([{ word: 'expansion', meaning: undefined }])
  })

  it('按 wordKey 去重(忽略大小写)', () => {
    const rows = linesToWordRows('Expand 扩大\nexpand 扩展')
    expect(rows.length).toBe(1)
    expect(rows[0].word).toBe('Expand')
  })

  it('过滤不含字母的行', () => {
    expect(linesToWordRows('12345\n——\n···')).toEqual([])
  })

  it('空文本返回空数组', () => {
    expect(linesToWordRows('')).toEqual([])
    expect(linesToWordRows('   \n  \n')).toEqual([])
  })

  it('多行混合解析', () => {
    const text = '词汇表\n\nexpand 扩大\n\nderivation n. 派生'
    const rows = linesToWordRows(text)
    // 「词汇表」不含字母被过滤;其余两行正常
    expect(rows.length).toBe(2)
    expect(rows[0].word).toBe('expand')
    expect(rows[1].word).toBe('derivation')
    expect(rows[1].meaning).toBe('n. 派生')
  })
})

describe('buildWordsWrites', () => {
  const now = '2026-09-21T00:00:00Z'

  it('每行生成一个 Note 写入', () => {
    const result = buildWordsWrites(['expand 扩大\nderive 派生'], [], now)
    expect(result.writes.length).toBe(2)
    expect(result.skipped).toBe(0)
    const note = result.writes[0].after as Record<string, unknown>
    expect(note.word).toBe('expand')
    expect(note.source).toBe('scan')
    expect(note.userId).toBe('local')
  })

  it('与已有词条同名(忽略大小写)时跳过', () => {
    const existing = [{ word: 'Expand' }]
    const result = buildWordsWrites(['expand 扩大\nhappy 开心'], existing, now)
    expect(result.writes.length).toBe(1)
    expect(result.skipped).toBe(1)
    expect((result.writes[0].after as Record<string, unknown>).word).toBe('happy')
  })

  it('同一批内重复也只保留一条', () => {
    const result = buildWordsWrites(['expand 扩大\nEXPAND 扩展'], [], now)
    expect(result.writes.length).toBe(1)
  })

  it('多页文本合并解析', () => {
    const result = buildWordsWrites(['alpha 阿尔法', 'beta 贝塔'], [], now)
    expect(result.writes.length).toBe(2)
  })
})

describe('buildScanImport', () => {
  const now = '2026-09-21T00:00:00Z'

  function makeBatch(): ScanBatch {
    return {
      id: 'batch-1',
      userId: 'local',
      title: '测试批次',
      pages: [
        {
          id: 'p1',
          imageBlob: new Blob(),
          rawText: 'expand 扩大',
          editedText: 'expand 扩大',
          confidence: 88,
          engine: 'tesseract',
          createdAt: now,
        },
      ],
      createdAt: now,
      importedAs: null,
    }
  }

  it('words 目标:目标写入 + 批次状态更新', () => {
    const build = buildScanImport(makeBatch(), 'words', now)
    expect(build.writes.length).toBe(2) // 1 note + 1 batch row
    expect(build.writes[0].table).toBe('notes')
    expect(build.writes[1].table).toBe('scanBatches')
    expect(build.writes[1].id).toBe('batch-1')
    const batchRow = build.writes[1].after as ScanBatch
    expect(batchRow.importedAs).toBe('words')
    expect(build.label).toContain('单词本')
  })

  it('paper 目标:建一张 ExamPaper(带原图与 passage 块)', () => {
    const build = buildScanImport(makeBatch(), 'paper', now)
    expect(build.writes.length).toBe(2)
    expect(build.writes[0].table).toBe('examPapers')
    const paper = build.writes[0].after as Record<string, unknown>
    const pages = paper.pages as Array<Record<string, unknown>>
    expect(pages.length).toBe(1)
    expect(pages[0].imageBlob).toBeInstanceOf(Blob)
    expect(build.label).toContain('试卷')
  })

  it('subtitle 目标:建一条无音频 ListeningMaterial,cues 按行拆', () => {
    const batch = makeBatch()
    batch.pages[0].editedText = 'Hello world\nToday we begin'
    const build = buildScanImport(batch, 'subtitle', now)
    expect(build.writes[0].table).toBe('listeningMaterials')
    const material = build.writes[0].after as Record<string, unknown>
    const cues = material.cues as Array<{ text: string; start: null }>
    expect(cues.length).toBe(2)
    expect(cues[0].text).toBe('Hello world')
    expect(cues[0].start).toBeNull()
  })

  it('同名已存在词被跳过,批次行更新仍保留', () => {
    const build = buildScanImport(makeBatch(), 'words', now, [{ word: 'expand' }])
    expect(build.writes.length).toBe(1) // 只有批次行
    expect(build.writes[0].table).toBe('scanBatches')
  })

  it('answer 目标(M28):建一份 AnswerSheet,页带原图 + 解析出的答案条目', () => {
    const batch = makeBatch()
    batch.pages[0].editedText = '1. B\n2、TRUE'
    const build = buildScanImport(batch, 'answer', now)
    expect(build.writes.length).toBe(2) // 1 答案卷 + 1 批次行
    expect(build.writes[0].table).toBe('answerSheets')
    const sheet = build.writes[0].after as Record<string, unknown>
    expect(sheet.source).toBe('scan')
    expect(sheet.examType).toBe('ielts_t2')
    const pages = sheet.pages as Array<Record<string, unknown>>
    expect(pages[0].imageBlob).toBeInstanceOf(Blob)
    const items = sheet.items as Array<{ number: string; answer: string; kind?: string }>
    expect(items.map((i) => `${i.number}${i.answer}`)).toEqual(['1B', '2TRUE'])
    expect(items[1].kind).toBe('tfng')
    expect(build.label).toContain('答案库')
    expect((build.writes[1].after as ScanBatch).importedAs).toBe('answer')
  })

  it('buildAnswerWrites:跨页解析答案,条目 id 唯一', () => {
    const batch = makeBatch()
    batch.pages[0].editedText = '1. A'
    batch.pages.push({ ...batch.pages[0], id: 'p2', editedText: '2. B' })
    const { items, sheetId } = buildAnswerWrites(batch, now)
    expect(items.map((i) => i.number)).toEqual(['1', '2'])
    expect(new Set(items.map((i) => i.id)).size).toBe(2)
    expect(sheetId).toBeTruthy()
  })
})
