import { describe, it, expect } from 'vitest'
import { DEFAULT_ASR_PREFS, clampAsrPrefs, parseAsrPrefs } from './asr-prefs'

describe('clampAsrPrefs', () => {
  it('缺省值全兜底', () => {
    expect(clampAsrPrefs(null)).toEqual(DEFAULT_ASR_PREFS)
    expect(clampAsrPrefs(undefined)).toEqual(DEFAULT_ASR_PREFS)
  })

  it('云端未开启时 engine 强制回本地', () => {
    expect(clampAsrPrefs({ engine: 'cloud', cloudEnabled: false }).engine).toBe('local')
    expect(clampAsrPrefs({ engine: 'cloud', cloudEnabled: true }).engine).toBe('cloud')
  })

  it('非法枚举回退默认', () => {
    const out = clampAsrPrefs({
      engine: 'x' as never,
      localModel: 'large' as never,
      modelSource: 'cdn' as never,
    })
    expect(out.localModel).toBe('tiny')
    expect(out.modelSource).toBe('official')
    expect(out.engine).toBe('local')
  })

  it('base / mirror / cloudEnabled 正常保留', () => {
    const out = clampAsrPrefs({ localModel: 'base', modelSource: 'mirror', cloudEnabled: true })
    expect(out.localModel).toBe('base')
    expect(out.modelSource).toBe('mirror')
    expect(out.cloudEnabled).toBe(true)
  })

  it('cloudModel 去空白并限长', () => {
    expect(clampAsrPrefs({ cloudModel: '  whisper-1  ' }).cloudModel).toBe('whisper-1')
    expect(clampAsrPrefs({ cloudModel: 'x'.repeat(200) }).cloudModel.length).toBe(120)
    expect(clampAsrPrefs({ cloudModel: '' }).cloudModel).toBe(DEFAULT_ASR_PREFS.cloudModel)
  })
})

describe('parseAsrPrefs', () => {
  it('空值与坏 JSON 回退默认', () => {
    expect(parseAsrPrefs(null)).toEqual(DEFAULT_ASR_PREFS)
    expect(parseAsrPrefs('{oops')).toEqual(DEFAULT_ASR_PREFS)
  })

  it('合法 JSON 合并默认值', () => {
    const out = parseAsrPrefs(JSON.stringify({ localModel: 'base' }))
    expect(out.localModel).toBe('base')
    expect(out.engine).toBe('local')
    expect(out.cloudEnabled).toBe(false)
  })
})