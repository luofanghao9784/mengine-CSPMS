import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { Button } from "./button"

describe("Button 键盘与禁用态", () => {
  it("正向：默认渲染为 button 元素，点击触发 onClick", async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<Button onClick={onClick}>保存</Button>)

    const button = screen.getByRole("button", { name: "保存" })
    expect(button).toHaveAttribute("data-slot", "button")

    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it("键盘：可用 Tab 聚焦，Enter 与空格都能触发", async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<Button onClick={onClick}>提交</Button>)

    await user.tab()
    expect(screen.getByRole("button", { name: "提交" })).toHaveFocus()

    await user.keyboard("{Enter}")
    await user.keyboard(" ")
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it("反向：禁用态无法 Tab 聚焦，点击与键盘都不触发回调", async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <>
        <Button disabled onClick={onClick}>
          禁用
        </Button>
        <Button>可用</Button>
      </>
    )

    await user.tab()
    // 焦点直接跳过禁用按钮
    expect(screen.getByRole("button", { name: "可用" })).toHaveFocus()
    await user.click(screen.getByRole("button", { name: "禁用" }))

    expect(onClick).not.toHaveBeenCalled()
  })

  it("主色按钮用 bg-primary + text-primary-foreground，悬停色走 primary-hover（700 档，仍达标）", () => {
    render(<Button>保存</Button>)

    const className = screen.getByRole("button", { name: "保存" }).className
    expect(className).toContain("bg-primary")
    expect(className).toContain("text-primary-foreground")
    expect(className).toContain("hover:bg-primary-hover")
    // 不透明的 80% 混合色只有 3.39:1，不能用于主按钮悬停。
    expect(className).not.toContain("hover:bg-primary/80")
  })
})
