import { describe, expect, it } from "vitest"

import viteConfig from "./vite.config.ts"

describe("vite 开发代理", () => {
  it("将 /api 代理到可配置端口并去掉前缀", () => {
    const server = viteConfig.server
    expect(server?.proxy).toBeDefined()
    const apiProxy = server?.proxy?.["/api"]
    expect(apiProxy).toBeDefined()
    if (!apiProxy || typeof apiProxy !== "object") throw new Error("缺少 /api 代理配置")
    expect(apiProxy.rewrite).toBeTypeOf("function")
    expect(apiProxy.rewrite?.("/api/auth/me")).toBe("/auth/me")
    expect(apiProxy.rewrite?.("/api/projects?status=open")).toBe("/projects?status=open")
    expect(apiProxy.target).toBe("http://127.0.0.1:" + (process.env.API_PORT ?? "3100"))
  })
})
