import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import type { Plugin } from "vite"
import { defineConfig } from "vitest/config"
import { rewriteDevComponentsRequest } from "./src/lib/dev-gallery-route.ts"

/**
 * 开发服务器的 `/components` 会被 Vite 的扩展名补全规则命根目录的 `components.json`
 * （shadcn 配置），直接返回 JSON 而不是 index.html。这里只在 dev 里把该请求重写成 `/`，
 * 交给前端路由判断；生产构建没有 dev server，不涉及。
 */
function devComponentsRoute(): Plugin {
  return {
    name: "mengine-dev-components-route",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        if (request.url) request.url = rewriteDevComponentsRequest(request.url)
        next()
      })
    },
  }
}

const apiPort = process.env.API_PORT ?? "3100"

export default defineConfig({
  plugins: [react(), tailwindcss(), devComponentsRoute()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
        rewrite: (requestPath) => requestPath.replace(/^\/api/, ""),
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: Number(process.env.WEB_PORT ?? 4173),
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
        rewrite: (requestPath) => requestPath.replace(/^\/api/, ""),
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
})
