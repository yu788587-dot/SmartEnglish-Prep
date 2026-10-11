import { describe, it, expect } from 'vitest'
import { applySuggestionToText, cleanOcrText, suggestCorrections } from './ocr-postprocess'

describe('cleanOcrText', () => {
  it('行尾连字符断词合并', () => {
    expect(cleanOcrText('well-\nknown words')).toBe('wellknown words')
  })

  it('全角标点/字母数字折半角(eng)', () => {
    expect(cleanOcrText('ａｂｃ，测试。')).toBe('abc,测试.')
  })

  it('mixed 保留中文标点', () => {
    expect(cleanOcrText('expand，扩大。', { lang: 'mixed' })).toBe('expand，扩大。')
  })

  it('折叠空白、去标点前空格、压缩连续空行', () => {
    expect(cleanOcrText('a   b ,\n\n\n\nc')).toBe('a b,\n\nc')
  })
})

describe('suggestCorrections', () => {
  const dict = new Set(['context', 'modern', 'accurate'])

  it('0→o 候选命中词典才建议', () => {
    expect(suggestCorrections([{ text: 'c0ntext', confidence: 40 }], dict)).toEqual([
      { lineIndex: 0, original: 'c0ntext', suggestion: 'context', reason: 'dictionary' },
    ])
  })

  it('rn→m 候选命中词典(如 rnodern→modern)', () => {
    const out = suggestCorrections([{ text: 'rnodern life', confidence: 55 }], dict)
    expect(out.length).toBe(1)
    expect(out[0].original).toBe('rnodern')
    expect(out[0].suggestion).toBe('modern')
  })

  it('原词已是词典词 → 不改对词', () => {
    expect(suggestCorrections([{ text: 'context', confidence: 40 }], dict)).toEqual([])
  })

  it('候选不在词典 → 不给建议', () => {
    expect(suggestCorrections([{ text: 'zxqwv', confidence: 30 }], dict)).toEqual([])
  })

  it('高置信行不参与', () => {
    expect(suggestCorrections([{ text: 'c0ntext', confidence: 90 }], dict)).toEqual([])
  })

  it('词汇带标点时按整词处理', () => {
    const out = suggestCorrections([{ text: 'c0ntext, again', confidence: 40 }], dict)
    expect(out[0].original).toBe('c0ntext')
    expect(out[0].suggestion).toBe('context')
  })
})

describe('applySuggestionToText', () => {
  it('只替换指定行内的整词', () => {
    const text = 'c0ntext matters\nc0ntext again'
    const out = applySuggestionToText(text, {
      lineIndex: 1,
      original: 'c0ntext',
      suggestion: 'context',
    })
    expect(out).toBe('c0ntext matters\ncontext again')
  })

  it('行号越界原样返回', () => {
    expect(applySuggestionToText('a', { lineIndex: 5, original: 'a', suggestion: 'b' })).toBe('a')
  })
})