import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useEffect, useRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { apiRequest } from "@/lib/api/client"
import { getApiActiveTenantId, resetApiActiveTenantForTests } from "@/lib/api/session-tenant"
import { setToken, clearToken } from "@/lib/api/token-store"
import type { MeSuccessBody } from "@/lib/api/types"

import { SessionProvider, useSession } from "./session-provider"

const DEMO_TOKEN = "test-demo-jwt-tenant-wiring-0123456789"

const multiTenantMe: MeSuccessBody = {
  user: { id: "测试-用户-mt", displayName: "演示多公司（演示）", phoneMasked: "000****0099", isPlatformAdmin: false },
  tenants: [
    {
      tenantId: "test-tenant-mt-01",
      tenantName: "演示公司甲（演示）",
      kind: "staff",
      role: "company_admin",
      isOwner: false,
      permissions: ["company.overview.view"],
    },
    {
      tenantId: "test-tenant-mt-02",
      tenantName: "演示公司乙（演示）",
      kind: "staff",
      role: "company_admin",
      isOwner: false,
      permissions: ["company.overview.view"],
    },
  ],
  projects: [],
  landing: { path: "/company/overview" },
}

/**
 * 模拟公司级页面：认证一完成就由「子组件」的 effect 发首个公司级请求。
 * React 会先执行子组件 effect、再执行 Provider 的 effect，所以这条路径正是 M1 竞态的现场。
 */
function FirstCompanyRequestProbe() {
  const session = useSession()
  const fired = useRef(false)
  useEffect(() => {
    if (session.state.status !== "authenticated" || fired.current) return
    fired.current = true
    void apiRequest("/company/overview")
  }, [session.state.status])
  return <div data-testid="status">{session.state.status}</div>
}

function TenantSwitcherProbe() {
  const session = useSession()
  if (session.state.status !== "authenticated") {
    return <p>未登录</p>
  }
  return (
    <button
      type="button"
      onClick={async () => {
        session.setCurrentTenantId("test-tenant-mt-02")
        await apiRequest("/company/overview")
      }}
    >
      切换公司并请求
    </button>
  )
}

beforeEach(() => {
  resetApiActiveTenantForTests()
  clearToken()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearToken()
  resetApiActiveTenantForTests()
})

describe("F-30b 会话 currentTenant 驱动 X-Tenant-Id", () => {
  it("正向：setCurrentTenantId 后公司级请求带新租户头", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(multiTenantMe), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    render(
      <SessionProvider>
        <TenantSwitcherProbe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(getApiActiveTenantId()).toBe("test-tenant-mt-01")
    })

    const user = userEvent.setup()
    const switchButton = await screen.findByRole("button", { name: "切换公司并请求" })
    await user.click(switchButton)

    await waitFor(() => {
      expect(getApiActiveTenantId()).toBe("test-tenant-mt-02")
    })
    const companyCall = fetchMock.mock.calls.find((call) => String(call[0]).includes("/company/overview"))
    expect(companyCall).toBeDefined()
    const init = companyCall?.[1] as RequestInit
    expect(new Headers(init.headers).get("X-Tenant-Id")).toBe("test-tenant-mt-02")
  })

  it("M1 复现：子组件首个 effect 发出的公司级请求也必须带租户头", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(multiTenantMe), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    render(
      <SessionProvider>
        <FirstCompanyRequestProbe />
      </SessionProvider>,
    )

    await waitFor(() => {
      const companyCall = fetchMock.mock.calls.find((call) =>
        String(call[0]).includes("/company/overview"),
      )
      expect(companyCall).toBeDefined()
      const init = companyCall?.[1] as RequestInit
      expect(new Headers(init.headers).get("X-Tenant-Id")).toBe("test-tenant-mt-01")
    })
  })
})