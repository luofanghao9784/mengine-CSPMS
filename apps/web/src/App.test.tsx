import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "./App"
import { clearToken } from "./lib/api/token-store"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "./test/motion-env"

const FAKE_PHONE = "00000000001"
const FAKE_PASSWORD = "test-1234"

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  window.localStorage.clear()
  clearToken()
  stubMatchMedia(false)
  intersection = stubIntersectionObserver()
  stubCanvas2d()
  vi.stubGlobal("fetch", vi.fn())
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  clearToken()
})

describe("生产入口（会话接入）", () => {
  it("默认路径重定向到登录并显示登录标题", async () => {
    window.history.pushState({}, "", "/")
    render(<App />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(screen.getByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
    expect(screen.getByLabelText("电话号")).toBeInTheDocument()
    expect(screen.queryByRole("complementary", { name: "侧边导航" })).not.toBeInTheDocument()
  })

  it("受保护深链落到登录并带 returnTo", async () => {
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<App />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(window.location.search).toContain("returnTo=")
    expect(screen.getByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
  })

  it("公司深链同样落到登录", async () => {
    window.history.pushState({}, "", "/company/overview")
    render(<App />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(window.location.search).toContain("returnTo=")
    expect(screen.getByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
  })

  it("短 pid 项目深链落到登录而非 404", async () => {
    window.history.pushState({}, "", "/projects/x/home")
    render(<App />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(screen.queryByRole("heading", { level: 2, name: "页面不存在" })).not.toBeInTheDocument()
  })

  it("提交登录失败时展示服务端映射文案", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ code: "INVALID_CREDENTIALS", message: "x", requestId: "req-demo" }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      ),
    )
    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<App />)
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), FAKE_PHONE)
    await user.type(screen.getByLabelText("密码"), FAKE_PASSWORD)
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    expect(await screen.findByRole("alert")).toHaveTextContent("未能获取您的权限信息，请确认用户名或密码是否正确")
  })

  it("页面文案不含真实手机号与敏感格式", () => {
    window.history.pushState({}, "", "/login")
    const { container } = render(<App />)
    act(() => intersection.intersectAll())

    const text = container.textContent ?? ""
    expect(text).not.toMatch(/1[3-9]\d{9}/u)
    expect(text).not.toMatch(/\d{17}[\dXx]/u)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })
})