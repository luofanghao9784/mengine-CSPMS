import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import App from "./App"

describe("占位首页", () => {
  it("正向：渲染出唯一的 h1，内容为系统名「梦擎监理管理系统」", () => {
    const { container } = render(<App />)

    const headings = container.querySelectorAll("h1")

    expect(headings).toHaveLength(1)
    expect(headings[0]).toHaveTextContent("梦擎监理管理系统")
  })

  it("反向：页面文案只有系统名，没有其他文案，也没有错误提示区域", () => {
    const { container } = render(<App />)

    expect(container.textContent).toBe("梦擎监理管理系统")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })
})
