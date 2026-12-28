import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "@/App"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "@/test/motion-env"
import { clearToken, getToken, setToken, TOKEN_STORAGE_KEY } from "@/lib/api/token-store"
import type { MeSuccessBody } from "@/lib/api/types"

const FAKE_PHONE = "00000000001"
const FAKE_PASSWORD = "test-1234"
const DEMO_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

const companyAdminMe: MeSuccessBody = {
  user: { id: "测试-用户-01", displayName: "演示管理员（演示）", phoneMasked: "000****0001", isPlatformAdmin: false },
  tenants: [
    {
      tenantId: "测试-租户-01",
      tenantName: "演示公司（演示）",
      kind: "staff",
      role: "company_admin",
      isOwner: false,
      permissions: ["company.overview.view", "company.project.view"],
    },
  ],
  projects: [{ projectId: "demo-pid-001", tenantId: "测试-租户-01", code: "P-01", name: "测试（演示）", status: "in_progress", via: "member", role: "chief", position: "总监（演示）" }],
  landing: { path: "/company/overview" },
}

const singleProjectMe: MeSuccessBody = {
  ...companyAdminMe,
  tenants: [],
  projects: [companyAdminMe.projects[0]!],
  landing: { path: "/projects/demo-pid-001/home" },
}

const multiProjectMe: MeSuccessBody = {
  ...companyAdminMe,
  tenants: [{ ...companyAdminMe.tenants[0]!, role: "company_user" }],
  projects: [
    companyAdminMe.projects[0]!,
    { ...companyAdminMe.projects[0]!, projectId: "demo-pid-002", code: "P-02", name: "测试二（演示）" },
  ],
  landing: { path: "/projects" },
}

const platformAdminMe: MeSuccessBody = {
  user: {
    id: "测试-平台用户-01",
    displayName: "测试-平台管理员（演示）",
    phoneMasked: "100****1999",
    isPlatformAdmin: true,
  },
  tenants: [],
  projects: [],
  landing: { path: "/platform/home/users" },
}

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearToken()
  stubMatchMedia(false)
  intersection = stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearToken()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

