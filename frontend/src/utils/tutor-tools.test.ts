import { describe, it, expect } from 'vitest'
import {
  TOOL_SPECS,
  openaiToolDefs,
  toolSpecOf,
  parseToolArgs,
  buildDiffPreview,
} from './tutor-tools'

describe('TOOL_SPECS', () => {
  it('含 3 读 2 写共 5 个工具', () => {
    expect(TOOL_SPECS.length).toBe(5)
    expect(TOOL_SPECS.filter((s) => !s.write).length).toBe(3)
    expect(TOOL_SPECS.filter((s) => s.write).map((s) => s.name)).toEqual([
      'add_word',
      'mark_word_mastered',
    ])
  })
})

describe('openaiToolDefs', () => {
  it('产出 OpenAI function calling 格式', () => {
    const defs = openaiToolDefs()
    expect(defs.length).toBe(TOOL_SPECS.length)
    const first = defs[0] as { type: string; function: { name: string; parameters: unknown } }
    expect(first.type).toBe('function')
    expect(first.function.name).toBe('list_recent_words')
    expect(first.function.parameters).toBeDefined()
  })
})

describe('toolSpecOf', () => {
  it('按名查找,未知返回 undefined', () => {
    expect(toolSpecOf('search_word')?.write).toBe(false)
    expect(toolSpecOf('add_word')?.write).toBe(true)
    expect(toolSpecOf('nope')).toBeUndefined()
  })
})

describe('parseToolArgs', () => {
  it('正常 JSON', () => {
    expect(parseToolArgs('{"word":"expand","limit":5}')).toEqual({ word: 'expand', limit: 5 })
  })

  it('前后带杂质文本时截取大括号', () => {
    expect(parseToolArgs('sure! {"word":"go"} hope it helps')).toEqual({ word: 'go' })
  })

  it('非 JSON 返回空对象', () => {
    expect(parseToolArgs('not json')).toEqual({})
    expect(parseToolArgs('')).toEqual({})
  })

  it('数组等非对象返回空对象', () => {
    expect(parseToolArgs('[1,2]')).toEqual({})
  })
})

describe('buildDiffPreview', () => {
  it('add_word:全新增字段,before 为 —', () => {
    const preview = buildDiffPreview('add_word', {
      word: 'expand',
      meaning: '扩大',
      pos: 'v.',
    })
    expect(preview).not.toBeNull()
    expect(preview!.title).toContain('expand')
    expect(preview!.rows[0]).toEqual({ field: 'word', before: '—', after: 'expand' })
    expect(preview!.rows.map((r) => r.field)).toEqual(['word', 'meaning', 'pos'])
  })

  it('add_word:word 缺失返回 null', () => {
    expect(buildDiffPreview('add_word', {})).toBeNull()
    expect(buildDiffPreview('add_word', { word: '   ' })).toBeNull()
  })

  it('mark_word_mastered:mastery before→5', () => {
    const preview = buildDiffPreview('mark_word_mastered', { word: 'go' }, { word: 'go', mastery: 2 })
    expect(preview!.rows).toEqual([
      { field: 'word', before: 'go', after: 'go' },
      { field: 'mastery', before: '2', after: '5' },
    ])
  })

  it('mark_word_mastered:无 existing 时 mastery before 为 0', () => {
    const preview = buildDiffPreview('mark_word_mastered', { word: 'go' }, null)
    expect(preview!.rows[1].before).toBe('0')
  })

  it('未知工具返回 null', () => {
    expect(buildDiffPreview('search_word', {})).toBeNull()
  })
})
