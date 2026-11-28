import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { EmptyState } from "./empty-state"
import { TableSkeleton } from "./skeletons"

describe("EmptyState 空状态", () => {
  it("正向：渲染标题、说明与两个操作按钮", () => {
    render(
      <EmptyState
        title="还没有巡视检查记录"
        description="所选时间段内没有记录。"
        secondaryLabel="清除筛选"
        actionLabel="添加记录"
      />
    )

    expect(screen.getByRole("status")).toHaveTextContent("还没有巡视检查记录")
    expect(screen.getByText("所选时间段内没有记录。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "清除筛选" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "添加记录" })).toBeInTheDocument()
  })

  it("正向：点击操作按钮触发对应回调", async () => {
    const user = userEvent.setup()
    const onAction = vi.fn()
    const onSecondary = vi.fn()
    render(
      <EmptyState actionLabel="添加记录" onAction={onAction} secondaryLabel="清除筛选" onSecondary={onSecondary} />
    )

    await user.click(screen.getByRole("button", { name: "添加记录" }))
    await user.click(screen.getByRole("button", { name: "清除筛选" }))

    expect(onAction).toHaveBeenCalledTimes(1)
    expect(onSecondary).toHaveBeenCalledTimes(1)
  })

  it("反向：不给文案和回调时不渲染操作区，只留默认说明", () => {
    render(<EmptyState />)

    expect(screen.queryAllByRole("button")).toHaveLength(0)
    expect(screen.getByText("暂无数据")).toBeInTheDocument()
  })
})

describe("骨架占位", () => {
  it("正向：TableSkeleton 按行数与列数生成占位块", () => {
    const { container } = render(<TableSkeleton rows={3} columnWidths={[40, 64, 120]} />)

    const rows = container.querySelectorAll('[data-slot="table-skeleton"] > div')
    expect(rows).toHaveLength(3)
    const firstRowCells = rows[0]?.querySelectorAll('[data-slot="skeleton"]')
    expect(firstRowCells).toHaveLength(3)
    expect(firstRowCells?.[0]).toHaveStyle({ width: "40px" })
  })

  it("正向：最后一列宽度逐行递减，但不低于下限 24px", () => {
    const { container } = render(<TableSkeleton rows={2} columnWidths={[120]} />)

    const cells = container.querySelectorAll('[data-slot="skeleton"]')
    expect(cells[0]).toHaveStyle({ width: "120px" })
    expect(cells[1]).toHaveStyle({ width: "102px" })
  })

  it("反向：骨架对读屏隐藏，不朗读占位内容", () => {
    const { container } = render(<TableSkeleton rows={2} />)

    expect(container.querySelector('[data-slot="table-skeleton"]')).toHaveAttribute("aria-hidden", "true")
  })

  it("正向：默认 6 行 8 列，列宽按默认规格生成", () => {
    const { container } = render(<TableSkeleton />)

    const rows = container.querySelectorAll('[data-slot="table-skeleton"] > div')
    expect(rows).toHaveLength(6)
    expect(rows[0]?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(8)
  })
})
