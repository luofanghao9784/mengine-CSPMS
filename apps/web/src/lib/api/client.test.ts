import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  apiRequest,
  createApiClient,
  resetUnauthorizedNotificationForTests,
  setUnauthorizedHandler,
} from "./client"
import { ApiError, NetworkError } from "./errors"
import { clearToken, getToken, setToken } from "./token-store"
import { REQUEST_ID_HEADER } from "./types"

const DEMO_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"
const DEMO_TOKEN_NEW = "test-demo-jwt-new-0123456789abcdefghijklmnop"
const DEMO_PHONE = "00000000001"

function response401() {
  return new Response(
    JSON.stringify({ code: "UNAUTHENTICATED", message: "未授权（演示）", requestId: "req-401" }),
    { status: 401, headers: { "content-type": "application/json" } },
  )
}

describe("apiRequest：请求头与认证", () => {
  beforeEach(() => {
    clearToken()
    resetUnauthorizedNotificationForTests()
    setUnauthorizedHandler(null)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("正向：有令牌时带 Authorization 与请求 ID", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await apiRequest<{ ok: boolean }>("/auth/me")
    expect(result.ok).toBe(true)

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const headers = new Headers(init.headers)
    expect(headers.get("Authorization")).toBe(`Bearer ${DEMO_TOKEN}`)
    expect(headers.get(REQUEST_ID_HEADER)).toMatch(/[0-9a-f-]{8,}/i)
    expect(headers.get("X-Tenant-Id")).toBeNull()
  })

  it("正向：公司级请求自动附带 session 当前公司的 X-Tenant-Id", async () => {
    const { resetApiActiveTenantForTests, setApiActiveTenantId } = await import("./session-tenant")
    resetApiActiveTenantForTests()
    setApiActiveTenantId("test-session-tenant-01")
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } }),
    )
    vi.stubGlobal("fetch", fetchMock)

    await apiRequest("/company/overview")

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(new Headers(init.headers).get("X-Tenant-Id")).toBe("test-session-tenant-01")
    resetApiActiveTenantForTests()
  })

  it("显式 tenantId 优先于内存租户；后端 403 原样呈现为 ApiError", async () => {
    const { resetApiActiveTenantForTests, setApiActiveTenantId } = await import("./session-tenant")
    resetApiActiveTenantForTests()
    setApiActiveTenantId("test-session-tenant-01")
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "FORBIDDEN", message: "无权访问该公司（演示）", requestId: "req-other-tenant" }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    try {
      const result = await apiRequest("/company/overview", { tenantId: "test-tenant-other" })

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(new Headers(init.headers).get("X-Tenant-Id")).toBe("test-tenant-other")
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toBeInstanceOf(ApiError)
      if (!(result.error instanceof ApiError)) return
      expect(result.error.status).toBe(403)
      expect(result.error.code).toBe("FORBIDDEN")
      expect(result.error.message).toBe("无权访问该公司（演示）")
      expect(onLogin).not.toHaveBeenCalled()
    } finally {
      setUnauthorizedHandler(null)
      resetApiActiveTenantForTests()
    }
  })

  it("正向：传 tenantId 时带 X-Tenant-Id", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } }),
    )
    vi.stubGlobal("fetch", fetchMock)

    await apiRequest("/company/overview", { tenantId: "test-tenant-01" })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(new Headers(init.headers).get("X-Tenant-Id")).toBe("test-tenant-01")
  })

  it("反向：无令牌受保护请求不发 fetch", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const result = await apiRequest("/auth/me")
    expect(result.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onLogin).toHaveBeenCalledTimes(1)
  })

  it("未登录连发 3 个受保护请求回调只触发 1 次", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)
    vi.stubGlobal("fetch", vi.fn())

    await Promise.all([
      apiRequest("/auth/me"),
      apiRequest("/company/overview"),
      apiRequest("/projects/test-project-01/access"),
    ])

    expect(onLogin).toHaveBeenCalledTimes(1)
  })
})

