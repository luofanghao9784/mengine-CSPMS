import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "./App"
import { clearToken } from "./lib/api/token-store"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "./test/motion-env"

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