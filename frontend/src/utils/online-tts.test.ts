import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SPEECH_PREFS,
  clampSpeechPrefs,
  parseSpeechPrefs,
  ttsCacheKey,
} from './online-tts'

describe('clampSpeechPrefs', () => {
  it('缺省值与非法值都回退默认(在线发音默认关)', () => {
    expect(clampSpeechPrefs(undefined)).toEqual(DEFAULT_SPEECH_PREFS)
    expect(clampSpeechPrefs({})).toEqual(DEFAULT_SPEECH_PREFS)
    expect(clampSpeechPrefs({ onlineTts: 'yes' as unknown as boolean }).onlineTts).toBe(false)
  })

  it('只有明确 true 才开启', () => {
    expect(clampSpeechPrefs({ onlineTts: true }).onlineTts).toBe(true)
  })

  it('字符串字段去空白、超长截断、空串回退', () => {
    expect(clampSpeechPrefs({ ttsModel: '  tts-1-hd  ' }).ttsModel).toBe('tts-1-hd')
    expect(clampSpeechPrefs({ voice: '' }).voice).toBe(DEFAULT_SPEECH_PREFS.voice)
    const long = 'x'.repeat(500)
    expect(clampSpeechPrefs({ ttsModel: long }).ttsModel.length).toBe(120)
  })
})

describe('parseSpeechPrefs', () => {
  it('空值与坏 JSON 都回退默认', () => {
    expect(parseSpeechPrefs(null)).toEqual(DEFAULT_SPEECH_PREFS)
    expect(parseSpeechPrefs('not json')).toEqual(DEFAULT_SPEECH_PREFS)
  })

  it('合法 JSON 合并缺省字段', () => {
    expect(parseSpeechPrefs('{"onlineTts":true,"ttsModel":"tts-1-hd"}')).toEqual({
      onlineTts: true,
      ttsModel: 'tts-1-hd',
      voice: DEFAULT_SPEECH_PREFS.voice,
    })
  })
})

describe('ttsCacheKey', () => {
  it('同词同参数稳定,与大小写/首尾空白无关', () => {
    expect(ttsCacheKey('Hello', 'tts-1', 'alloy')).toBe(ttsCacheKey('  hello ', 'tts-1', 'alloy'))
  })

  it('模型或音色不同则键不同', () => {
    expect(ttsCacheKey('hello', 'tts-1', 'alloy')).not.toBe(ttsCacheKey('hello', 'tts-1-hd', 'alloy'))
    expect(ttsCacheKey('hello', 'tts-1', 'alloy')).not.toBe(ttsCacheKey('hello', 'tts-1', 'nova'))
  })

  it('带 tts- 前缀,便于人工辨认', () => {
    expect(ttsCacheKey('hello', 'tts-1', 'alloy').startsWith('tts-')).toBe(true)
  })
})