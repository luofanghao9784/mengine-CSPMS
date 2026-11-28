import { render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { resetUnauthorizedNotificationForTests, setUnauthorizedHandler } from "../api/client"
import { clearToken, setToken } from "../api/token-store"
import type { MeSuccessBody } from "../api/types"
import { SessionProvider, useSession } from "./session-provider"

const DEMO_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

const demoMe: MeSuccessBody = {
  user: { id: "测试-用户-01", displayName: "演示用户（演示）", phoneMasked: "000****0001" },
  tenants: [
    {
      tenantId: "测试-租户-01",
      tenantName: "演示公司（演示）",
      kind: "staff",
      role: "company_user",
      isOwner: false,
      permissions: ["company.overview.view"],
    },
  ],
  projects: [],
  landing: { path: "/company/overview" },
}

function Probe() {
  const { state } = useSession()
  return <div data-testid="status">{state.status}</div>
}

describe("SessionProvider：启动恢复与 401", () => {
  beforeEach(() => {
    clearToken()
    resetUnauthorizedNotificationForTests()
    setUnauthorizedHandler(null)
    vi.unstubAllGlobals()
  })

  afterEach(() => {
    clearToken()
    vi.restoreAllMocks()
  })

  it("有令牌时调用 /auth/me 并进入 authenticated", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(demoMe), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated")
    })
    expect(fetchMock).toHaveBeenCalled()
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain("/auth/me")
  })

  it("/auth/me 返回 401 时进入 anonymous", async () => {
    setToken(DEMO_TOKEN, false)
    const onLogin = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "INVALID_CREDENTIALS", message: "未授权（演示）", requestId: "req-me-401" }),
        { status: 401, headers: { "content-type": "application/json" } },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    render(
      <SessionProvider onRequireLogin={onLogin}>
        <Probe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("anonymous")
    })
    expect(onLogin).toHaveBeenCalledTimes(1)
  })

  it("无令牌启动即为 anonymous", async () => {
    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("anonymous")
    })
  })
})