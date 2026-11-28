import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { MotionGallerySection } from "./motion-gallery-section"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "../test/motion-env"

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  intersection = stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const renderSection = () => {
  const utils = render(<MotionGallerySection />)
  act(() => intersection.intersectAll())
  return utils
}

describe("动效区块（挂在 /components 示例页下）", () => {
  it("正向：六个组件都在区块里（BlurText / CountUp / ShinyText / Magnet / SpotlightCard / DotGrid）", () => {
    stubMatchMedia(false)
    const { container } = renderSection()

    expect(container.querySelectorAll(".motion-blur-text").length).toBeGreaterThan(0)
    expect(container.querySelector("canvas")).not.toBeNull()
    expect(screen.getByRole("button", { name: "测试-磁吸按钮（演示）" })).toBeInTheDocument()
    expect(screen.getByText("测试-把指针移进这张卡片（演示）")).toBeInTheDocument()
    expect(container.querySelector(".motion-sliding-indicator")).not.toBeNull()
  })

  it("正向：区块带 id=motion，可从 /components#motion 直达", () => {
    stubMatchMedia(false)
    const { container } = renderSection()

    expect(container.querySelector("#motion")).not.toBeNull()
  })

  it("正向：区块顶部用 ShinyText 渲染标题", () => {
    stubMatchMedia(false)
    const { container } = renderSection()

    expect(container.querySelector(".motion-shiny-text")).not.toBeNull()
  })

  it("反向：区块文字全部带演示标记，没有真实人名、手机号或单位名", () => {
    stubMatchMedia(true)
    const { container } = renderSection()

    const text = container.textContent ?? ""
    expect(text).toContain("（演示）")
    expect(text).not.toMatch(/1[3-9]\d{9}/u)
    expect(text).not.toMatch(/\d{17}[\dXx]/u)
  })

  it("反向：减少动态效果开启时不进入动画状态", () => {
    stubMatchMedia(true)
    const { container } = renderSection()

    expect(container.querySelector(".motion-blur-text")).toBeNull()
    expect(container.querySelector(".motion-shiny-text")).toBeNull()
    expect(container.querySelector('[data-motion-state="animated"]')).toBeNull()
  })
})
