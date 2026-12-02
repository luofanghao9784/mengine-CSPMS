import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { resetUnauthorizedNotificationForTests, setUnauthorizedHandler } from "../api/client"
import { clearToken, setToken } from "../api/token-store"
import type { MeSuccessBody, ProjectAccessBody } from "../api/types"
import { SessionProvider, useSession } from "./session-provider"
import { useProjectAccess } from "./use-project-access"

const DEMO_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

const demoMe: MeSuccessBody = {
  user: { id: "测试-用户-01", displayName: "演示用户（演示）", phoneMasked: "000****0001", isPlatformAdmin: false },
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

const demoAccess: ProjectAccessBody = {
  projectId: "test/pid-01",
  tenantId: "测试-租户-01",
  via: "member",
  role: "chief",
  position: "总监（演示）",
  permissions: ["project.home.view"],
}

function Probe() {
  const { state, rememberPersistHint } = useSession()
  return (
    <div>
      <div data-testid="status">{state.status}</div>
      <div data-testid="remember-hint">{rememberPersistHint?.kind ?? "none"}</div>
    </div>
  )
}

function DeepLinkProbe({ projectId }: { readonly projectId: string }) {
  const { entry } = useProjectAccess(projectId)
  return <div data-testid="access-status">{entry?.status ?? "none"}</div>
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
        JSON.stringify({ code: "UNAUTHENTICATED", message: "未授权（演示）", requestId: "req-me-401" }),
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

  it("/auth/me 返回 500 时保持 unknown，不置 anonymous", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "INTERNAL_ERROR", message: "服务异常（演示）", requestId: "req-me-500" }),
        { status: 500, headers: { "content-type": "application/json" } },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled()
    })
    expect(screen.getByTestId("status").textContent).toBe("unknown")
  })

  it("无令牌启动即为 anonymous", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("anonymous")
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("removeItem 抛异常时登出仍进入 anonymous", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(demoMe), { status: 200, headers: { "content-type": "application/json" } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetchMock)
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })

    function LogoutProbe() {
      const { state, logout } = useSession()
      return (
        <div>
          <div data-testid="status">{state.status}</div>
          <button type="button" onClick={() => void logout()}>
            退出
          </button>
        </div>
      )
    }

    render(
      <SessionProvider>
        <LogoutProbe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated")
    })

    await userEvent.click(screen.getByRole("button", { name: "退出" }))

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("anonymous")
    })
  })

  it("记住我写入失败时暴露 rememberPersistHint", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            token: DEMO_TOKEN,
            expiresAt: "2099-01-01T00:00:00.000Z",
            user: { id: "测试-用户-01", displayName: "演示用户（演示）" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(demoMe), { status: 200, headers: { "content-type": "application/json" } }),
      )
    vi.stubGlobal("fetch", fetchMock)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })

    function LoginProbe() {
      const { login } = useSession()
      return (
        <button type="button" onClick={() => void login("00000000001", "test-1234", true)}>
          登录
        </button>
      )
    }

    render(
      <SessionProvider>
        <Probe />
        <LoginProbe />
      </SessionProvider>,
    )

    await userEvent.click(screen.getByRole("button", { name: "登录" }))

    await waitFor(() => {
      expect(screen.getByTestId("remember-hint").textContent).toBe("remember_not_persisted")
    })
  })

  it("深链直进项目页：首屏即可拉取 access，路径编码且无未处理 rejection", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(
          new Response(JSON.stringify(demoMe), { status: 200, headers: { "content-type": "application/json" } }),
        )
      }
      if (url.includes("/projects/")) {
        expect(url).toContain(encodeURIComponent("test/pid-01"))
        return Promise.resolve(
          new Response(JSON.stringify(demoAccess), { status: 200, headers: { "content-type": "application/json" } }),
        )
      }
      return Promise.resolve(new Response("{}", { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)

    const rejectionHandler = vi.fn()
    window.addEventListener("unhandledrejection", rejectionHandler)

    render(
      <SessionProvider>
        <DeepLinkProbe projectId="test/pid-01" />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("access-status").textContent).toBe("ready")
    })
    expect(rejectionHandler).not.toHaveBeenCalled()
    window.removeEventListener("unhandledrejection", rejectionHandler)
  })
})