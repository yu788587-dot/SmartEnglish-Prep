import { useEffect, useMemo, useState } from 'react'
import type { ThemeConfig } from 'antd'
import { useSettings } from '@/stores/settings'
import { paperThemeFor, type ResolvedTheme, type ThemeMode } from './tokens'

/**
 * 主题桥:把「用户选择」+「系统偏好」解析成实际生效的世界,并同步到三处:
 *
 *   1. <html data-theme> —— 驱动 index.css 里的 CSS 变量分支(纸感 / 夜间书房)
 *   2. antd ThemeConfig  —— 通过 ConfigProvider 切 algorithm 与 token
 *   3. <meta name="theme-color"> —— 移动端状态栏底色,避免出现白条
 *
 * 组件侧一律只读 CSS 变量,不判断当前是深是浅——变量名本身是「世界语义」
 * (paper / ink / hairline / walnut),夜间只反转明度,组件代码零改动。
 */

const DARK_QUERY = '(prefers-color-scheme: dark)'

const DAY_PAPER = '#F7F3EC'
const NIGHT_PAPER = '#1E1B18'

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(DARK_QUERY).matches
}

export interface UseThemeResult {
  /** 用户选择的档位 */
  mode: ThemeMode
  /** 实际生效的世界;mode=system 时跟随系统 */
  resolved: ResolvedTheme
  /** 给 ConfigProvider 的 theme */
  theme: ThemeConfig
  setMode: (mode: ThemeMode) => void
}

export function useTheme(): UseThemeResult {
  const mode = useSettings((s) => s.theme)
  const setMode = useSettings((s) => s.setTheme)
  const [systemDark, setSystemDark] = useState(systemPrefersDark)

  useEffect(() => {
    const mq = window.matchMedia(DARK_QUERY)
    // 先对齐一次,避免SSR/首次渲染的默认值与系统不一致
    setSystemDark(mq.matches)
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const resolved: ResolvedTheme = mode === 'system' ? (systemDark ? 'night' : 'day') : mode
  const theme = useMemo(() => paperThemeFor(resolved), [resolved])

  useEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-theme', resolved)
    root.style.colorScheme = resolved === 'night' ? 'dark' : 'light'
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', resolved === 'night' ? NIGHT_PAPER : DAY_PAPER)
  }, [resolved])

  return { mode, resolved, theme, setMode }
}
