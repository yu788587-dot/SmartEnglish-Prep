import { defineConfig, type Plugin } from 'vitest/config'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'

/**
 * M26:把 onnxruntime-web 的 wasm 运行时作为本地静态资源提供(/ort/*)。
 *
 * 架构红线「不依赖运行时 CDN」:transformers.js 默认从 jsDelivr 拉 wasm,
 * 这里改为:
 * - dev:中间件直接读 node_modules(避免把 ~70MB 二进制落到仓库);
 * - build:以静态资源产出到 dist/ort/(打包进 Capacitor APK,断网可用)。
 */
function ortWasmLocal(): Plugin {
  const ortDist = fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/', import.meta.url))
  const files = [
    'ort-wasm-simd-threaded.wasm',
    'ort-wasm-simd-threaded.mjs',
    'ort-wasm-simd-threaded.asyncify.wasm',
    'ort-wasm-simd-threaded.asyncify.mjs',
    'ort-wasm-simd-threaded.jsep.wasm',
    'ort-wasm-simd-threaded.jsep.mjs',
  ]
  const mime: Record<string, string> = {
    '.wasm': 'application/wasm',
    '.mjs': 'text/javascript',
  }
  return {
    name: 'sep-ort-wasm-local',
    configureServer(server) {
      server.middlewares.use('/ort', (req, res, next) => {
        const name = path.basename((req.url ?? '').split('?')[0])
        if (!files.includes(name)) {
          next()
          return
        }
        const file = path.join(ortDist, name)
        if (!fs.existsSync(file)) {
          res.statusCode = 404
          res.end('not found')
          return
        }
        res.setHeader('Content-Type', mime[path.extname(name)] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        fs.createReadStream(file).pipe(res)
      })
    },
    generateBundle() {
      for (const name of files) {
        this.emitFile({
          type: 'asset',
          fileName: `ort/${name}`,
          source: fs.readFileSync(path.join(ortDist, name)),
        })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), ortWasmLocal()],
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
