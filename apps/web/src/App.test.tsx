import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "./App"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "./test/motion-env"

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  window.localStorage.clear()
  stubMatchMedia(false)
  intersection = stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe("生产入口（匿名访问来源）", () => {
  it("默认路径重定向到登录并显示登录标题", async () => {
    window.history.pushState({}, "", "/")
    render(<App />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(screen.getByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
  })

  it("受保护深链落到登录", async () => {
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<App />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(screen.getByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
  })

  it("页面文案不含真实手机号", () => {
    window.history.pushState({}, "", "/login")
    render(<App />)
    const text = document.body.textContent ?? ""
    expect(text).not.toMatch(/1[3-9]\d{9}/u)
  })
})