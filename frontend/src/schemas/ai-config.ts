import { z } from 'zod'

export const aiConfigSchema = z.object({
  baseUrl: z.string().url(),
  apiKey: z.string().min(1),
  model: z.string().min(1),
  /** 能力标记:是否支持 OpenAI function calling;缺省视为支持,运行期 400 自动降级 */
  supportsTools: z.boolean().optional(),
})

export type AiConfig = z.infer<typeof aiConfigSchema>

/** 常用服务商预设;均为 OpenAI 兼容协议,浏览器直连。 */
export const PROVIDER_PRESETS = {
  deepseek: {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  siliconflow: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
  },
  /** 本地推理:无需真实 Key(schema min(1) 由预设占位值满足) */
  ollama: {
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
    apiKey: 'ollama',
    supportsTools: true,
  },
  lmstudio: {
    baseUrl: 'http://localhost:1234/v1',
    model: 'local-model',
    apiKey: 'lmstudio',
    supportsTools: true,
  },
} as const