describe("F-23 登录与守卫", () => {
  it("正向：已登录访问受保护页不被拦到登录", async () => {
    const { setToken } = await import("@/lib/api/token-store")
    setToken(DEMO_TOKEN, false)
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
        if (url.includes("/projects/")) {
          return Promise.resolve(
            jsonResponse({
              projectId: "demo-pid-001",
              tenantId: "测试-租户-01",
              via: "member",
              role: "chief",
              position: "总监（演示）",
              permissions: ["project.home.view"],
            }),
          )
        }
        return Promise.resolve(jsonResponse({}, 404))
      }),
    )
    window.history.pushState({}, "", "/company/overview")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    expect(screen.queryByRole("heading", { level: 2, name: "登录" })).not.toBeInTheDocument()
  })

  it("反向：未登录访问受保护页重定向到登录并带 returnTo", async () => {
    vi.stubGlobal("fetch", vi.fn())
    window.history.pushState({}, "", "/company/members")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(window.location.search).toContain("returnTo=%2Fcompany%2Fmembers")
  })

  it("成功登录公司管理员落到 /company/overview", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ token: DEMO_TOKEN, expiresAt: "2099-01-01T00:00:00.000Z", user: companyAdminMe.user }),
      )
      .mockResolvedValueOnce(jsonResponse(companyAdminMe))
      .mockResolvedValue(jsonResponse(companyAdminMe))
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    const loginCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/auth/login"))
    expect(loginCalls).toHaveLength(1)
    expect(screen.queryByRole("button", { name: "打开小梦" })).not.toBeInTheDocument()
  })

  it("单项目外部联系人落到项目首页", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ token: DEMO_TOKEN, expiresAt: "2099-01-01T00:00:00.000Z", user: singleProjectMe.user }),
      )
      .mockResolvedValue(jsonResponse(singleProjectMe))
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-001/home")
    })
    expect(screen.queryByRole("button", { name: "打开小梦" })).not.toBeInTheDocument()
  })

  it("多项目成员落到 /projects", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ token: DEMO_TOKEN, expiresAt: "2099-01-01T00:00:00.000Z", user: multiProjectMe.user }),
      )
      .mockResolvedValue(jsonResponse(multiProjectMe))
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects")
    })
  })

  it("平台管理员登录落到 /platform/home/users 并渲染平台概览", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ token: DEMO_TOKEN, expiresAt: "2099-01-01T00:00:00.000Z", user: platformAdminMe.user }),
      )
      .mockResolvedValue(jsonResponse(platformAdminMe))
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/platform/home/users")
    })
    expect(await screen.findByRole("heading", { level: 2, name: "平台概览" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "打开小梦" })).not.toBeInTheDocument()
  })

  it("非平台账号深链 /platform/home/users 显示 403", async () => {
    setToken(DEMO_TOKEN, false)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(companyAdminMe)))

    window.history.pushState({}, "", "/platform/home/users")
    render(<App />)
    act(() => intersection.intersectAll())

    expect(await screen.findByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(screen.getByText("403")).toBeInTheDocument()
    expect(window.location.pathname).toBe("/platform/home/users")
  })

  it("记住我开启时刷新保持登录态", async () => {
    setToken(DEMO_TOKEN, true)
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(companyAdminMe))
    vi.stubGlobal("fetch", fetchMock)

    window.history.pushState({}, "", "/company/overview")
    const first = render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })

    first.unmount()
    window.history.pushState({}, "", "/company/overview")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    expect(getToken()).toBe(DEMO_TOKEN)
  })

  it.each([
    [401, "INVALID_CREDENTIALS", "未能获取您的权限信息，请确认用户名或密码是否正确"],
    [403, "ACCOUNT_DISABLED", "账号已停用，请联系公司管理员"],
    [403, "NO_WORKSPACE", "当前账号未关联公司或项目，无法登录，请联系管理员"],
  ])("登录失败 %i 显示对应文案", async (status, code, message) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ code, message: "服务端（演示）", requestId: "req-fail" }, status),
      )
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    expect(await screen.findByRole("alert")).toHaveTextContent(message)
  })

  it("429 显示分钟数", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        jsonResponse({ code: "LOGIN_RATE_LIMITED", message: "限流", requestId: "req-429" }, 429, {
          "Retry-After": "120",
        }),
      ),
    )

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    expect(await screen.findByRole("alert")).toHaveTextContent("尝试次数过多，请 2 分钟后再试")
  })

  it("合法 returnTo 登录后回到原页", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ token: DEMO_TOKEN, expiresAt: "2099-01-01T00:00:00.000Z", user: companyAdminMe.user }),
      )
      .mockResolvedValue(jsonResponse(companyAdminMe))
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login?returnTo=%2Fprojects%2Fdemo-pid-001%2Frecords")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-001/records")
    })
  })

  it("已登录访问 /login 跳到落点", async () => {
    setToken(DEMO_TOKEN, false)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(companyAdminMe)))

    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
  })

  it("不勾选时令牌在 sessionStorage，关闭标签（存储清空）后回到登录", async () => {
    setToken(DEMO_TOKEN, false)
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(companyAdminMe)))

    window.history.pushState({}, "", "/company/overview")
    const first = render(<App />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    first.unmount()

    // 关闭标签：浏览器清空 sessionStorage，内存里的令牌也随之丢失。
    window.sessionStorage.clear()
    clearToken()

    window.history.pushState({}, "", "/company/overview")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
  })

  it("401 过期令牌（不勾选）跳转到登录并清空两处存储", async () => {
    setToken(DEMO_TOKEN, false)
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    let calledBack = 0
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/auth/me")) {
          calledBack += 1
          return Promise.resolve(
            jsonResponse({ code: "UNAUTHENTICATED", message: "未授权", requestId: "req-401" }, 401),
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
    expect(calledBack).toBeGreaterThanOrEqual(1)
    expect(getToken()).toBeNull()
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })
})