describe("apiRequest：错误类型区分", () => {
  beforeEach(() => {
    clearToken()
    resetUnauthorizedNotificationForTests()
    setUnauthorizedHandler(null)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("业务错误：403 FORBIDDEN 映射为 ApiError", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "FORBIDDEN", message: "无权限（演示）", requestId: "req-demo-403" }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await apiRequest("/projects/test-project-01/access")
    expect(result.ok).toBe(false)
    if (result.ok) return
    const error = result.error
    expect(error).toBeInstanceOf(ApiError)
    if (!(error instanceof ApiError)) return
    expect(error.code).toBe("FORBIDDEN")
    expect(error.status).toBe(403)
    expect(error.requestId).toBe("req-demo-403")
  })

  it("网络错误：fetch 抛错映射为 NetworkError offline", async () => {
    setToken(DEMO_TOKEN, false)
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")))

    const result = await apiRequest("/auth/me")
    expect(result.ok).toBe(false)
    if (result.ok) return
    const error = result.error
    expect(error).toBeInstanceOf(NetworkError)
    if (!(error instanceof NetworkError)) return
    expect(error.reason).toBe("offline")
  })

  it("超时映射为 NetworkError timeout", async () => {
    setToken(DEMO_TOKEN, false)
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"))
          })
        })
      }),
    )

    const client = createApiClient({ defaultTimeoutMs: 40 })
    const result = await client.request("/auth/me")

    expect(result.ok).toBe(false)
    if (result.ok) return
    const error = result.error
    expect(error).toBeInstanceOf(NetworkError)
    if (!(error instanceof NetworkError)) return
    expect(error.reason).toBe("timeout")
  })

  it("主动取消映射为 NetworkError aborted", async () => {
    setToken(DEMO_TOKEN, false)
    const controller = new AbortController()
    controller.abort()
    vi.stubGlobal("fetch", vi.fn())

    const result = await apiRequest("/auth/me", { signal: controller.signal })
    expect(result.ok).toBe(false)
    if (result.ok) return
    const error = result.error
    expect(error).toBeInstanceOf(NetworkError)
    if (!(error instanceof NetworkError)) return
    expect(error.reason).toBe("aborted")
  })

  it("登录 429 暴露 retryAfterSeconds", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "LOGIN_RATE_LIMITED", message: "限流（演示）", requestId: "req-429" }),
        { status: 429, headers: { "content-type": "application/json", "Retry-After": "12" } },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await apiRequest("/auth/login", {
      method: "POST",
      body: { phone: DEMO_PHONE, password: "test-1234" },
      skipAuth: true,
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    const error = result.error
    expect(error).toBeInstanceOf(ApiError)
    if (!(error instanceof ApiError)) return
    expect(error.code).toBe("LOGIN_RATE_LIMITED")
    expect(error.retryAfterSeconds).toBe(12)
  })

  it("禁止绝对地址请求", async () => {
    setToken(DEMO_TOKEN, false)
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const result = await apiRequest("https://test-evil.invalid/auth/me")
    expect(result.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    if (result.ok) return
    expect(result.error).toBeInstanceOf(ApiError)
    if (!(result.error instanceof ApiError)) return
    expect(result.error.code).toBe("INVALID_REQUEST_URL")
  })
})

