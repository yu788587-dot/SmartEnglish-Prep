import { describe, it, expect } from 'vitest'
import {
  getVoicesNow,
  isSpeechSupported,
  listEnglishVoices,
  loadVoices,
  pickVoice,
  resolveVoice,
  speakFailureKey,
  speakWord,
} from './speech'

/** node 环境没有真实 SpeechSynthesisVoice,这里只造结构等价的假对象 */
function voice(name: string, lang: string, voiceURI = name): SpeechSynthesisVoice {
  return {
    name,
    lang,
    voiceURI,
    default: false,
    localService: true,
  } as SpeechSynthesisVoice
}

const VOICES: SpeechSynthesisVoice[] = [
  voice('Daniel', 'en-GB'),
  voice('Samantha', 'en-US'),
  voice('Tingting', 'zh-CN'),
]

describe('pickVoice', () => {
  it('先精确匹配 lang,再退到主语言', () => {
    expect(pickVoice(VOICES, 'en-GB')?.name).toBe('Daniel')
    // 目标 en-AU 无精确匹配 → 退到任意 en-*
    expect(pickVoice(VOICES, 'en-AU')?.name).toBe('Daniel')
  })

  it('兼容下划线写法(en_GB)', () => {
    const v = [voice('Legacy', 'en_GB')]
    expect(pickVoice(v, 'en-GB')?.name).toBe('Legacy')
  })

  it('没有任何英语语音时返回 null', () => {
    expect(pickVoice([voice('Tingting', 'zh-CN')], 'en-GB')).toBeNull()
  })
})

describe('resolveVoice', () => {
  it('优先用户指定的 voiceURI', () => {
    expect(resolveVoice(VOICES, 'en-GB', 'Samantha')?.name).toBe('Samantha')
  })

  it('指定无效或为空时回退到按口音自动挑', () => {
    expect(resolveVoice(VOICES, 'en-GB', 'NotExist')?.name).toBe('Daniel')
    expect(resolveVoice(VOICES, 'en-US', '')?.name).toBe('Samantha')
  })
})

describe('listEnglishVoices', () => {
  it('只保留 en-* 语音', () => {
    expect(listEnglishVoices(VOICES).map((v) => v.name)).toEqual(['Daniel', 'Samantha'])
  })
})

describe('speakFailureKey', () => {
  it('no-voice 映射为 noVoice,其余原样', () => {
    expect(speakFailureKey('no-voice')).toBe('noVoice')
    expect(speakFailureKey('blocked')).toBe('blocked')
    expect(speakFailureKey('unsupported')).toBe('unsupported')
    expect(speakFailureKey('error')).toBe('error')
  })
})

describe('无 speechSynthesis 环境(测试运行在 node)', () => {
  it('能力探测安全返回 false / 空数组', () => {
    expect(isSpeechSupported()).toBe(false)
    expect(getVoicesNow()).toEqual([])
  })

  it('loadVoices 直接给出空列表,不挂起', async () => {
    await expect(loadVoices()).resolves.toEqual([])
  })

  it('speakWord 返回结构化失败原因,不抛错', async () => {
    await expect(speakWord('hello')).resolves.toEqual({ ok: false, reason: 'unsupported' })
  })
})