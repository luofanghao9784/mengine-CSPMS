import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import type { Plugin } from "vite"
import { defineConfig } from "vitest/config"
import { localDemoLogin } from "./scripts/local-demo-login.ts"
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
  plugins: [react(), tailwindcss(), devComponentsRoute(), localDemoLogin(apiPort)],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  worker: {
    format: "es",
    plugins: () => [{
      name: "pdf-worker-gzip",
      generateBundle(_, bundle) {
        // 保留原始脚本，为支持 gzip 的浏览器提供同版本预压缩文件。
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk" || !chunk.isEntry || chunk.name !== "pdf.worker") continue
          this.emitFile({
            type: "asset",
            fileName: chunk.fileName + ".gz",
            source: gzipSync(chunk.code, { level: 9 }),
          })
        }
      },
    }],
  },
  build: {
    rolldownOptions: {
      plugins: [{
        name: "pdf-image-decoders",
        generateBundle() {
          // PDF.js 使用固定文件名动态导入解码器，构建时保留文件名及许可。
          const dir = resolve(import.meta.dirname, "node_modules/pdfjs-dist/wasm")
          for (const name of ["jbig2", "openjpeg"]) {
            const codec = name.toUpperCase()
            for (const file of [name + "_nowasm_fallback.js", "LICENSE_" + codec, "LICENSE_PDFJS_" + codec]) {
              this.emitFile({ type: "asset", fileName: "pdf-decoders/" + file, source: readFileSync(resolve(dir, file)) })
            }
          }
        },
      }],
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: "ui", test: /node_modules\/(@base-ui|@floating-ui|@lanyun)\// },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
        rewrite: (requestPath) => requestPath.replace(/^\/api/, ""),
        // 一键登录可连续切换账号，开发代理不能缓存上一个账号的身份和业务数据。
        configure(proxy) {
          proxy.on("proxyRes", (response) => {
            response.headers["cache-control"] = "private, no-store"
          })
        },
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
    include: ["src/**/*.test.{ts,tsx}", "vite.config.proxy.test.ts"],
  },
})
