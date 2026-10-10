/**
 * 系统语音合成(Web Speech API)封装 —— 单词听写的发音来源。
 *
 * 刻意不引第三方依赖:桌面浏览器用系统语音,Android WebView 自带 Google TTS,
 * 装好英语语音包后完全离线可用,符合项目「本地优先」原则。
 *
 * M24 修复要点(针对"听写没有发音"):
 * 1. 语音列表只在拿到非空结果时缓存 —— 原先 1.2s 兜底拿到空数组也会把缓存钉死,
 *    之后再也不刷新;现在由常驻 voiceschanged 监听持续补齐,取用时也能同步补问一次。
 * 2. cancel 与 speak 错开 —— 队列本为空时保持同步朗读(不破坏 iOS 首次手势链),
 *    有内容需要打断时先 cancel、错开一帧再排新句,规避 Chrome「cancel 后同 tick speak 被吞」。
 * 3. 用 onstart 判定"真的开始读了" —— 2.2s 内没开始即判失败,不再静默等 6 秒。
 * 4. 失败返回结构化原因(unsupported / no-voice / blocked / error / timeout),
 *    界面按原因给出不同引导,不再一律"没有英语语音"。
 */

export interface SpeakOptions {
  /** BCP-47 语言标签,如 en-GB / en-US;雅思默认英音 */
  lang?: string
  /** 指定语音;为 null 时按 lang 自动挑一个 */
  voice?: SpeechSynthesisVoice | null
  /** 语速 0.1–2,听写默认偏慢 */
  rate?: number
  /** 连续朗读次数 */
  times?: number
}

export type SpeakFailureReason = 'unsupported' | 'no-voice' | 'blocked' | 'error'

export type SpeakResult = { ok: true } | { ok: false; reason: SpeakFailureReason }

/** 失败原因 → i18n 键名(`speech.fail.<key>`),界面按此取文案 */
export function speakFailureKey(reason: SpeakFailureReason): 'unsupported' | 'noVoice' | 'blocked' | 'error' {
  return reason === 'no-voice' ? 'noVoice' : reason
}

/** 未开始朗读的判定窗口(ms):比这更久没 onstart 就认为失败 */
const START_TIMEOUT_MS = 2200

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

let cachedVoices: SpeechSynthesisVoice[] = []
let listenAttached = false

/** 常驻监听 voiceschanged:语音列表是异步填充的,取到非空结果就持续保留最新值 */
function attachVoiceListener(): void {
  if (listenAttached || !isSpeechSupported()) return
  listenAttached = true
  window.speechSynthesis.addEventListener('voiceschanged', () => {
    const v = window.speechSynthesis.getVoices()
    if (v.length > 0) cachedVoices = v
  })
}

/** 同步取当前可用语音:缓存为空时现场补问一次(不等待,避免破坏手势链) */
export function getVoicesNow(): SpeechSynthesisVoice[] {
  if (!isSpeechSupported()) return []
  if (cachedVoices.length === 0) {
    const now = window.speechSynthesis.getVoices()
    if (now.length > 0) cachedVoices = now
  }
  return cachedVoices
}

/**
 * 等待语音列表就绪(异步填充有 1.2s 兜底);已就绪时立即返回。
 * 仅用于展示型场景(设置页自检、下拉框),朗读路径不依赖它,以免错过用户手势。
 */
export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!isSpeechSupported()) return Promise.resolve([])
  attachVoiceListener()
  const immediate = getVoicesNow()
  if (immediate.length > 0) return Promise.resolve(immediate)

  const synth = window.speechSynthesis
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      synth.removeEventListener('voiceschanged', finish)
      resolve(getVoicesNow())
    }
    synth.addEventListener('voiceschanged', finish)
    // 兜底:WebView 已装语音时可能永不触发 voiceschanged,超时再取一次
    window.setTimeout(finish, 1200)
  })
}

export function listEnglishVoices(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  return voices.filter((v) => v.lang.toLowerCase().startsWith('en'))
}

/** 精确匹配 lang,退一步匹配主语言(如 en-GB → 任意 en-*)。 */
export function pickVoice(
  voices: SpeechSynthesisVoice[],
  lang: string,
): SpeechSynthesisVoice | null {
  const target = lang.toLowerCase()
  return (
    voices.find((v) => v.lang.toLowerCase().replace('_', '-') === target) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(target.slice(0, 2))) ??
    null
  )
}

