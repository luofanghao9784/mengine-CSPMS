import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "./App"
import { stubMatchMedia } from "./test/motion-env"

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })

beforeEach(() => {
  window.localStorage.clear()
  window.history.pushState({}, "", "/")
  stubMatchMedia(false)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe("应用入口", () => {
  it("正向：入口挂上外壳，侧栏里是唯一假配置的两个占位项", () => {
    render(<App />)

    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(2)
    expect(within(rail()).getByRole("link", { name: "测试-总览（演示）" })).toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "测试-记录（演示）" })).toBeInTheDocument()
  })

  it("正向：顶栏标题是系统名", () => {
    render(<App />)

    expect(screen.getByRole("heading", { level: 1, name: "梦擎监理管理系统" })).toBeInTheDocument()
  })

  it("正向：点击导航项后内容区路径随之更新，选中项切到该项", async () => {
    const user = userEvent.setup()
    render(<App />)

    await user.click(within(rail()).getByRole("link", { name: "测试-记录（演示）" }))

    expect(window.location.pathname).toBe("/test-records")
    expect(screen.getByText("/test-records")).toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "测试-记录（演示）" })).toHaveAttribute(
      "aria-current",
      "page",
    )
  })

  it("反向：页面文案全部带演示标记，没有真实人名与手机号", () => {
    const { container } = render(<App />)

    const text = container.textContent ?? ""
    expect(text).toContain("（演示）")
    expect(text).not.toMatch(/1[3-9]\d{9}/u)
    expect(text).not.toMatch(/\d{17}[\dXx]/u)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })
})
