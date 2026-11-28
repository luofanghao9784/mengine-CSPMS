import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs"

function Demo() {
  return (
    <Tabs defaultValue="质量">
      <TabsList>
        <TabsTrigger value="质量">质量</TabsTrigger>
        <TabsTrigger value="安全">安全</TabsTrigger>
        <TabsTrigger value="危大">危大</TabsTrigger>
      </TabsList>
      <TabsContent value="质量">质量面板</TabsContent>
      <TabsContent value="安全">安全面板</TabsContent>
      <TabsContent value="危大">危大面板</TabsContent>
    </Tabs>
  )
}

describe("Tabs 键盘操作", () => {
  it("正向：默认选中第一页，对应面板可见，其余面板不渲染", () => {
    render(<Demo />)

    expect(screen.getByRole("tab", { name: "质量" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("tabpanel")).toHaveTextContent("质量面板")
    expect(screen.queryByText("安全面板")).not.toBeInTheDocument()
  })

  it("键盘：Tab 进入标签栏，方向键移动焦点，Enter 切换选中", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    await user.tab()
    expect(screen.getByRole("tab", { name: "质量" })).toHaveFocus()

    await user.keyboard("{ArrowRight}")
    expect(screen.getByRole("tab", { name: "安全" })).toHaveFocus()
    // 移动焦点时选中态不变，避免误切换
    expect(screen.getByRole("tab", { name: "质量" })).toHaveAttribute("aria-selected", "true")

    await user.keyboard("{Enter}")
    expect(screen.getByRole("tab", { name: "安全" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("tabpanel")).toHaveTextContent("安全面板")
  })

  it("键盘：空格同样可以确认切换，焦点停在标签上", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    screen.getByRole("tab", { name: "质量" }).focus()
    await user.keyboard("{ArrowRight}")
    await user.keyboard(" ")

    expect(screen.getByRole("tab", { name: "安全" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("tab", { name: "安全" })).toHaveFocus()
  })

  it("反向：禁用标签不能通过方向键选中", async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    render(
      <Tabs defaultValue="质量" onValueChange={onValueChange}>
        <TabsList>
          <TabsTrigger value="质量">质量</TabsTrigger>
          <TabsTrigger value="安全" disabled>
            安全
          </TabsTrigger>
        </TabsList>
        <TabsContent value="质量">质量面板</TabsContent>
        <TabsContent value="安全">安全面板</TabsContent>
      </Tabs>
    )

    screen.getByRole("tab", { name: "质量" }).focus()
    await user.keyboard("{ArrowRight}")
    await user.keyboard("{Enter}")

    expect(screen.getByRole("tab", { name: "质量" })).toHaveAttribute("aria-selected", "true")
    expect(onValueChange).not.toHaveBeenCalled()
  })
})
