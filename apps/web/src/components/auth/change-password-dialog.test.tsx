import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { getToken, TOKEN_STORAGE_KEY } from "@/lib/api/token-store"

import { ChangePasswordDialog } from "./change-password-dialog"

const FAKE_PHONE = "00000000001"
const OLD_PASSWORD = "test-old-1234"
const NEW_PASSWORD = "test-new-5678"
const TEMP_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function authorizationFromCall(call: unknown[]): string | null {
  const init = call[1] as RequestInit | undefined
  const raw = init?.headers
  if (raw === undefined) return null
  const headers = raw instanceof Headers ? raw : new Headers(raw as HeadersInit)
  return headers.get("Authorization")
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

async function fillForm(
  user: ReturnType<typeof userEvent.setup>,
  overrides: Partial<Record<"phone" | "oldPassword" | "newPassword" | "confirmPassword", string>> = {},
) {
  const dialog = await screen.findByRole("dialog", { name: "修改密码" })
  await user.type(within(dialog).getByLabelText(/电话号/u), overrides.phone ?? FAKE_PHONE)
  await user.type(within(dialog).getByLabelText(/原密码/u), overrides.oldPassword ?? OLD_PASSWORD)
  await user.type(within(dialog).getByLabelText(/^新密码/u), overrides.newPassword ?? NEW_PASSWORD)
  await user.type(
    within(dialog).getByLabelText(/确认新密码/u),
    overrides.confirmPassword ?? NEW_PASSWORD,
  )
  return dialog
}

describe("登录页修改密码弹窗", () => {
  it("反向：三个密码必填项为空时分别提示对应文案，不发请求", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()
    render(<ChangePasswordDialog open onOpenChange={() => {}} onSuccess={() => {}} />)

    const dialog = await screen.findByRole("dialog", { name: "修改密码" })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(within(dialog).getByText("请输入原密码")).toBeInTheDocument()
    expect(within(dialog).getByText("请输入新密码")).toBeInTheDocument()
    expect(within(dialog).getByText("请再次输入新密码")).toBeInTheDocument()
    // 电话号不在 A12–A14 范围，仍用通用必填提示。
    expect(within(dialog).getByText("请填写此项")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("反向：新密码不满足策略时只提示，不发任何请求", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()
    render(<ChangePasswordDialog open onOpenChange={() => {}} onSuccess={() => {}} />)

    const dialog = await fillForm(user, { newPassword: "短", confirmPassword: "短" })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("新密码长度不得少于 8 位")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("反向：两次输入不一致时不发请求", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()
    render(<ChangePasswordDialog open onOpenChange={() => {}} onSuccess={() => {}} />)

    const dialog = await fillForm(user, { confirmPassword: "test-other-1234" })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("两次输入的密码不一致")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("正向：先用电话号与原密码登录，再带临时令牌改密；令牌与密码都不落存储", async () => {
    const STALE_TOKEN = "test-stale-jwt-abcdef0123456789"
    localStorage.setItem(TOKEN_STORAGE_KEY, STALE_TOKEN)
    sessionStorage.setItem(TOKEN_STORAGE_KEY, STALE_TOKEN)
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/login")) {
        return Promise.resolve(
          jsonResponse({
            token: TEMP_TOKEN,
            expiresAt: "2099-01-01T00:00:00.000Z",
            user: { id: "测试-用户-01", displayName: "演示用户（演示）" },
          }),
        )
      }
      if (url.includes("/auth/change_password")) {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)
    const onSuccess = vi.fn()
    const user = userEvent.setup()
    render(<ChangePasswordDialog open onOpenChange={() => {}} onSuccess={onSuccess} />)

    const dialog = await fillForm(user)
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("密码修改成功"))

    const calls = fetchMock.mock.calls
    const loginCall = calls.find((call) => String(call[0]).includes("/auth/login"))
    const changeCall = calls.find((call) => String(call[0]).includes("/auth/change_password"))
    expect(loginCall).toBeDefined()
    expect(changeCall).toBeDefined()
    expect(authorizationFromCall(loginCall!)).toBeNull()
    expect(authorizationFromCall(changeCall!)).toBe(`Bearer ${TEMP_TOKEN}`)

    // 改密成功后两种存储里的旧令牌都被清掉，且任何键值都不含口令或令牌。
    expect(getToken()).toBeNull()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    for (const storage of [localStorage, sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key === null) continue
        expect(storage.getItem(key)).not.toContain(OLD_PASSWORD)
        expect(storage.getItem(key)).not.toContain(NEW_PASSWORD)
        expect(storage.getItem(key)).not.toContain(TEMP_TOKEN)
      }
    }
  })

  it("反向：原密码错误时显示登录接口的统一文案，且不再调改密接口", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/login")) {
        return Promise.resolve(
          jsonResponse(
            { code: "INVALID_CREDENTIALS", message: "未能获取您的权限信息，请确认用户名或密码是否正确", requestId: "req-cp-401" },
            401,
          ),
        )
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)
    const onSuccess = vi.fn()
    const user = userEvent.setup()
    render(<ChangePasswordDialog open onOpenChange={() => {}} onSuccess={onSuccess} />)

    const dialog = await fillForm(user)
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "未能获取您的权限信息，请确认用户名或密码是否正确",
    )
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/auth/change_password"))).toHaveLength(0)
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it("反向：改密接口报错时展示服务端文案，弹窗不关闭", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/login")) {
        return Promise.resolve(
          jsonResponse({
            token: TEMP_TOKEN,
            expiresAt: "2099-01-01T00:00:00.000Z",
            user: { id: "测试-用户-01", displayName: "演示用户（演示）" },
          }),
        )
      }
      if (url.includes("/auth/change_password")) {
        return Promise.resolve(
          jsonResponse(
            { code: "OLD_PASSWORD_INCORRECT", message: "原密码不正确", requestId: "req-cp-400" },
            400,
          ),
        )
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal("fetch", fetchMock)
    const onOpenChange = vi.fn()
    const onSuccess = vi.fn()
    const user = userEvent.setup()
    render(<ChangePasswordDialog open onOpenChange={onOpenChange} onSuccess={onSuccess} />)

    const dialog = await fillForm(user)
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("原密码不正确")
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})