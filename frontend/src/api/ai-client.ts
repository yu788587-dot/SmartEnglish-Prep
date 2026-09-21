import { z } from 'zod'
import { db } from '@/db'
import { aiConfigSchema, type AiConfig } from '@/schemas/ai-config'

export type { AiConfig }

const AI_SETTINGS_KEY = 'ai'

/** AI 未配置或配置损坏:引导用户去设置页。 */
export class AiNotConfiguredError extends Error {
  constructor(message = 'AI service is not configured') {
    super(message)
    this.name = 'AiNotConfiguredError'
  }
}

export async function loadAiConfig(): Promise<AiConfig> {
  const row = await db.settings.get(AI_SETTINGS_KEY)
  if (!row) throw new AiNotConfiguredError()
  const parsed = aiConfigSchema.safeParse(JSON.parse(row.value))
  if (!parsed.success) throw new AiNotConfiguredError()
  return parsed.data
}

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** assistant 消息携带的工具调用请求(M20 function calling) */
  tool_calls?: ToolCall[]
  /** tool 消息对应的调用 id */
  tool_call_id?: string
  /** tool 消息的工具名 */
  name?: string
}

export interface ChatOptions {
  /** 要求 JSON mode(response_format: json_object) */
  json?: boolean
  temperature?: number
  signal?: AbortSignal
  /** OpenAI function calling 工具定义;仅直连模式透传 */
  tools?: unknown[]
}

export class AiRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'AiRequestError'
  }
}

function serializeMessages(messages: ChatMessage[]): unknown[] {
  // 序列化保留 tool 轮次字段;剔除 undefined 避免部分服务商 400
  return messages.map((m) => {
    const out: Record<string, unknown> = { role: m.role, content: m.content }
    if (m.tool_calls) out.tool_calls = m.tool_calls
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id
    if (m.name) out.name = m.name
    return out
  })
}

/**
 * 非流式对话,返回完整响应消息(含 tool_calls)。
 * chat() 的底层;M20 助教工具编排使用。
 */
export async function chatRaw(
  config: AiConfig,
  messages: ChatMessage[],
  opts: ChatOptions = {},
): Promise<{ content: string; toolCalls: ToolCall[] }> {
  const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: serializeMessages(messages),
      temperature: opts.temperature ?? 0.3,
      ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
      ...(opts.tools && opts.tools.length > 0 ? { tools: opts.tools } : {}),
    }),
    signal: opts.signal,
  })
  if (!res.ok) {
    throw new AiRequestError(`AI request failed with HTTP ${res.status}`, res.status)
  }
  const data: unknown = await res.json()
  const message = (data as { choices?: { message?: Record<string, unknown> }[] })?.choices?.[0]
    ?.message
  if (!message) {
    throw new AiRequestError('AI response has no message content')
  }
  const content = typeof message.content === 'string' ? message.content : ''
  const toolCalls = Array.isArray(message.tool_calls) ? (message.tool_calls as ToolCall[]) : []
  return { content, toolCalls }
}

/** OpenAI 兼容 /chat/completions,非流式。 */
export async function chat(
  config: AiConfig,
  messages: ChatMessage[],
  opts: ChatOptions = {},
): Promise<string> {
  const { content } = await chatRaw(config, messages, opts)
  if (!content) {
    throw new AiRequestError('AI response has no message content')
  }
  return content
}

/**
 * JSON mode + Zod 校验 + 失败重试一次 + 降级。
 * 成功:{ ok: true, data };两次都失败:{ ok: false, rawText } —— 调用方以纯文本展示,不允许崩溃。
 */
export async function chatJson<T>(
  config: AiConfig,
  messages: ChatMessage[],
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  opts: ChatOptions = {},
): Promise<{ ok: true; data: T } | { ok: false; rawText: string }> {
  let lastRaw = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await chat(config, messages, { ...opts, json: true })
    lastRaw = text
    try {
      const stripped = text
        .replace(/^\s*```(?:json)?\s*/, '')
        .replace(/\s*```\s*$/, '')
        .trim()
      return { ok: true, data: schema.parse(JSON.parse(stripped)) }
    } catch {
      // 解析或校验失败:重试一次
    }
  }
  return { ok: false, rawText: lastRaw }
}

/** 流式对话(SSE);返回完整文本。供降级展示与后续助教使用。 */
export async function chatStream(
  config: AiConfig,
  messages: ChatMessage[],
  onDelta: (delta: string) => void,
  opts: ChatOptions = {},
): Promise<string> {
  const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages,
      temperature: opts.temperature ?? 0.3,
      stream: true,
    }),
    signal: opts.signal,
  })
  if (!res.ok || !res.body) {
    throw new AiRequestError(`AI request failed with HTTP ${res.status}`, res.status)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (payload === '[DONE]') continue
      try {
        const delta =
          (JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] })
            ?.choices?.[0]?.delta?.content ?? ''
        if (delta) {
          full += delta
          onDelta(delta)
        }
      } catch {
        // 忽略不完整的 SSE 片段
      }
    }
  }
  return full
}
