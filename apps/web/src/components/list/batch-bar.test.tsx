import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { BatchBar } from "./batch-bar"

const selected = new Set(["D-0001", "D-0002"])

describe("BatchBar 显隐与条数", () => {
  it("反向：未勾选时不渲染工具栏", () => {
    const { container } = render(<BatchBar selectedIds={new Set()} />)
    expect(container.querySelector('[data-slot="batch-bar"]')).toBeNull()
  })

  it("正向：勾选后展示已选条数", () => {
    render(<BatchBar selectedIds={selected} totalSelectable={10} />)
    expect(screen.getByRole("toolbar", { name: "批量操作" }).querySelector("b")?.textContent).toBe("已选 2 项")
    expect(screen.getByText(/共 10 条/)).toBeInTheDocument()
  })
})

describe("BatchBar 全选与批量删除", () => {
  it("正向：全选与取消全选回调", async () => {
    const user = userEvent.setup()
    const onSelectAll = vi.fn()
    const onDeselectAll = vi.fn()
    render(
      <BatchBar
        selectedIds={selected}
        onSelectAll={onSelectAll}
        onDeselectAll={onDeselectAll}
        actions={[]}
      />
    )

    await user.click(screen.getByRole("button", { name: "全选" }))
    await user.click(screen.getByRole("button", { name: "取消选择" }))
    expect(onSelectAll).toHaveBeenCalledTimes(1)
    expect(onDeselectAll).toHaveBeenCalledTimes(1)
  })

  it("正向：批量删除需二次确认后才触发 onAction", async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    render(
      <BatchBar
        selectedIds={selected}
        actions={[
          {
            id: "delete",
            label: "批量删除",
            visible: true,
            requireConfirm: true,
            confirmTitle: "确认删除（演示）",
            onAction: onDelete,
            variant: "destructive",
          },
        ]}
      />
    )

    await user.click(screen.getByRole("button", { name: "批量删除" }))
    expect(screen.getByRole("dialog", { name: "确认删除（演示）" })).toBeInTheDocument()
    expect(onDelete).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: "确认删除" }))
    expect(onDelete).toHaveBeenCalledWith(selected)
  })
})

describe("BatchBar 权限注入", () => {
  it("正向：visible=true 时展示按钮并可点击", async () => {
    const user = userEvent.setup()
    const onExport = vi.fn()
    render(
      <BatchBar
        selectedIds={new Set(["D-0001"])}
        actions={[
          { id: "export", label: "导出（演示）", visible: true, onAction: onExport },
        ]}
      />
    )

    await user.click(screen.getByRole("button", { name: "导出（演示）" }))
    expect(onExport).toHaveBeenCalledTimes(1)
  })

  it("正向：自定义确认按钮文案可覆盖默认「确认删除」", async () => {
    const user = userEvent.setup()
    const onApprove = vi.fn()
    render(
      <BatchBar
        selectedIds={selected}
        actions={[
          {
            id: "approve",
            label: "批量通过",
            visible: true,
            requireConfirm: true,
            confirmTitle: "确认通过",
            confirmLabel: "确认通过",
            confirmVariant: "default",
            onAction: onApprove,
          },
        ]}
      />
    )

    await user.click(screen.getByRole("button", { name: "批量通过" }))
    expect(screen.getByRole("dialog", { name: "确认通过" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "确认通过" }))
    expect(onApprove).toHaveBeenCalledWith(selected)
  })

  it("反向：visible=false 时不渲染按钮，用户无法触发回调", () => {
    const onDelete = vi.fn()
    render(
      <BatchBar
        selectedIds={new Set(["D-0001"])}
        actions={[
          {
            id: "delete",
            label: "批量删除",
            visible: false,
            requireConfirm: true,
            onAction: onDelete,
          },
        ]}
      />
    )

    expect(screen.queryByRole("button", { name: "批量删除" })).not.toBeInTheDocument()
    expect(onDelete).not.toHaveBeenCalled()
  })
})