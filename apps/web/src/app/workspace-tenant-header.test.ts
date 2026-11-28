import { afterEach, describe, expect, it, vi } from "vitest"

import { apiRequest } from "@/lib/api/client"
import { setToken } from "@/lib/api/token-store"

describe("F-30b 多公司切换后 X-Tenant-Id", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("正向：设置 tenantId 后公司级请求带头", async () => {
    setToken("test-token-demo-tenant-header-0123456789", false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ user: { id: "u", displayName: "演示", phoneMasked: "0" }, tenants: [], projects: [], landing: { path: "/" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    await apiRequest("/company/overview", { tenantId: "demo-tenant-02" })
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(new Headers(init.headers).get("X-Tenant-Id")).toBe("demo-tenant-02")
  })
})