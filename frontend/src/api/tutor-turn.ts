/**
 * M20:助教单轮编排(带工具的多轮对话)。
 *
 * 流程(本地模式,最多 3 轮):
 *   1. 携带 tools 请求 → 模型返回 tool_calls?
 *   2. 读工具直接执行;写工具先 buildDiffPreview → confirmWrite() 用户确认,
 *      拒绝则以 "user declined" 回传(模型不得自行重试写操作)
 *   3. 工具结果以 role='tool' 消息回传,继续下一轮
 *   4. 无 tool_calls 的最终回答返回;tool 轮次不落库(入库仍是 {role,content})
 *
 * 降级路径:
 *   - 服务器模式:M7 代理不透传 tools → 纯对话
 *   - 配置 supportsTools=false 或请求 400 → 自动去掉 tools 重试一次
 */

import { useSettings } from '@/stores/settings'
import {
  AiRequestError,
  chatRaw,
  loadAiConfig,
  type ChatMessage,
  type ToolCall,
} from './ai-client'
import {
  buildDiffPreview,
  executeReadTool,
  openaiToolDefs,
  parseToolArgs,
  performWriteTool,
  toolSpecOf,
  type DiffPreview,
} from '@/utils/tutor-tools'

export interface RunTurnResult {
  content: string
  /** 本次实际执行/尝试的工具名序列,供 UI 展示 */
  toolTrace: string[]
  /** 因服务商不支持而降级为纯对话(无工具) */
  toolsDegraded: boolean
}

export async function runTutorTurn(args: {
  baseMessages: ChatMessage[]
  onStatus?: (status: string) => void
  /** 写操作 diff 确认;resolve(false) 表示用户拒绝 */
  confirmWrite?: (preview: DiffPreview) => Promise<boolean>
}): Promise<RunTurnResult> {
  const { aiMode, serverBaseUrl } = useSettings.getState()

  // 服务器模式:代理不透传 tools,纯对话
  if (aiMode === 'server' && serverBaseUrl) {
    const { gatewayChat } = await import('./gateway')
    const content = await gatewayChat(args.baseMessages)
    return { content, toolTrace: [], toolsDegraded: true }
  }

  const cfg = await loadAiConfig()
  const useTools = cfg.supportsTools !== false
  const defs = useTools ? openaiToolDefs() : undefined

  let messages: ChatMessage[] = [...args.baseMessages]
  const toolTrace: string[] = []
  let toolsDegraded = false

  for (let round = 0; round < 3; round++) {
    let result: { content: string; toolCalls: ToolCall[] }
    try {
      args.onStatus?.(round === 0 ? 'thinking' : 'calling tools')
      result = await chatRaw(cfg, messages, { tools: defs })
    } catch (e) {
      // 部分 OpenAI 兼容端点不支持 tools 时返回 400:去掉工具重试一次
      if (e instanceof AiRequestError && e.status === 400 && defs && !toolsDegraded) {
        toolsDegraded = true
        result = await chatRaw(cfg, messages)
      } else {
        throw e
      }
    }

    if (result.toolCalls.length === 0) {
      return { content: result.content, toolTrace, toolsDegraded }
    }

    // 记录 assistant 的工具调用请求
    messages = [
      ...messages,
      { role: 'assistant', content: result.content, tool_calls: result.toolCalls },
    ]

    for (const call of result.toolCalls) {
      const spec = toolSpecOf(call.function.name)
      const toolArgs = parseToolArgs(call.function.arguments)
      toolTrace.push(call.function.name)

      let toolResult: string
      if (!spec) {
        toolResult = JSON.stringify({ error: `unknown tool ${call.function.name}` })
      } else if (spec.write) {
        const preview = buildDiffPreview(call.function.name, toolArgs)
        if (!preview) {
          toolResult = JSON.stringify({ ok: false, error: 'invalid arguments' })
        } else {
          const approved = (await args.confirmWrite?.(preview)) ?? false
          if (approved) {
            toolResult = await performWriteTool(call.function.name, toolArgs)
          } else {
            toolResult = JSON.stringify({ ok: false, declined: true })
          }
        }
      } else {
        toolResult = await executeReadTool(call.function.name, toolArgs)
      }

      messages = [
        ...messages,
        {
          role: 'tool',
          tool_call_id: call.id,
          name: call.function.name,
          content: toolResult,
        },
      ]
    }
  }

  // 3 轮仍未收敛:最后一次无工具直答
  const final = await chatRaw(cfg, messages)
  return { content: final.content, toolTrace, toolsDegraded }
}
