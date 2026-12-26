import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "@/App"
import { LOGIN_NOTICE_STORAGE_KEY } from "@/app/login-notice"
import { apiRequest } from "@/lib/api/client"
import { getProjectAccessCache } from "@/lib/api/project-access-cache"
import { clearToken, getToken, setToken, TOKEN_STORAGE_KEY } from "@/lib/api/token-store"
import type { MeSuccessBody, ProjectAccessBody } from "@/lib/api/types"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "@/test/motion-env"

const DEMO_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"
const PID = "demo-pid-001"
const DISPLAY = "演示管理员（演示）"
const OLD_PWD = "test-old-654321"
const NEW_PWD = "test-new-765432"

const companyAdminMe: MeSuccessBody = {
  user: { id: "测试-用户-01", displayName: DISPLAY, phoneMasked: "000****0001", isPlatformAdmin: false },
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
  projects: [
    {
      projectId: PID,
      tenantId: "测试-租户-01",
      code: "P-01（演示）",
      name: "测试-监理项目（演示）",
      status: "in_progress",
      via: "member",
      role: "chief",
      position: "总监（演示）",
    },
  ],
  landing: { path: "/company/overview" },
}

const externalMeNullRoles: MeSuccessBody = {
  user: { id: "测试-外部-01", displayName: "演示外部（演示）", phoneMasked: "000****0002", isPlatformAdmin: false },
  tenants: [],
  projects: [
    {
      projectId: PID,
      tenantId: "测试-租户-01",
      code: "P-01（演示）",
      name: "测试-监理项目（演示）",
      status: "in_progress",
      via: "member",
      role: null,
      position: null,
    },
  ],
  landing: { path: `/projects/${PID}/home` },
}

const projectAccess: ProjectAccessBody = {
  projectId: PID,
  tenantId: "测试-租户-01",
  via: "member",
  role: "chief",
  position: "总监（演示）",
  permissions: ["project.home.view", "project.record.view"],
}

let intersection: ReturnType<typeof stubIntersectionObserver>

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function authorizationFromCall(call: unknown[]): string | null {
  const init = call[1] as RequestInit | undefined
  if (init === undefined) return null
  const raw = init.headers
  if (raw === undefined) return null
  const headers = raw instanceof Headers ? raw : new Headers(raw as HeadersInit)
  return headers.get("Authorization")
}

function callsWithBearer(fetchMock: ReturnType<typeof vi.fn>, token: string): number {
  return fetchMock.mock.calls.filter((call) => authorizationFromCall(call)?.includes(token)).length
}

async function openUserMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const slot = document.querySelector('[data-slot="shell-user-menu"]')
  expect(slot).toBeTruthy()
  const trigger = slot?.querySelector("button")
  expect(trigger).toBeTruthy()
  await user.click(trigger!)
}

async function mountProjectHome(fetchMock: ReturnType<typeof vi.fn>): Promise<void> {
  setToken(DEMO_TOKEN, false)
  window.history.pushState({}, "", `/projects/${PID}/home`)
  render(<App />)
  act(() => intersection.intersectAll())
  await waitFor(() => {
    expect(screen.queryByRole("heading", { level: 2, name: "登录" })).not.toBeInTheDocument()
  })
  await waitFor(() => {
    expect(getProjectAccessCache(PID)?.status).toBe("ready")
  })
  expect(callsWithBearer(fetchMock, DEMO_TOKEN)).toBeGreaterThan(0)
}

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

describe("登录页记住登录", () => {
  const LOGIN_PHONE = "00000000009"
  const LOGIN_PASSWORD = "test-login-1234"

  it("勾选后令牌写 localStorage，退出登录清空两种存储且不存密码", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/login")) {
        return Promise.resolve(
          jsonResponse({
            token: DEMO_TOKEN,
            expiresAt: "2099-01-01T00:00:00.000Z",
            user: companyAdminMe.user,
          }),
        )
      }
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/logout")) return Promise.resolve(new Response(null, { status: 204 }))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), LOGIN_PHONE)
    await user.type(screen.getByLabelText("密码"), LOGIN_PASSWORD)
    await user.click(screen.getByRole("checkbox", { name: "记住登录（7 天）" }))
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key === null) continue
        expect(storage.getItem(key)).not.toContain(LOGIN_PASSWORD)
      }
    }

    // 退出前人为放一份 sessionStorage 令牌，验证退出会同时清掉两处存储。
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, DEMO_TOKEN)
    await openUserMenu(user)
    expect(screen.getByRole("menu", { name: "账号菜单" })).toHaveTextContent("000****0001")
    await user.click(screen.getByRole("menuitem", { name: "退出登录" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(getToken()).toBeNull()
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })

  it("不勾选时令牌写入 sessionStorage，localStorage 无令牌，退出后两处都清空且都不含密码", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/login")) {
        return Promise.resolve(
          jsonResponse({
            token: DEMO_TOKEN,
            expiresAt: "2099-01-01T00:00:00.000Z",
            user: companyAdminMe.user,
          }),
        )
      }
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/logout")) return Promise.resolve(new Response(null, { status: 204 }))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), LOGIN_PHONE)
    await user.type(screen.getByLabelText("密码"), LOGIN_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })

    const loginCall = fetchMock.mock.calls.find((call) => String(call[0]).includes("/auth/login"))
    expect(loginCall).toBeDefined()
    const loginInit = (loginCall as unknown[])[1] as RequestInit | undefined
    expect(JSON.parse(String(loginInit?.body))).toMatchObject({ remember: false })

    expect(getToken()).toBe(DEMO_TOKEN)
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key === null) continue
        expect(storage.getItem(key)).not.toContain(LOGIN_PASSWORD)
      }
    }

    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "退出登录" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(getToken()).toBeNull()
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })
})

