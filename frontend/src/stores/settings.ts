import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ThemeMode } from '@/theme/tokens'

export type UiLang = 'zh-CN' | 'en'
export type AiMode = 'local' | 'server'

export type { ThemeMode }

interface SettingsState {
  lang: UiLang
  aiMode: AiMode
  serverBaseUrl: string
  theme: ThemeMode
  /** 跟随系统时的实际解析结果,由 useTheme 写入,供状态展示与调试使用 */
  setLang: (lang: UiLang) => void
  setAiMode: (mode: AiMode) => void
  setServerBaseUrl: (url: string) => void
  setTheme: (theme: ThemeMode) => void
}

/**
 * 界面级设置(语言/AI 模式/主题);学习数据与功能偏好一律存 Dexie,不走这里。
 *
 * ⚠️ persist key `sep.ui-settings` 被 i18n/index.ts 的 detectLang() 硬编码读取
 * (parsed.state.lang),用于在 store 水合前就确定界面语言。可以新增字段,
 * 但绝不能改 key 名或移动 lang 的位置,否则语言引导会失效。
 */
export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      lang: 'zh-CN',
      aiMode: 'local',
      serverBaseUrl: 'http://localhost:8000',
      theme: 'system',
      setLang: (lang) => set({ lang }),
      setAiMode: (aiMode) => set({ aiMode }),
      setServerBaseUrl: (serverBaseUrl) => set({ serverBaseUrl }),
      setTheme: (theme) => set({ theme }),
    }),
    { name: 'sep.ui-settings' },
  ),
)
