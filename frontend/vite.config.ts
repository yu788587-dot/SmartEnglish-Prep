import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [react()],
  // Capacitor/WebView 内以相对路径加载资源(M8);HashRouter 不依赖服务器路由
  base: './',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
  },
  test: {
    // 目前只覆盖纯函数(关系规则 / 批量校验 / 撤销窗口判定),无需 jsdom
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
  },
})
