import { describe, it, expect } from 'vitest'
import {
  linesToWordRows,
  headwordsToWordRows,
  buildWordsWrites,
  buildScanImport,
  buildAnswerWrites,
} from './scan-import'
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

describe('headwordsToWordRows(M38 词头驱动)', () => {
  const hw = (word: string) => ({ word, normalized: word.toLowerCase() })

  it('词头行只剩 IPA 时,释义取下一行(词性/中文),音标不进词条', () => {
    const text = 'motion¹ /ˈməʊʃn/\nn. ①运动,移动 ②动作\n记 mot(移动)+-ion(n.)'
    const rows = headwordsToWordRows([hw('motion')], text)
    expect(rows).toEqual([{ word: 'motion', meaning: 'n. ①运动,移动 ②动作' }])
  })

  it('同行有释义时优先取同行(剥音标)', () => {
    const text = "promote /prəˈməʊt/ 促进,宣传\n考 promote health"
    const rows = headwordsToWordRows([hw('promote')], text)
    expect(rows[0].word).toBe('promote')
    expect(rows[0].meaning).toBe('促进,宣传')
  })

  it('词头行被用户删掉 → 跳过(尊重校对结果)', () => {
    const rows = headwordsToWordRows([hw('ghost')], 'apple 苹果\npear 梨')
    expect(rows).toEqual([])
  })

  it('下一行非释义行(无中文且非词性开头)不取', () => {
    const text = 'remote /rɪˈməʊt/\n3) root mot to mat'
    const rows = headwordsToWordRows([hw('remote')], text)
    expect(rows[0]).toEqual({ word: 'remote', meaning: undefined })
  })

  it('按 wordKey 去重;变体拼写词头(mobilize/-ise)取主干', () => {
    const text = 'mobilize/-ise /ˈməʊbəlaɪz/\nvt. 调动,调用\nMobilize 重复行'
    const rows = headwordsToWordRows([hw('mobilize'), hw('Mobilize')], text)
    expect(rows.length).toBe(1)
    expect(rows[0].word).toBe('mobilize')
    expect(rows[0].meaning).toBe('vt. 调动,调用')
  })

  it('buildWordsWrites:给 pageHeadwords 的页走词头通道,未给的页走逐行通道', () => {
    const vocabPage = 'motion¹ /ˈməʊʃn/\nn. 运动,移动'
    const listPage = 'expand 扩大\nderive 派生'
    const result = buildWordsWrites([vocabPage, listPage], [], '2026-10-29T00:00:00Z', [
      [{ word: 'motion', normalized: 'motion' }],
      undefined,
    ])
    expect(result.writes.length).toBe(3)
    const words = result.rows.map((r) => r.word)
    expect(words).toEqual(['motion', 'expand', 'derive'])
    // 逐行通道对词汇书页解析不出 motion 行(行首 token 带音标上标),词头通道才行
    expect(linesToWordRows(vocabPage).length).toBe(0)
  })
})
