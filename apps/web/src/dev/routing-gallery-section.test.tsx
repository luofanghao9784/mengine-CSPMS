import { render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it } from "vitest"

import { RoutingGallerySection } from "./routing-gallery-section"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "../test/motion-env"

beforeEach(() => {
  window.history.pushState({}, "", "/components")
  stubMatchMedia(false)
  stubIntersectionObserver()
  stubCanvas2d()
})

describe("F-30a / F-30b 示例区块", () => {
  it("渲染标题与身份切换按钮", () => {
    render(<RoutingGallerySection />)
    expect(screen.getByRole("heading", { level: 2, name: "工作区与路由（F-30a / F-30b）" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "公司管理员（演示）" })).toBeInTheDocument()
  })
})