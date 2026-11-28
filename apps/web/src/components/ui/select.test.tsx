import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"
import { Label } from "./label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select"

function Demo() {
  return (
    <div>
      <Label id="sort-label" htmlFor="sort">
        排序方式
      </Label>
      <Select defaultValue="按开始时间">
        <SelectTrigger id="sort" aria-labelledby="sort-label">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="按开始时间">按开始时间</SelectItem>
          <SelectItem value="按项目编号">按项目编号</SelectItem>
          <SelectItem value="按状态">按状态</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

describe("Select 键盘操作", () => {
  it("正向：触发器用 label 命名，初始值展示在触发器里", () => {
    render(<Demo />)

    const trigger = screen.getByRole("combobox", { name: "排序方式" })
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(trigger).toHaveTextContent("按开始时间")
  })

  it("键盘：Tab 聚焦后用 Enter 展开选项列表", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    await user.tab()
    expect(screen.getByRole("combobox", { name: "排序方式" })).toHaveFocus()

    await user.keyboard("{Enter}")
    expect(screen.getByRole("listbox")).toBeInTheDocument()
    expect(screen.getAllByRole("option")).toHaveLength(3)
  })

  it("键盘：方向键移动高亮，Enter 选中并把值写回触发器", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    const trigger = screen.getByRole("combobox", { name: "排序方式" })
    trigger.focus()
    await user.keyboard("{Enter}")
    await user.keyboard("{ArrowDown}")
    await user.keyboard("{Enter}")

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
    expect(trigger).toHaveTextContent("按项目编号")
  })

  it("键盘：Esc 关闭下拉，不改变已选值", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    const trigger = screen.getByRole("combobox", { name: "排序方式" })
    trigger.focus()
    await user.keyboard("{Enter}")
    await user.keyboard("{ArrowDown}")
    await user.keyboard("{Escape}")

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
    expect(trigger).toHaveTextContent("按开始时间")
  })

  it("反向：禁用态无法展开选项列表", async () => {
    const user = userEvent.setup()
    render(
      <Select defaultValue="按开始时间" disabled>
        <SelectTrigger aria-label="排序方式">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="按开始时间">按开始时间</SelectItem>
        </SelectContent>
      </Select>
    )

    await user.click(screen.getByRole("combobox", { name: "排序方式" }))
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
  })
})
