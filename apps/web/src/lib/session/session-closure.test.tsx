import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "@/App"
import { LOGIN_NOTICE_STORAGE_KEY } from "@/app/login-notice"
import { apiRequest, resetUnauthorizedNotificationForTests, setUnauthorizedHandler } from "@/lib/api/client"
import {
  bindProjectAccessFetcher,
  clearProjectCache,
  ensureProjectAccessLoaded,
  getProjectAccessCache,
} from "@/lib/api/project-access-cache"
import { getApiActiveTenantId, resetApiActiveTenantForTests } from "@/lib/api/session-tenant"
import { clearToken, getToken, setToken } from "@/lib/api/token-store"
import type { MeSuccessBody, ProjectAccessBody } from "@/lib/api/types"
import { loadProjectAccess } from "@/lib/session/project-access-fetch"
import { SessionProvider, useSession } from "@/lib/session/session-provider"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "@/test/motion-env"

const DEMO_TOKEN = "test-demo-jwt-session-closure-0123456789"
const EXPIRED_NOTICE = "登录已过期，请重新登录"
const PID = "测试-项目-会话闭环"

const companyMe: MeSuccessBody = {
  user: { id: "测试-用户-闭环", displayName: "演示管理员（演示）", phoneMasked: "000****0001", isPlatformAdmin: false },
  tenants: [
    {
      tenantId: "test-tenant-closure-01",
      tenantName: "演示公司（演示）",
      kind: "staff",
      role: "company_admin",
      isOwner: false,
      permissions: ["company.overview.view", "company.project.view"],
    },
  ],
  projects: [],
  landing: { path: "/company/overview" },
}

const cachedAccess: ProjectAccessBody = {
  projectId: PID,
  tenantId: "test-tenant-closure-01",
  via: "member",
  role: "chief",
  position: "总监（演示）",
  permissions: ["project.home.view"],
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearToken()
  clearProjectCache()
  resetUnauthorizedNotificationForTests()
  resetApiActiveTenantForTests()
  setUnauthorizedHandler(null)
  stubMatchMedia(false)
  intersection = stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearToken()
  clearProjectCache()
  resetApiActiveTenantForTests()
  setUnauthorizedHandler(null)
  bindProjectAccessFetcher(loadProjectAccess)
  window.localStorage.clear()
  window.sessionStorage.clear()
})

/** 先往项目访问缓存里放一条真实可读的条目，随后由登出/401 清空。 */
async function seedProjectAccessCache(): Promise<void> {
  bindProjectAccessFetcher(vi.fn().mockResolvedValue(cachedAccess))
  await ensureProjectAccessLoaded(PID)
}

function LogoutProbe() {
  const session = useSession()
  return (
    <div>
      <div data-testid="status">{session.state.status}</div>
      <button type="button" onClick={() => void session.logout()}>
        退出
      </button>
    </div>
  )
}

function CompanyRequestProbe() {
  const session = useSession()
  const trigger401 = async () => {
    await apiRequest("/company/overview")
  }
  return (
    <div>
      <div data-testid="status">{session.state.status}</div>
      <button type="button" onClick={() => void trigger401()}>
        发起公司请求
      </button>
    </div>
  )
}

describe("M6 会话过期", () => {
  it("已登录会话在受保护页收到 401：提示过期并带 returnTo 回登录页", async () => {
    setToken(DEMO_TOKEN, false)
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyMe))
        if (url.includes("/company/projects")) {
          return Promise.resolve(
            jsonResponse(
              { code: "UNAUTHENTICATED", message: "登录已失效（演示）", requestId: "req-expired" },
              401,
            ),
          )
        }
        return Promise.resolve(jsonResponse({}, 404))
      }),
    )

    window.history.pushState({}, "", "/company/projects")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(window.location.search).toContain("returnTo=%2Fcompany%2Fprojects")
    expect(await screen.findByText(EXPIRED_NOTICE)).toBeInTheDocument()
    expect(getToken()).toBeNull()
    expect(getApiActiveTenantId()).toBeNull()
  })

  it("本来未登录直接打开受保护页：进登录页但不显示「过期」提示", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    window.history.pushState({}, "", "/company/projects")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByText(EXPIRED_NOTICE)).not.toBeInTheDocument()
    expect(window.sessionStorage.getItem(LOGIN_NOTICE_STORAGE_KEY)).toBeNull()
  })
})

describe("M7 登出与会话失效后的缓存清理", () => {
  it("登出时清空项目访问缓存、租户与令牌", async () => {
    setToken(DEMO_TOKEN, false)
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyMe))
        if (url.includes("/auth/logout")) return Promise.resolve(new Response(null, { status: 204 }))
        return Promise.resolve(jsonResponse({}, 404))
      }),
    )

    render(
      <SessionProvider>
        <LogoutProbe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated")
    })
    expect(getApiActiveTenantId()).toBe("test-tenant-closure-01")
    await seedProjectAccessCache()
    expect(getProjectAccessCache(PID)).toBeDefined()

    await userEvent.click(screen.getByRole("button", { name: "退出" }))

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("anonymous")
    })
    expect(getProjectAccessCache(PID)).toBeUndefined()
    expect(getApiActiveTenantId()).toBeNull()
    expect(getToken()).toBeNull()
  })

  it("401 时清空项目访问缓存与租户，并告知调用方“曾持有令牌”", async () => {
    setToken(DEMO_TOKEN, false)
    const onRequireLogin = vi.fn()
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyMe))
        if (url.includes("/company/overview")) {
          return Promise.resolve(
            jsonResponse(
              { code: "UNAUTHENTICATED", message: "登录已失效（演示）", requestId: "req-401" },
              401,
            ),
          )
        }
        return Promise.resolve(jsonResponse({}, 404))
      }),
    )

    render(
      <SessionProvider onRequireLogin={onRequireLogin}>
        <CompanyRequestProbe />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated")
    })
    await seedProjectAccessCache()
    expect(getProjectAccessCache(PID)).toBeDefined()

    await userEvent.click(screen.getByRole("button", { name: "发起公司请求" }))

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("anonymous")
    })
    expect(getProjectAccessCache(PID)).toBeUndefined()
    expect(getApiActiveTenantId()).toBeNull()
    expect(getToken()).toBeNull()
    expect(onRequireLogin).toHaveBeenCalledWith({ hadToken: true })
  })
})