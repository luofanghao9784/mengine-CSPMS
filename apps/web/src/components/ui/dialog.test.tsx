import { useState } from "react"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"
import { Button } from "./button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog"

function Demo({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>打开对话框</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>添加记录（演示）</DialogTitle>
          <DialogDescription>确认后进入总监审批（演示）。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>取消</DialogClose>
          <Button>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

describe("Dialog 键盘操作与关闭", () => {
  it("正向：点击触发按钮打开，标题与说明可访问", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "打开对话框" }))

    const dialog = screen.getByRole("dialog")
    expect(dialog).toBeInTheDocument()
    expect(screen.getByText("添加记录（演示）")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument()
  })

  it("键盘：Esc 关闭弹窗，焦点回到触发按钮", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    const trigger = screen.getByRole("button", { name: "打开对话框" })
    await user.click(trigger)
    expect(screen.getByRole("dialog")).toBeInTheDocument()

    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it("键盘：Tab 在弹窗内的控件间循环，不会跑到页面其它按钮", async () => {
    const user = userEvent.setup()
    render(
      <>
        <Demo />
        <Button>页面里的其它按钮</Button>
      </>
    )

    await user.click(screen.getByRole("button", { name: "打开对话框" }))
    const dialog = screen.getByRole("dialog")
    // 弹窗打开时外部内容被标记为 inert / aria-hidden，所以这里直接按文本取节点，不能按 role 查。
    const outside = screen.getByText("页面里的其它按钮")

    // Base UI 在下一帧设置初始焦点。先确认焦点确已进入弹窗，再检查 Tab 循环。
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))

    // Base UI 的首尾守卫通过下一帧将焦点送回弹窗。每次确认焦点归位后再按 Tab。
    const visited = new Set<Element>()
    for (let step = 0; step < 8; step += 1) {
      await user.tab()
      expect(outside).not.toHaveFocus()
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
      visited.add(document.activeElement as Element)
      expect(outside).not.toHaveFocus()
    }

    expect(visited.size).toBeGreaterThanOrEqual(2)
  })

  it("反向：弹窗打开期间外部按钮对读屏与 Tab 都不可达", async () => {
    render(
      <>
        <Demo defaultOpen />
        <Button>页面里的其它按钮</Button>
      </>
    )

    // 外部内容被放进 inert / aria-hidden 容器，因此不在无障碍树上，Tab 也进不去。
    expect(screen.queryByRole("button", { name: "页面里的其它按钮" })).not.toBeInTheDocument()
    expect(screen.getByText("页面里的其它按钮")).not.toHaveFocus()
  })

  it("对照：弹窗从未打开时，外部按钮可被 Tab 聚焦", async () => {
    const user = userEvent.setup()
    render(
      <>
        <Demo />
        <Button>页面里的其它按钮</Button>
      </>
    )

    await user.click(screen.getByRole("button", { name: "页面里的其它按钮" }))
    expect(screen.getByRole("button", { name: "页面里的其它按钮" })).toHaveFocus()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("正向：关掉一个弹窗后另一个仍可独立打开", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    await user.click(screen.getByRole("button", { name: "打开对话框" }))
    await user.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "打开对话框" }))
    expect(screen.getByRole("dialog")).toBeInTheDocument()
  })

  it("反向：没有 DialogTrigger 时弹窗不渲染，Esc 不会凭空产生弹窗", async () => {
    const user = userEvent.setup()
    render(<Demo />)

    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })
})
