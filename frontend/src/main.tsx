import React from 'react'
import ReactDOM from 'react-dom/client'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import enUS from 'antd/locale/en_US'
import App from './App'
import { useSettings } from './stores/settings'
import { useTheme } from './theme/useTheme'
import '@fontsource-variable/literata'
import './i18n'
import './index.css'

function Root() {
  const lang = useSettings((s) => s.lang)
  const { theme } = useTheme()
  return (
    <ConfigProvider locale={lang === 'zh-CN' ? zhCN : enUS} theme={theme}>
      <App />
    </ConfigProvider>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
)