/** 用户手动指定的语音优先,否则按口音自动挑一个 */
export function resolveVoice(
  voices: SpeechSynthesisVoice[],
  lang: string,
  preferredUri = '',
): SpeechSynthesisVoice | null {
  const preferred = preferredUri ? voices.find((v) => v.voiceURI === preferredUri) : undefined
  return preferred ?? pickVoice(voices, lang)
}

/** 停止朗读。离开听写页或组件卸载时必须调用,否则会继续念下去。 */
export function cancelSpeech(): void {
  if (isSpeechSupported()) window.speechSynthesis.cancel()
}

function mapSpeechError(e: SpeechSynthesisErrorEvent): SpeakFailureReason {
  if (e.error === 'not-allowed') return 'blocked'
  if (
    e.error === 'voice-unavailable' ||
    e.error === 'language-unavailable' ||
    e.error === 'synthesis-unavailable'
  ) {
    return 'no-voice'
  }
  return 'error'
}

/**
 * 朗读一个词条并返回结构化结果:
 * - { ok: true }:正常读完;
 * - { ok: false, reason }:失败原因,由调用方按原因引导(不再静默)。
 *
 * 注意:iOS/Chrome 首次 speak() 必须发生在用户手势里,因此「开始听写」按钮要作为首次入口。
 */
export function speakWord(word: string, options: SpeakOptions = {}): Promise<SpeakResult> {
  if (!isSpeechSupported()) return Promise.resolve({ ok: false, reason: 'unsupported' })

  const { lang = 'en-GB', voice = null, rate = 0.85, times = 1 } = options
  const synth = window.speechSynthesis
  const total = Math.max(1, Math.min(5, Math.round(times)))

  return new Promise((resolve) => {
    let index = 0
    let started = false
    let settled = false
    let startTimer: number | undefined
    let overallTimer: number | undefined

    const hasEnglishVoice = () => listEnglishVoices(getVoicesNow()).length > 0

    const finish = (result: SpeakResult) => {
      if (settled) return
      settled = true
      window.clearTimeout(startTimer)
      window.clearTimeout(overallTimer)
      resolve(result)
    }

    /** 早失败:先置位(吸收随后的 canceled 事件),再清掉队列 */
    const fail = (reason: SpeakFailureReason) => {
      finish({ ok: false, reason })
      synth.cancel()
    }

    const failByCapability = () => {
      fail(hasEnglishVoice() ? 'blocked' : 'no-voice')
    }

    const speakOne = () => {
      if (settled) return
      started = false

      const utterance = new SpeechSynthesisUtterance(word)
      utterance.lang = lang
      utterance.rate = rate
      const resolved = voice ?? pickVoice(getVoicesNow(), lang)
      if (resolved) utterance.voice = resolved

      utterance.onstart = () => {
        started = true
        window.clearTimeout(startTimer)
      }
      utterance.onend = () => {
        index += 1
        if (index >= total) finish({ ok: true })
        else speakOne()
      }
      utterance.onerror = (e) => {
        if (settled) return
        finish({ ok: false, reason: mapSpeechError(e) })
      }

      // 没在窗口内开始读:若引擎已在实际发声(部分 WebView 不派发 onstart)则放行,否则判失败
      window.clearTimeout(startTimer)
      startTimer = window.setTimeout(() => {
        if (settled || started) return
        if (synth.speaking || synth.pending) {
          started = true
          return
        }
        failByCapability()
      }, START_TIMEOUT_MS)

      // 兜底:部分 WebView 在缺语音时既不触发 onend 也不触发 onerror
      window.clearTimeout(overallTimer)
      overallTimer = window.setTimeout(
        () => {
          if (settled) return
          if (started || synth.speaking || synth.pending) finish({ ok: true })
          else failByCapability()
        },
        word.length * 500 + 6000,
      )

      synth.speak(utterance)
    }

    if (synth.speaking || synth.pending) {
      // 有正在读的内容:先打断,再错开一帧排新句(Chrome 同 tick cancel→speak 偶发被吞)
      synth.cancel()
      window.setTimeout(speakOne, 60)
    } else {
      // 队列本来干净:同步朗读,保住首次点击的手势链(iOS/Chrome 要求)
      speakOne()
    }
  })
}