describe("平台与公司工作区", () => {
  const first = { ...companyAdminMe.tenants[0]!, tenantId: "test-a" }
  const second = { ...first, tenantId: "test-b", tenantName: "测试-公司乙" }
  const external = { ...first, tenantId: "test-external", tenantName: "测试-外部公司", kind: "external", role: null, permissions: [] }
  const dual = { ...platformAdminMe, platformRole: "admin", tenants: [first, second, external] }
  const platformButton = "当前工作区：平台端，切换工作区"
  const companyButton = "当前工作区：测试-公司乙，切换工作区"

  function open(me: MeSuccessBody, path = "/", signedIn = true) {
    const tenantHeaders: (string | null)[] = []
    const platformHeaders: (string | null)[] = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/me")) return jsonResponse(me)
      if (url.endsWith("/auth/login")) return jsonResponse({ token: DEMO_TOKEN, user: me.user })
      const tenant = new Headers(init?.headers).get("X-Tenant-Id")
      if (url.includes("/company/overview")) tenantHeaders.push(tenant)
      if (url.includes("/platform/")) platformHeaders.push(tenant)
      return jsonResponse({}, 404)
    })
    vi.stubGlobal("fetch", fetchMock)
    if (signedIn) setToken(DEMO_TOKEN, false)
    window.history.pushState({}, "", path)
    const view = render(<App />)
    act(() => intersection.intersectAll())
    return { ...view, tenantHeaders, platformHeaders, fetchMock }
  }

  it("首次进入平台，选择公司后请求带正确租户，刷新并重登恢复公司，切回平台仍沿用原会话", async () => {
    const user = userEvent.setup()
    const initial = open(dual)
    await user.click(await screen.findByRole("button", { name: platformButton }))
    expect(window.location.pathname).toBe("/platform/home/users")
    expect(screen.getByRole("link", { name: "监理公司" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "进入项目" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: external.tenantName })).not.toBeInTheDocument()
    expect(screen.getByRole("option", { name: first.tenantName })).toHaveAttribute("aria-selected", "false")
    await user.click(screen.getByRole("option", { name: second.tenantName }))
    expect(await screen.findByRole("button", { name: companyButton })).toBeInTheDocument()
    expect(window.location.pathname).toBe("/company/overview")
    expect(screen.queryByRole("link", { name: "监理公司" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "进入项目" })).toBeInTheDocument()
    await waitFor(() => expect(initial.tenantHeaders[0]).toBe(second.tenantId))
    expect(initial.fetchMock.mock.calls.filter(([url]) => url.endsWith("/auth/login"))).toHaveLength(0)
    initial.unmount()

    const refreshed = open(dual, "/company/overview")
    await waitFor(() => expect(refreshed.tenantHeaders[0]).toBe(second.tenantId))
    refreshed.unmount()
    clearToken()
    const restored = open(dual, "/login", false)
    await user.type(await screen.findByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: "登录" }))
    await user.click(await screen.findByRole("button", { name: companyButton }))
    expect(screen.getByRole("option", { name: second.tenantName })).toHaveAttribute("aria-selected", "true")
    await user.click(screen.getByRole("button", { name: "切换到平台端" }))
    expect(await screen.findByRole("button", { name: platformButton })).toBeInTheDocument()
    await waitFor(() => expect(restored.platformHeaders[0]).toBeNull())
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(restored.fetchMock.mock.calls.filter(([url]) => url.endsWith("/auth/login"))).toHaveLength(1)
    restored.unmount()
    open(dual)
    expect(await screen.findByRole("button", { name: platformButton })).toBeInTheDocument()
  })

  it("同一浏览器不跨账号恢复，优先回跳，移除公司授权后忽略旧偏好", async () => {
    const user = userEvent.setup()
    const initial = open(dual)
    await user.click(await screen.findByRole("button", { name: platformButton }))
    await user.click(screen.getByRole("option", { name: second.tenantName }))
    expect(await screen.findByRole("button", { name: companyButton })).toBeInTheDocument()
    initial.unmount()
    const other = open({ ...dual, user: { ...dual.user, id: "测试-另一账号" } })
    expect(await screen.findByRole("button", { name: platformButton })).toBeInTheDocument()
    other.unmount()
    const revoked = open({ ...dual, tenants: [first, external] })
    await user.click(await screen.findByRole("button", { name: platformButton }))
    expect(screen.queryByRole("option", { name: second.tenantName })).not.toBeInTheDocument()
    await user.click(screen.getByRole("option", { name: first.tenantName }))
    await waitFor(() => expect(revoked.tenantHeaders[0]).toBe(first.tenantId))
    revoked.unmount()
    open(dual, "/login?returnTo=%2Fplatform%2Fhome%2Fusers")
    expect(await screen.findByRole("button", { name: platformButton })).toBeInTheDocument()
  })

  it("单公司双身份从折叠侧栏切回收费管理，按平台角色限制菜单", async () => {
    const user = userEvent.setup()
    const billing = { ...dual, tenants: [first], platformRole: "billing", landing: { path: "/platform/home/prices" } }
    open(billing, "/company/overview")
    await user.click(await screen.findByRole("button", { name: "折叠侧栏" }))
    await user.click(screen.getByRole("button", { name: `当前工作区：${first.tenantName}，切换工作区` }))
    await user.click(screen.getByRole("button", { name: "切换到平台端" }))
    expect(await screen.findByRole("button", { name: platformButton })).toBeInTheDocument()
    expect(window.location.pathname).toBe("/platform/home/prices")
    expect(screen.queryByRole("link", { name: "系统管理" })).not.toBeInTheDocument()
  })

  it("存储不可用时使用平台默认入口，选择公司后仍可切换公司并更新租户头", async () => {
    const get = Storage.prototype.getItem
    const set = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
      if (key.startsWith("mengine:workspace:")) throw new DOMException("测试-禁止读取", "SecurityError")
      return get.call(this, key)
    })
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith("mengine:workspace:")) throw new DOMException("测试-禁止写入", "QuotaExceededError")
      set.call(this, key, value)
    })
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const user = userEvent.setup()
    const view = open(dual)
    await user.click(await screen.findByRole("button", { name: platformButton }))
    await user.click(screen.getByRole("option", { name: second.tenantName }))
    await waitFor(() => expect(view.tenantHeaders[0]).toBe(second.tenantId))
    await user.click(screen.getByRole("button", { name: companyButton }))
    await user.type(screen.getByRole("textbox", { name: "搜索公司" }), first.tenantName)
    expect(screen.queryByRole("option", { name: second.tenantName })).not.toBeInTheDocument()
    await user.click(screen.getByRole("option", { name: first.tenantName }))
    await waitFor(() => expect(view.tenantHeaders.at(-1)).toBe(first.tenantId))
    expect(log).toHaveBeenCalledWith("无法读取工作区偏好", "SecurityError")
    expect(log).toHaveBeenCalledWith("无法保存工作区偏好", "QuotaExceededError")
  })

  it("仅平台权限或仅有外部联系人身份时无公司入口，直接访问公司首页被拒绝", async () => {
    const platform = { ...platformAdminMe, tenants: [external] }
    const view = open(platform)
    expect(await screen.findByRole("link", { name: "监理公司" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /切换工作区/ })).not.toBeInTheDocument()
    view.unmount()
    const denied = open(platform, "/company/overview")
    expect(await screen.findByRole("heading", { name: "没有访问权限" })).toBeInTheDocument()
    expect(denied.tenantHeaders).toHaveLength(0)
  })

  it("失去平台权限后仍可进入授权公司，不能通过切换器或直链进入平台", async () => {
    const company = { ...companyAdminMe, user: { ...dual.user, isPlatformAdmin: false } }
    const user = userEvent.setup()
    const view = open(company)
    await user.click(await screen.findByRole("button", { name: "进入项目" }))
    expect(screen.queryByRole("button", { name: "切换到平台端" })).not.toBeInTheDocument()
    view.unmount()
    const denied = open(company, "/platform/home/users")
    expect(await screen.findByRole("heading", { name: "没有访问权限" })).toBeInTheDocument()
    expect(denied.platformHeaders).toHaveLength(0)
  })
})
