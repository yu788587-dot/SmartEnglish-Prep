import { describe, it, expect } from 'vitest'
import { routeIntent, withIntentHint, looksLikeWordLookup, formatLocalEntry } from './tutor-router'

describe('routeIntent', () => {
  it('词汇意图(英文关键词)', () => {
    expect(routeIntent('what is the meaning of expand')).toBe('vocab')
    expect(routeIntent('give me synonyms for happy')).toBe('vocab')
  })

  it('词汇意图(中文关键词)', () => {
    expect(routeIntent('expand 什么意思')).toBe('vocab')
    expect(routeIntent('这个词怎么搭配')).toBe('vocab')
  })

  it('语法意图', () => {
    expect(routeIntent('why is this sentence wrong grammar')).toBe('grammar')
    expect(routeIntent('这句话时态错在哪')).toBe('grammar')
  })

  it('写作意图', () => {
    expect(routeIntent('please polish my essay introduction')).toBe('writing')
    expect(routeIntent('这篇作文能得几分')).toBe('writing')
  })

  it('规划意图', () => {
    expect(routeIntent('make me a daily study plan')).toBe('planning')
    expect(routeIntent('考前一个月怎么安排复习')).toBe('planning')
  })

  it('无命中 → general', () => {
    expect(routeIntent('hello there')).toBe('general')
    expect(routeIntent('')).toBe('general')
  })
})

describe('withIntentHint', () => {
  it('general 不附加', () => {
    expect(withIntentHint('SYS', 'general')).toBe('SYS')
  })

  it('其他意图附加提示', () => {
    const out = withIntentHint('SYS', 'vocab')
    expect(out.startsWith('SYS')).toBe(true)
    expect(out.length).toBeGreaterThan('SYS'.length)
    expect(out).toContain('vocabulary')
  })
})

describe('looksLikeWordLookup', () => {
  it('单个英文词命中', () => {
    expect(looksLikeWordLookup('expand')).toBe('expand')
    expect(looksLikeWordLookup('  EXPAND ')).toBe('expand')
  })

  it('两个英文词命中(词组)', () => {
    expect(looksLikeWordLookup('give up')).toBe('give up')
  })

  it('问句/标点不命中', () => {
    expect(looksLikeWordLookup('what is expand?')).toBeNull()
    expect(looksLikeWordLookup('expand, please')).toBeNull()
  })

  it('含中文或数字不命中', () => {
    expect(looksLikeWordLookup('expand 扩大')).toBeNull()
    expect(looksLikeWordLookup('expand2')).toBeNull()
  })

  it('超过两个词不命中', () => {
    expect(looksLikeWordLookup('one two three')).toBeNull()
  })

  it('空串不命中', () => {
    expect(looksLikeWordLookup('')).toBeNull()
    expect(looksLikeWordLookup('   ')).toBeNull()
  })
})

describe('formatLocalEntry', () => {
  it('含音标词性释义例句', () => {
    const text = formatLocalEntry({
      word: 'expand',
      phonetic: 'ɪkˈspænd',
      pos: 'v.',
      meaning: '扩大;增加',
      example: 'The company plans to expand.',
      exampleZh: '公司计划扩张。',
      mastery: 2,
    })
    expect(text).toContain('📖 expand /ɪkˈspænd/  v.')
    expect(text).toContain('扩大;增加')
    expect(text).toContain('The company plans to expand.')
    expect(text).toContain('公司计划扩张。')
    expect(text).toContain('熟悉度 2/5')
  })

  it('缺省字段不出现空括号', () => {
    const text = formatLocalEntry({ word: 'go', mastery: 0 })
    expect(text).toContain('📖 go')
    expect(text).not.toContain('//')
    expect(text).toContain('熟悉度 0/5')
  })
})
