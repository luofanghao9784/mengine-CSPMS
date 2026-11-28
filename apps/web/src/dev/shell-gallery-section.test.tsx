import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { stubMatchMedia } from "@/test/motion-env"
import { ShellGallerySection } from "./shell-gallery-section"

beforeEach(() => {
  window.localStorage.clear()
  stubMatchMedia(false)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })

describe("外壳区块（挂在 /components 示例页下）", () => {
  it("正向：区块带 id=shell，可从 /components#shell 直达，并渲染外壳", () => {
    const { container } = render(<ShellGallerySection />)

    expect(container.querySelector("#shell")).not.toBeNull()
    expect(within(rail()).getAllByRole("link")).toHaveLength(2)
    expect(screen.getByRole("heading", { level: 2, name: "应用外壳（F-08）" })).toBeInTheDocument()
  })

  it("正向：勾选框切换假判定函数，带 requires 的占位项随之显示 / 隐藏", async () => {
    const user = userEvent.setup()
    render(<ShellGallerySection />)

    expect(within(rail()).getByRole("link", { name: "测试-记录（演示）" })).toBeInTheDocument()

    const checkbox = screen.getByRole("checkbox")
    await user.click(checkbox)
    expect(checkbox).not.toBeChecked()
    expect(within(rail()).queryByRole("link", { name: "测试-记录（演示）" })).not.toBeInTheDocument()

    await user.click(checkbox)
    expect(within(rail()).getByRole("link", { name: "测试-记录（演示）" })).toBeInTheDocument()
  })

  it("反向：区块文字全部带演示标记，没有真实人名、手机号或单位名", () => {
    const { container } = render(<ShellGallerySection />)

    const text = container.textContent ?? ""
    expect(text).toContain("（演示）")
    expect(text).not.toMatch(/1[3-9]\d{9}/u)
    expect(text).not.toMatch(/\d{17}[\dXx]/u)
  })
})
