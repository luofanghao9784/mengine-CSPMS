import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { ListGallerySection } from "./list-gallery-section"

describe("ListGallerySection 示例区块", () => {
  it("正向：标题为「列表页模板（F-11）」且含分页", () => {
    render(<ListGallerySection />)

    expect(screen.getByRole("heading", { name: "列表页模板（F-11）" })).toBeInTheDocument()
    expect(screen.getByRole("navigation", { name: "分页" })).toBeInTheDocument()
  })

  it("正向：区块文案含（演示）标记", () => {
    render(<ListGallerySection />)
    const text = document.getElementById("list-templates")?.textContent ?? ""
    expect(text).toContain("（演示）")
    expect(text).toContain("F-11")
  })
})