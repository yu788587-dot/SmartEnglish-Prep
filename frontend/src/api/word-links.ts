import type { ChatMessage } from './ai-client'
import { wordLinksPayloadSchema, type WordLinksPayload } from '@/schemas/word-links'
import { gatewayChatJson } from './gateway'

/**
 * 在线轨:一次模型调用同时拿到「自身母词」与「全部关联词」。
 *
 * 刻意只调一次——母词与关系本来就出自同一份语义判断,拆成两次调用会让
 * Token 翻倍,还可能给出互相矛盾的母词。
 *
 * 复用 M1 透视镜的 JSON + Zod 范式(chatJson 内部已重试一次,失败降级)。
 * 把用户已有词表一并交给模型,让它优先连到库里真实存在的词,这样星空图上
 * 的连线两端大概率都有星星,而不是指向空处的悬空边。
 */

const SYSTEM_PROMPT = `You are a lexicography assistant for an English exam-prep app (IELTS / CET-4/6).
You are given one headword plus the list of words the learner already saved.
Reply with a SINGLE JSON object and nothing else: no markdown fences, no commentary.`

function userInstruction(word: string, vocabulary: string[], uiLang: string): string {
  const replyLang = uiLang === 'zh-CN' ? 'Simplified Chinese' : 'English'
  const vocab = vocabulary.length ? vocabulary.join(', ') : '(none yet)'
  return `Headword: "${word}"
Words the learner already has: ${vocab}

Return JSON shaped exactly like:
{"word":"<headword>","derivedFrom":"<mother word or null>","links":[{"word":"...","relation":"derivative|cognate|synonym|antonym|collocation","sharedStem":"..."}]}

Rules:
- "derivedFrom" = the mother word this headword derives from (e.g. "derivation" -> "derive"). Use null if it is itself a base word.
- "links": 3-12 entries. Prioritise words that appear in the learner's list above.
- "relation": "derivative" = shares a derivational suffix (-tion/-ment/-able/-ly/-ness/-ive/...);
  "cognate" = same root with an irregular spelling change;
  "synonym" / "antonym" = meaning based, must be usable at IELTS / CET register;
  "collocation" = a common multi-word phrase containing the headword.
- "sharedStem": the common stem when relation is derivative/cognate, else null.
- No invented words. If unsure, return fewer links.
- Any short gloss must be in ${replyLang}.
- No markdown fences, no commentary outside the JSON.`
}

export interface FetchPayloadResult {
  payload: WordLinksPayload | null
  /** 失败原因,供 UI 提示(如「未配置 Key」) */
  error?: 'unconfigured' | 'failed'
}

/**
 * 拉取「母词 + 关系」。任何失败(未配置 Key / 网络不可达 / 校验不过)都
 * 不抛错,由调用方回落到后缀规则兜底——详情页不能被 AI 拖垮。
 */
export async function fetchWordLinkPayload(
  word: string,
  vocabulary: string[],
  uiLang: string,
  signal?: AbortSignal,
): Promise<FetchPayloadResult> {
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userInstruction(word, vocabulary, uiLang) },
  ]
  try {
    const res = await gatewayChatJson(messages, wordLinksPayloadSchema, {
      signal,
      temperature: 0.2,
    })
    if (res.ok) return { payload: res.data }
    return { payload: null, error: 'failed' }
  } catch {
    return { payload: null, error: 'unconfigured' }
  }
}
