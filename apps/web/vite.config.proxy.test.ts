import { describe, expect, it } from "vitest"

import viteConfig from "./vite.config"

describe("vite 开发代理", () => {
  it("将 /api 代理到可配置端口并去掉前缀", () => {
    const server = viteConfig.server
    expect(server?.proxy).toBeDefined()
    const apiProxy = server?.proxy?.["/api"]
    expect(apiProxy).toBeDefined()
    if (typeof apiProxy === "object" && apiProxy !== null && "rewrite" in apiProxy) {
      const rewrite = apiProxy.rewrite as (path: string) => string
      expect(rewrite("/api/auth/me")).toBe("/auth/me")
    }
    if (typeof apiProxy === "object" && apiProxy !== null && "target" in apiProxy) {
      expect(String(apiProxy.target)).toMatch(/127\.0\.0\.1:\d+/)
    }
  })
})