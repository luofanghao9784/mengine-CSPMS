import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ComponentProps } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/api/errors"
import { clearToken, getToken, hasLocalStoredToken, setToken } from "@/lib/api/token-store"
import type { MeSuccessBody } from "@/lib/api/types"
import { SessionProvider } from "@/lib/session/session-provider"

import { ForcedPasswordChangePage } from "./forced-password-change-page"

const OLD = "测试-临时口令-旧"
const NEW = "测试-新口令-甲乙"
const OLD_TOKEN = "test-forced-old-jwt-0123456789abcdefghijklmnopqrstuvwxyz"
const NEW_TOKEN = "test-forced-new-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

const INITIAL_ME: MeSuccessBody = {
  user: {
    id: "测试-用户-01",
    displayName: "演示用户（演示）",
    phoneMasked: "000****0001",
    isPlatformAdmin: false,
    mustChangePassword: true,
  },
  tenants: [],
  projects: [],
  landing: { path: "/projects" },
}

const CHANGED_ME: MeSuccessBody = {
  ...INITIAL_ME,
  user: { ...INITIAL_ME.user, mustChangePassword: false },
}

function fill(oldPassword: string, newPassword: string, confirmPassword: string) {
  return {
    oldPassword,
    newPassword,
    confirmPassword,
  }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function renderPage(props: ComponentProps<typeof ForcedPasswordChangePage>) {
  return render(
    <SessionProvider>
      <ForcedPasswordChangePage {...props} />
    </SessionProvider>,
  )
}

describe("ForcedPasswordChangePage 强制改密", () => {
  beforeEach(() => {
    clearToken()
    window.localStorage.clear()
    window.sessionStorage.clear()
    vi.unstubAllGlobals()
  })

  afterEach(() => {
    clearToken()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("反向：三个必填项为空时依次提示对应文案，不调用提交", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit, onChanged: () => {} })

    const submit = () => user.click(screen.getByRole("button", { name: "修改密码" }))

    await submit()
    expect(screen.getByRole("alert")).toHaveTextContent("请输入原密码")

    await user.type(screen.getByLabelText("原密码"), OLD)
    await submit()
    expect(screen.getByRole("alert")).toHaveTextContent("请输入新密码")

    await user.type(screen.getByLabelText("新密码"), NEW)
    await submit()
    expect(screen.getByRole("alert")).toHaveTextContent("请再次输入新密码")

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("反向：新密码少于 8 位与两次不一致都在前端拦截，不调用提交", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit, onChanged: () => {} })

    await user.type(screen.getByLabelText("原密码"), OLD)
    await user.type(screen.getByLabelText("新密码"), "测试-短")
    await user.type(screen.getByLabelText("确认新密码"), "测试-短")
    await user.click(screen.getByRole("button", { name: "修改密码" }))
    expect(screen.getByRole("alert")).toHaveTextContent("新密码长度不得少于 8 位")
    expect(onSubmit).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText("新密码"))
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.clear(screen.getByLabelText("确认新密码"))
    await user.type(screen.getByLabelText("确认新密码"), "测试-不一致")
    await user.click(screen.getByRole("button", { name: "修改密码" }))
    expect(screen.getByRole("alert")).toHaveTextContent("两次输入的密码不一致")
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("正向：校验通过后提交并回调 onChanged；页面上不展示任何口令", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn().mockResolvedValue(null)
    const onChanged = vi.fn()
    renderPage({ onSubmit, onChanged })

    await user.type(screen.getByLabelText("原密码"), OLD)
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.type(screen.getByLabelText("确认新密码"), NEW)
    await user.click(screen.getByRole("button", { name: "修改密码" }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(fill(OLD, NEW, NEW))
    })
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain(OLD)
    expect(document.body.textContent).not.toContain(NEW)
  })

  it("正向：返回新令牌时替换原令牌并重新取 /auth/me，不跳回登录页", async () => {
    const user = userEvent.setup()
    window.history.pushState({}, "", "/company/overview")
    setToken(OLD_TOKEN, true)
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.includes("/auth/me")) {
        const authorization = new Headers(init?.headers).get("Authorization")
        return Promise.resolve(
          jsonResponse(authorization === `Bearer ${NEW_TOKEN}` ? CHANGED_ME : INITIAL_ME),
        )
      }
      return Promise.resolve(jsonResponse({ code: "NOT_FOUND", message: "测试-未知请求", requestId: "测试-请求" }, 404))
    })
    vi.stubGlobal("fetch", fetchMock)

    const onChanged = vi.fn()
    const onSubmit = vi.fn().mockResolvedValue({ token: NEW_TOKEN })
    renderPage({ onSubmit, onChanged })

    await user.type(screen.getByLabelText("原密码"), OLD)
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.type(screen.getByLabelText("确认新密码"), NEW)
    await user.click(screen.getByRole("button", { name: "修改密码" }))

    await waitFor(() => {
      expect(getToken()).toBe(NEW_TOKEN)
    })
    expect(hasLocalStoredToken()).toBe(true)
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe("/company/overview")

    const meAuthorizations = fetchMock.mock.calls
      .filter(([input]) => String(input).includes("/auth/me"))
      .map(([, init]) => new Headers(init?.headers).get("Authorization"))
    expect(meAuthorizations).toContain(`Bearer ${OLD_TOKEN}`)
    expect(meAuthorizations).toContain(`Bearer ${NEW_TOKEN}`)
    expect(document.body.textContent).not.toContain(OLD_TOKEN)
    expect(document.body.textContent).not.toContain(NEW_TOKEN)
  })

  it("兜底：响应没有新令牌时清空令牌并回登录页", async () => {
    const user = userEvent.setup()
    window.history.pushState({}, "", "/company/overview")
    setToken(OLD_TOKEN, true)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(INITIAL_ME)))

    const onChanged = vi.fn()
    const onSubmit = vi.fn().mockResolvedValue(null)
    renderPage({ onSubmit, onChanged })

    await user.type(screen.getByLabelText("原密码"), OLD)
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.type(screen.getByLabelText("确认新密码"), NEW)
    await user.click(screen.getByRole("button", { name: "修改密码" }))

    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1)
    })
    expect(getToken()).toBeNull()
    expect(hasLocalStoredToken()).toBe(false)
  })

  it("反向：服务端返回旧密码错误时显示提示，不回调成功", async () => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    const onSubmit = vi.fn().mockResolvedValue(
      new ApiError("原密码不正确", {
        code: "OLD_PASSWORD_INCORRECT",
        status: 400,
        requestId: "测试-请求",
      }),
    )
    renderPage({ onSubmit, onChanged })

    await user.type(screen.getByLabelText("原密码"), "测试-错误旧口令")
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.type(screen.getByLabelText("确认新密码"), NEW)
    await user.click(screen.getByRole("button", { name: "修改密码" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("原密码不正确")
    expect(onChanged).not.toHaveBeenCalled()
  })
})