describe("UserMenu 退出登录", () => {
  it("正向：退出后清缓存与令牌并跳登录，后续请求不带旧 Authorization", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/logout")) return Promise.resolve(new Response(null, { status: 204 }))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)
    const callsBeforeLogout = fetchMock.mock.calls.length

    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "退出登录" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(getToken()).toBeNull()
    expect(getProjectAccessCache(PID)).toBeUndefined()

    const afterCalls = fetchMock.mock.calls.slice(callsBeforeLogout)
    const logoutCall = afterCalls.find((call) => String(call[0]).includes("/auth/logout"))
    expect(logoutCall).toBeDefined()
    expect(authorizationFromCall(logoutCall!)).toContain(DEMO_TOKEN)

    const meAttempt = await apiRequest("/auth/me")
    expect(meAttempt.ok).toBe(false)
    const afterLogoutIndex = fetchMock.mock.calls.findIndex((call) => String(call[0]).includes("/auth/logout"))
    const tail = fetchMock.mock.calls.slice(afterLogoutIndex + 1)
    expect(tail.some((call) => authorizationFromCall(call)?.includes(DEMO_TOKEN))).toBe(false)
  })

  it("网络错误：登出接口失败也清本地令牌并跳回登录页", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      if (url.includes("/auth/logout")) return Promise.reject(new TypeError("测试-网络不可用"))
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)
    expect(getToken()).toBe(DEMO_TOKEN)

    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "退出登录" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(getToken()).toBeNull()
    expect(getProjectAccessCache(PID)).toBeUndefined()
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/auth/logout"))).toBe(true)
  })

  it("反向：登出接口返回 401 时不显示「登录已过期」", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/logout")) {
        return Promise.resolve(
          jsonResponse(
            { code: "UNAUTHENTICATED", message: "会话已吊销（演示）", requestId: "req-logout-401" },
            401,
          ),
        )
      }
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)

    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "退出登录" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    await screen.findByRole("heading", { level: 2, name: "登录" })
    expect(screen.queryByText("登录已过期，请重新登录")).not.toBeInTheDocument()
    expect(getToken()).toBeNull()
    expect(window.sessionStorage.getItem(LOGIN_NOTICE_STORAGE_KEY)).toBeNull()
  })

  it("反向：主动退出期间其他业务请求 401 也不覆盖为过期提示", async () => {
    let resolveLogout!: (response: Response) => void
    const logoutPending = new Promise<Response>((resolve) => {
      resolveLogout = resolve
    })
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/logout")) return logoutPending
      if (url.includes("/company/overview")) {
        return Promise.resolve(
          jsonResponse(
            { code: "UNAUTHENTICATED", message: "登录已失效（演示）", requestId: "req-business-401" },
            401,
          ),
        )
      }
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)

    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "退出登录" }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/auth/logout"))).toBe(true)
    })

    await apiRequest("/company/overview", { tenantId: "test-tenant-business" })
    resolveLogout(new Response(null, { status: 204 }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    await screen.findByRole("heading", { level: 2, name: "登录" })
    expect(screen.queryByText("登录已过期，请重新登录")).not.toBeInTheDocument()
    expect(getToken()).toBeNull()
  })

  it("反向：未退出时受保护请求仍带 Bearer 令牌", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    await mountProjectHome(fetchMock)
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(callsWithBearer(fetchMock, DEMO_TOKEN)).toBeGreaterThan(0)
    expect(window.location.pathname).toBe(`/projects/${PID}/home`)
  })
})

