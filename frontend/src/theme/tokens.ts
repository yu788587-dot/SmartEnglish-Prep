import { theme, type ThemeConfig } from 'antd'

/**
 * 沉浸纸感阅读风(DESIGN.md v1):
 * 暖白纸底 + 墨色文字 + 胡桃木单强调;标题用衬线,正文用无衬线保证 UI 密度。
 * 次级文字一律从纸/墨色相取色(finish review:禁止中性灰)。
 *
 * 夜间模式(夜间书房)只覆盖同名变量,组件 CSS 无需任何改动——变量名仍是
 * 「世界」语义(paper/ink/hairline/walnut),反转的是明度而非命名。
 */

export const SERIF_FONT =
  "'Literata Variable', Georgia, 'Source Han Serif SC', 'Noto Serif SC', 'Songti SC', SimSun, serif"

export const SANS_FONT =
  '-apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif'

/** 用户可选的三档;system 跟随 prefers-color-scheme。 */
export type ThemeMode = 'system' | 'day' | 'night'
export type ResolvedTheme = 'day' | 'night'

const DAY_TOKEN = {
  colorPrimary: '#8A5A3B',
  colorInfo: '#8A5A3B',
  // 成功态同样走胡桃木家族,维持单强调色世界(finish review finding 2)
  colorSuccess: '#6E4429',
  colorBgBase: '#F7F3EC',
  colorBgContainer: '#FFFDF8',
  colorTextBase: '#2B2622',
  colorTextSecondary: '#6B5D52',
  colorTextTertiary: '#7E6F60',
  colorBorder: '#DCD3C4',
  colorBorderSecondary: '#E9E2D5',
  // 禁用态保持可感知(finish review finding 9):约 3:1 而非 1.65:1
  colorTextDisabled: '#85745F',
  colorBgTextHover: 'rgba(138, 90, 59, 0.06)',
  borderRadius: 6,
  fontFamily: SANS_FONT,
} as const

const NIGHT_TOKEN = {
  colorPrimary: '#C08A5E',
  colorInfo: '#C08A5E',
  // 深色底上成功态需要更高明度才能维持同样的可辨度
  colorSuccess: '#8FAE8F',
  colorBgBase: '#1E1B18',
  colorBgContainer: '#262220',
  colorTextBase: '#EDE6DA',
  colorTextSecondary: '#B3A897',
  colorTextTertiary: '#96897A',
  colorBorder: '#4A423A',
  colorBorderSecondary: '#38312B',
  colorTextDisabled: '#6E655A',
  colorBgTextHover: 'rgba(192, 138, 94, 0.14)',
  borderRadius: 6,
  fontFamily: SANS_FONT,
} as const

const DAY_COMPONENTS = {
  Layout: {
    siderBg: '#F1EBE0',
    headerBg: '#F7F3EC',
    bodyBg: '#F7F3EC',
  },
  Menu: {
    itemBg: 'transparent',
    itemSelectedBg: '#E9E0D0',
    itemSelectedColor: '#5C3A22',
    itemHoverBg: 'rgba(138, 90, 59, 0.06)',
    activeBarBorderWidth: 0,
  },
  Card: {
    colorBgContainer: '#FFFDF8',
  },
  Message: {
    contentBg: '#FFFDF8',
  },
} as const

const NIGHT_COMPONENTS = {
  Layout: {
    siderBg: '#171513',
    headerBg: '#1E1B18',
    bodyBg: '#1E1B18',
  },
  Menu: {
    itemBg: 'transparent',
    itemSelectedBg: '#3A322B',
    itemSelectedColor: '#EBD9C4',
    itemHoverBg: 'rgba(192, 138, 94, 0.14)',
    activeBarBorderWidth: 0,
  },
  Card: {
    colorBgContainer: '#262220',
  },
  Message: {
    contentBg: '#262220',
  },
} as const

/** 按解析后的模式产出 ThemeConfig。algorithm 差异交给 antd,纸墨色相由 token 钉死。 */
export function paperThemeFor(resolved: ResolvedTheme): ThemeConfig {
  return resolved === 'night'
    ? {
        algorithm: theme.darkAlgorithm,
        token: { ...NIGHT_TOKEN },
        components: { ...NIGHT_COMPONENTS },
      }
    : {
        algorithm: theme.defaultAlgorithm,
        token: { ...DAY_TOKEN },
        components: { ...DAY_COMPONENTS },
      }
}

/** 既有引用保持可用(浅色世界)。 */
export const paperTheme: ThemeConfig = paperThemeFor('day')
