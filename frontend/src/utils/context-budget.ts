/**
 * M20:助教上下文预算与滑动窗口压缩(纯函数)。
 *
 * 长对话直接全量送模型会导致 token 成本线性上涨;这里在「保最新」的
 * 滑动窗口之上,把被裁掉的旧消息压缩成一条本地摘要(不调 AI,零成本),
 * 使模型仍保有「我们聊过什么」的粗粒度记忆。
 */

export interface BudgetMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** token 估算:CJK ≈ 1 token/字,拉丁 ≈ 1 token/4 字符(粗略但稳定可测)。 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk++
    else other++
  }
  return cjk + Math.ceil(other / 4)
}

/** 消息数组估算;每条消息加 4 token 的角色/结构开销。 */
export function estimateMessagesTokens(messages: BudgetMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0)
}

/**
 * 滑动窗口:从最新一条往前保留,直到预算用尽。
 * 至少保留最后 2 条(当前问题 + 最近一条上下文),即使超预算。
 * 返回 kept(保留)+ dropped(被裁掉的旧消息,保持时间顺序)。
 */
export function fitMessages(
  messages: BudgetMessage[],
  budgetTokens: number,
): { kept: BudgetMessage[]; dropped: BudgetMessage[] } {
  const kept: BudgetMessage[] = []
  let used = 0
  let i = messages.length - 1
  for (; i >= 0; i--) {
    const cost = estimateTokens(messages[i].content) + 4
    // 预算内收下;已保底 2 条后超出预算即停
    if (used + cost > budgetTokens && kept.length >= 2) break
    kept.unshift(messages[i])
    used += cost
  }
  return { kept, dropped: messages.slice(0, i + 1) }
}

/** 摘要中每条消息保留的最大字符数与条数上限(本地压缩,零成本)。 */
const SUMMARY_ITEM_CHARS = 120
const SUMMARY_MAX_ITEMS = 8
const SUMMARY_TOTAL_CHARS = 800

/**
 * 把被裁掉的旧消息压缩成一条摘要文本。
 * 每条取首行前 120 字符,最多 8 条,整体不超过 800 字符;
 * 空消息跳过;无可摘要内容返回 ''(调用方不加摘要)。
 */
export function compressDropped(dropped: BudgetMessage[]): string {
  const parts: string[] = []
  let total = 0
  for (const m of dropped) {
    if (parts.length >= SUMMARY_MAX_ITEMS) break
    const firstLine = m.content.replace(/\s+/g, ' ').trim()
    if (!firstLine) continue
    const piece =
      firstLine.length > SUMMARY_ITEM_CHARS
        ? `${firstLine.slice(0, SUMMARY_ITEM_CHARS)}…`
        : firstLine
    if (total + piece.length > SUMMARY_TOTAL_CHARS) break
    total += piece.length
    parts.push(`${m.role === 'user' ? '用户' : '助手'}: ${piece}`)
  }
  if (parts.length === 0) return ''
  return `【早期对话摘要】\n${parts.join('\n')}`
}

/**
 * 组装带预算的请求消息:system + (可选)压缩摘要 + 保留的最近历史。
 * 摘要以 system 角色插入,置于真实 system 之后、对话之前。
 */
export function buildBudgetedMessages(
  system: string,
  history: BudgetMessage[],
  budgetTokens: number,
): BudgetMessage[] {
  const { kept, dropped } = fitMessages(history, budgetTokens)
  const summary = compressDropped(dropped)
  const out: BudgetMessage[] = [{ role: 'system', content: system }]
  if (summary) out.push({ role: 'system', content: summary })
  out.push(...kept)
  return out
}
