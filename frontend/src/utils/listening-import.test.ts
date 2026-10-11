import { describe, it, expect } from 'vitest'
import { buildCuesWordWrites } from './listening-import'
import type { ListeningCue, Note } from '@/db/types'

const NOW = '2026-10-11T00:00:00.000Z'

function cue(text: string): ListeningCue {
  return { start: 0, end: 2, text }
}

describe('buildCuesWordWrites', () => {
  it('成句字幕:首词入本,整句进 context,不污染释义', () => {
    const { writes, created } = buildCuesWordWrites([cue('Hello and welcome to the show')], [], NOW)
    expect(created).toBe(1)
    const note = writes[0].after as Note
    expect(note.word).toBe('Hello')
    expect(note.meaning).toBeUndefined()
    expect(note.context).toBe('Hello and welcome to the show')
    expect(note.source).toBe('listening')
    expect(note.tags).toEqual(['listening'])
  })

  it('短释义保留为 meaning', () => {
    const { writes } = buildCuesWordWrites([cue('expand 扩大')], [], NOW)
    const note = writes[0].after as Note
    expect(note.word).toBe('expand')
    expect(note.meaning).toBe('扩大')
    expect(note.context).toBeUndefined()
  })

  it('与现有词条重复时跳过', () => {
    const { writes, skipped } = buildCuesWordWrites([cue('Hello world')], [{ word: 'hello' }], NOW)
    expect(writes.length).toBe(0)
    expect(skipped).toBe(1)
  })

  it('多句之间同词去重', () => {
    const { writes, skipped } = buildCuesWordWrites(
      [cue('Today we begin'), cue('Today we continue')],
      [],
      NOW,
    )
    expect(writes.length).toBe(1)
    expect(skipped).toBe(1)
  })
})