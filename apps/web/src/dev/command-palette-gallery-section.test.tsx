import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import CommandPaletteGallerySection from "./command-palette-gallery-section"

describe("命令面板示例区块", () => {
  it("正向：标题与唤起按钮可见", () => {
    render(<CommandPaletteGallerySection />)
    expect(screen.getByRole("heading", { level: 2, name: "命令面板（F-09）" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /打开命令面板/ })).toBeInTheDocument()
  })
})