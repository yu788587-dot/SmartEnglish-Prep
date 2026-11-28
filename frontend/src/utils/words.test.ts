import { describe, expect, it } from 'vitest'
import type { Note } from '@/db/types'
import { buildNewWordNote, mergeWordEntries } from './words'

const NOW = '2026-11-28T00:00:00.000Z'

function existingNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'n1',
    userId: 'local',
    word: 'comment',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('buildNewWordNote(M39 结构化字段)', () => {
  it('写入 senses 并兼容投影 pos/meaning/example 到旧字段', () => {
    const note = buildNewWordNote(
      {
        word: 'comment',
        source: 'scan',
        senses: [
          { pos: 'n.', meaningZh: '评论,意见' },
          { pos: 'vt.', meaningZh: '评论' },
        ],
        examples: [{ en: 'Have you any comments?', zh: '你有何评论?' }],
        entryMeta: { source: 'scan-vision', confidence: 'high' },
      },
      NOW,
      () => 'gen-1',
    )
    expect(note.id).toBe('gen-1')
    expect(note.senses).toHaveLength(2)
    expect(note.pos).toBe('n.')
    expect(note.meaning).toBe('评论,意见')
    expect(note.example).toBe('Have you any comments?')
    expect(note.exampleZh).toBe('你有何评论?')
    expect(note.entryMeta?.source).toBe('scan-vision')
  })

  it('空数组字段不落键', () => {
    const note = buildNewWordNote({ word: 'word', collocations: [] }, NOW)
    expect(note.collocations).toBeUndefined()
  })

  it('word 为空抛错', () => {
    expect(() => buildNewWordNote({ word: '  ' }, NOW)).toThrow('word is required')
  })
})

describe('mergeWordEntries(只补空,不覆盖)', () => {
  it('已有结构化字段保留,空位补齐', () => {
    const existing = existingNote({
      senses: [{ pos: 'n.', meaningZh: '用户改过的释义' }],
      collocations: [],
      entryMeta: { source: 'scan-vision', confidence: 'high' },
    })
    const merged = mergeWordEntries(
      existing,
      {
        word: 'comment',
        senses: [{ pos: 'vt.', meaningZh: '新义项' }],
        collocations: ['make a comment'],
        phrases: ['comment on'],
        roots: ['com- + ment'],
        entryMeta: { source: 'ai' },
      },
      NOW,
    )
    expect(merged.senses).toEqual([{ pos: 'n.', meaningZh: '用户改过的释义' }])
    expect(merged.collocations).toEqual(['make a comment'])
    expect(merged.phrases).toEqual(['comment on'])
    expect(merged.roots).toEqual(['com- + ment'])
    expect(merged.entryMeta?.source).toBe('scan-vision')
    expect(merged.updatedAt).toBe(NOW)
    expect(merged.createdAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('已有简单字段不被覆盖,缺失的由 senses 投影补齐', () => {
    const existing = existingNote({ meaning: '人工释义', pos: undefined })
    const merged = mergeWordEntries(
      existing,
      { word: 'comment', senses: [{ pos: 'n.', meaningZh: '扫描释义' }] },
      NOW,
    )
    expect(merged.meaning).toBe('人工释义')
    expect(merged.pos).toBe('n.')
  })

  it('全空的词条补齐全部传入字段', () => {
    const merged = mergeWordEntries(
      existingNote(),
      {
        word: 'comment',
        phonetic: '/ˈkɒment/',
        senses: [{ pos: 'n.', meaningZh: '评论' }],
        derivatives: ['commentary', 'commentator'],
      },
      NOW,
    )
    expect(merged.phonetic).toBe('/ˈkɒment/')
    expect(merged.senses).toEqual([{ pos: 'n.', meaningZh: '评论' }])
    expect(merged.derivatives).toEqual(['commentary', 'commentator'])
    expect(merged.meaning).toBe('评论')
    expect(merged.pos).toBe('n.')
  })

  it('恢复墓碑(deletedAt 清空)', () => {
    const merged = mergeWordEntries(existingNote({ deletedAt: '2026-02-01T00:00:00.000Z' }), { word: 'comment' }, NOW)
    expect(merged.deletedAt).toBeUndefined()
  })
})