describe("apiRequest：401 与令牌脱敏", () => {
  beforeEach(() => {
    setToken(DEMO_TOKEN, false)
    resetUnauthorizedNotificationForTests()
  })

  afterEach(() => {
    clearToken()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("正向：后端 401 UNAUTHENTICATED 保留业务码并触发全局回调", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              code: "UNAUTHENTICATED",
              message: "未登录（演示）",
              requestId: "req-unauth-backend",
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        ),
      ),
    )

    const result = await apiRequest("/auth/me")
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toBeInstanceOf(ApiError)
    if (!(result.error instanceof ApiError)) return
    expect(result.error.code).toBe("UNAUTHENTICATED")
    expect(result.error.status).toBe(401)
    expect(result.error.requestId).toBe("req-unauth-backend")
    expect(onLogin).toHaveBeenCalledTimes(1)
    expect(getToken()).toBeNull()
  })

  it("反向：登录接口 401 即使 code 为 UNAUTHENTICATED 也不触发全局回调", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              code: "UNAUTHENTICATED",
              message: "凭据错误（演示）",
              requestId: "req-login-unauth",
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        ),
      ),
    )

    await apiRequest("/auth/login", {
      method: "POST",
      body: { phone: DEMO_PHONE, password: "test-1234" },
      skipAuth: true,
    })

    expect(onLogin).not.toHaveBeenCalled()
  })

  it("旧令牌迟到的 401 不得清除新令牌", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)

    setToken(DEMO_TOKEN, false)
    let resolveSlow!: (value: Response) => void
    const slow = new Promise<Response>((resolve) => {
      resolveSlow = resolve
    })
    const fetchMock = vi.fn().mockReturnValueOnce(slow)
    vi.stubGlobal("fetch", fetchMock)

    const pending = apiRequest("/auth/me")
    setToken(DEMO_TOKEN_NEW, false)
    resolveSlow(response401())
    await pending

    expect(getToken()).toBe(DEMO_TOKEN_NEW)
    expect(onLogin).not.toHaveBeenCalled()
  })

  it("同一代令牌跨 tick 并发 401 只触发一次回到登录回调", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)

    let callIndex = 0
    const fetchMock = vi.fn(() => {
      const index = callIndex
      callIndex += 1
      return new Promise<Response>((resolve) => {
        setTimeout(() => resolve(response401()), index * 3)
      })
    })
    vi.stubGlobal("fetch", fetchMock)

    await Promise.all([
      apiRequest("/auth/me"),
      apiRequest("/auth/me"),
      apiRequest("/auth/me"),
      apiRequest("/auth/me"),
      apiRequest("/auth/me"),
    ])
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(onLogin).toHaveBeenCalledTimes(1)
    expect(getToken()).toBeNull()
  })

  it("removeItem 抛异常时 401 全局回调仍触发", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(response401())))

    await apiRequest("/auth/me")

    expect(onLogin).toHaveBeenCalledTimes(1)
    expect(getToken()).toBeNull()
  })

  it("登录 POST /auth/login 的 401 不触发全局回调", async () => {
    const onLogin = vi.fn()
    setUnauthorizedHandler(onLogin)
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ code: "INVALID_CREDENTIALS", message: "凭据错误（演示）", requestId: "req-login-401" }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        ),
      ),
    )

    await apiRequest("/auth/login", {
      method: "POST",
      body: { phone: DEMO_PHONE, password: "test-1234" },
      skipAuth: true,
    })

    expect(onLogin).not.toHaveBeenCalled()
  })

  it("令牌不出现在 URL、控制台与错误 message", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      expect(url).not.toContain(DEMO_TOKEN)
      return Promise.reject(new TypeError("Failed to fetch"))
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = await apiRequest("/auth/me")
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.message).not.toContain(DEMO_TOKEN)

    for (const call of consoleError.mock.calls) {
      const text = JSON.stringify(call)
      expect(text).not.toContain(DEMO_TOKEN)
    }
  })

  it("双向：有令牌受保护请求带头；无令牌不发请求", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } }),
    )
    vi.stubGlobal("fetch", fetchMock)

    setToken(DEMO_TOKEN, false)
    await apiRequest("/auth/me")
    let headers = new Headers((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers)
    expect(headers.get("Authorization")).toBe(`Bearer ${DEMO_TOKEN}`)

    fetchMock.mockClear()
    clearToken()
    resetUnauthorizedNotificationForTests()
    await apiRequest("/auth/me")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})