describe("UserMenu 修改密码", () => {
  async function fillChangePasswordForm(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "账号与安全" }))
    const center = screen.getByRole("dialog", { name: "账号中心" })
    await user.click(within(center).getByRole("button", { name: "修改密码" }))
    const dialog = await screen.findByRole("dialog", { name: "修改密码" })
    const passwordInputs = () => dialog.querySelectorAll<HTMLInputElement>('input[type="password"]')
    await waitFor(() => {
      expect(passwordInputs().length).toBe(3)
    })
    const [oldInput, newInput, confirmInput] = passwordInputs()
    expect(oldInput).toBeDefined()
    expect(newInput).toBeDefined()
    expect(confirmInput).toBeDefined()
    await user.type(oldInput!, OLD_PWD)
    await user.type(newInput!, NEW_PWD)
    await user.type(confirmInput!, NEW_PWD)
  }

  async function submitChangePasswordForm(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await fillChangePasswordForm(user)
    const dialog = screen.getByRole("dialog", { name: "修改密码" })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
  }

  it("反向：三个必填项为空时分别提示对应文案，不发改密请求", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)
    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "账号与安全" }))
    const center = screen.getByRole("dialog", { name: "账号中心" })
    await user.click(within(center).getByRole("button", { name: "修改密码" }))
    const dialog = await screen.findByRole("dialog", { name: "修改密码" })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(within(dialog).getByText("请输入原密码")).toBeInTheDocument()
    expect(within(dialog).getByText("请输入新密码")).toBeInTheDocument()
    expect(within(dialog).getByText("请再次输入新密码")).toBeInTheDocument()
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/auth/change_password"))).toBe(false)
  })

  it("正向：改密成功写提示、直接清本地会话并跳登录，不再请求登出接口", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/change_password")) return Promise.resolve(new Response(null, { status: 204 }))
      if (url.includes("/auth/logout")) return Promise.resolve(new Response(null, { status: 204 }))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)
    // mountProjectHome 以「不勾选」登录，令牌应在 sessionStorage；改密成功后清空。
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()

    await submitChangePasswordForm(user)

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    await waitFor(() => {
      expect(screen.getByText("密码修改成功")).toBeInTheDocument()
    })
    expect(getToken()).toBeNull()
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/auth/change_password"))).toBe(true)
    // 后端改密 204 已吊销全部旧会话：前端不再发必然 401 的 /auth/logout。
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/auth/logout"))).toHaveLength(0)

    await apiRequest("/auth/me")
    const changeIndex = fetchMock.mock.calls.findIndex((call) =>
      String(call[0]).includes("/auth/change_password"),
    )
    const tail = fetchMock.mock.calls.slice(changeIndex + 1)
    expect(tail.some((call) => authorizationFromCall(call)?.includes(DEMO_TOKEN))).toBe(false)
  })

  it("正向：改密成功 → 回登录页 → 点重置密码，始终走普通提示且不出现登录失败", async () => {
    // 即使登出接口被误发并返回 401，也不能再写成登录失败；本用例断言它根本没有被请求。
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/change_password")) return Promise.resolve(new Response(null, { status: 204 }))
      if (url.includes("/auth/logout")) {
        return Promise.resolve(
          jsonResponse(
            { code: "UNAUTHENTICATED", message: "会话已吊销（演示）", requestId: "req-change-logout-401" },
            401,
          ),
        )
      }
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)
    await submitChangePasswordForm(user)

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    const status = await screen.findByRole("status")
    expect(status).toHaveTextContent("密码修改成功")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByText("未能获取您的权限信息，请确认用户名或密码是否正确")).not.toBeInTheDocument()
    expect(screen.queryByText("登录已过期，请重新登录")).not.toBeInTheDocument()
    expect(getToken()).toBeNull()
    expect(window.sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/auth/logout"))).toHaveLength(0)
    // 改密后没有新的登录提交。
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/auth/login"))).toHaveLength(0)
    expect(window.sessionStorage.getItem(LOGIN_NOTICE_STORAGE_KEY)).toBeNull()

    await user.click(screen.getByRole("button", { name: "重置密码" }))
    expect(screen.getByRole("status")).toHaveTextContent("请联系管理员重置密码")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByText("未能获取您的权限信息，请确认用户名或密码是否正确")).not.toBeInTheDocument()
    // 重置密码仍然只给固定指引，不发请求。
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/auth/login"))).toHaveLength(0)
  })

  it("正向：改密接口 401 时清会话、带 returnTo 回登录且不循环", async () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState")
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/change_password")) {
        return Promise.resolve(
          jsonResponse({ code: "UNAUTHENTICATED", message: "未授权（演示）", requestId: "req-cp-401" }, 401),
        )
      }
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)

    await submitChangePasswordForm(user)

    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(window.location.search).toContain(`returnTo=%2Fprojects%2F${PID}%2Fhome`)
    expect(getToken()).toBeNull()

    const loginReplacements = replaceSpy.mock.calls.filter(
      (call) => typeof call[2] === "string" && String(call[2]).startsWith("/login"),
    )
    expect(loginReplacements.length).toBeLessThanOrEqual(2)
    const afterChangePassword = fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes("/auth/change_password"),
    )
    const indexAfter = fetchMock.mock.calls.indexOf(afterChangePassword[0]!)
    const tail = fetchMock.mock.calls.slice(indexAfter + 1)
    expect(tail.some((call) => authorizationFromCall(call)?.includes(DEMO_TOKEN))).toBe(false)
    replaceSpy.mockRestore()
  })

  it("反向：改密 401 后不会再次带着旧令牌请求 me", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/change_password")) {
        return Promise.resolve(
          jsonResponse({ code: "UNAUTHENTICATED", message: "未授权（演示）", requestId: "req-cp-401b" }, 401),
        )
      }
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)

    await submitChangePasswordForm(user)
    await waitFor(() => expect(window.location.pathname).toBe("/login"))

    const changePasswordIndex = fetchMock.mock.calls.findIndex((call) =>
      String(call[0]).includes("/auth/change_password"),
    )
    const tail = fetchMock.mock.calls.slice(changePasswordIndex + 1)
    expect(tail.filter((call) => authorizationFromCall(call)?.includes(DEMO_TOKEN))).toHaveLength(0)
  })

  it("正向：改密失败展示错误且仍保持登录", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/change_password")) {
        return Promise.resolve(
          jsonResponse({ code: "OLD_PASSWORD_INCORRECT", message: "原密码不正确", requestId: "req-cp-400" }, 400),
        )
      }
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)

    await submitChangePasswordForm(user)

    expect(await screen.findByRole("alert")).toHaveTextContent("原密码不正确")
    expect(window.location.pathname).toBe(`/projects/${PID}/home`)
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/auth/logout"))).toBe(false)
  })

  it("反向：新密码不满足策略时只提示，不调改密接口也不登出", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)

    await openUserMenu(user)
    await user.click(screen.getByRole("menuitem", { name: "账号与安全" }))
    const center = screen.getByRole("dialog", { name: "账号中心" })
    await user.click(within(center).getByRole("button", { name: "修改密码" }))
    const dialog = await screen.findByRole("dialog", { name: "修改密码" })
    const inputs = dialog.querySelectorAll<HTMLInputElement>('input[type="password"]')
    await waitFor(() => expect(inputs.length).toBe(3))
    await user.type(inputs[0]!, OLD_PWD)
    await user.type(inputs[1]!, "short")
    await user.type(inputs[2]!, "short")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("新密码长度不得少于 8 位")
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/auth/change_password"))).toBe(false)
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(window.location.pathname).toBe(`/projects/${PID}/home`)
  })

  it("反向：改密失败不调用登出接口", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(companyAdminMe))
      if (url.includes("/auth/change_password")) {
        return Promise.resolve(
          jsonResponse({ code: "PASSWORD_POLICY", message: "密码不符合策略（演示）", requestId: "req-cp-pol" }, 400),
        )
      }
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse(projectAccess))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await mountProjectHome(fetchMock)

    await submitChangePasswordForm(user)
    expect(await screen.findByRole("alert")).toHaveTextContent("密码不符合策略（演示）")
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/auth/logout"))).toHaveLength(0)
  })
})

describe("/auth/me 字段 null 容错", () => {
  it("正向：role/position 为 null 时渲染不崩溃并进入落点", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(externalMeNullRoles))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(
          jsonResponse({
            ...projectAccess,
            role: "ext_owner",
            position: null,
          }),
        )
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    setToken(DEMO_TOKEN, false)
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/home`)
    })
    expect(externalMeNullRoles.projects[0]?.role).toBeNull()
    expect(externalMeNullRoles.projects[0]?.position).toBeNull()
  })

  it("反向：同响应下 tenants 为空且项目 role 为 null 时不抛未处理异常", async () => {
    const rejection = vi.fn()
    window.addEventListener("unhandledrejection", rejection)
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) return Promise.resolve(jsonResponse(externalMeNullRoles))
      if (url.includes("/projects/") && url.includes("/access")) {
        return Promise.resolve(jsonResponse({ ...projectAccess, role: null, position: null }))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    setToken(DEMO_TOKEN, false)
    window.history.pushState({}, "", "/")
    render(<App />)
    act(() => intersection.intersectAll())

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/home`)
    })
    expect(rejection).not.toHaveBeenCalled()
    window.removeEventListener("unhandledrejection", rejection)
  })
})