import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { clampListPage, ListPage } from "./list-page"
import type { ListColumn } from "./types"

type DemoRow = { id: string; name: string; code: string }

const columns: ListColumn<DemoRow>[] = [
  { id: "code", header: "编号", sortable: true, render: (row) => row.code },
  { id: "name", header: "名称", render: (row) => row.name },
]

const rows: DemoRow[] = [
  { id: "D-0001", name: "测试条目A（演示）", code: "T-A" },
  { id: "D-0002", name: "测试条目B（演示）", code: "T-B" },
]

function renderList(overrides: Partial<Parameters<typeof ListPage<DemoRow>>[0]> = {}) {
  const onPageChange = vi.fn()
  const props = {
    loadState: "ready" as const,
    columns,
    rows,
    pagination: { total: 42, page: 2, pageSize: 10, onPageChange },
    ...overrides,
  }
  const view = render(<ListPage {...props} />)
  return { ...view, onPageChange, props }
}

describe("clampListPage 页码边界", () => {
  it("正向：首页与末页保持不变", () => {
    expect(clampListPage(1, 42, 10)).toBe(1)
    expect(clampListPage(5, 42, 10)).toBe(5)
  })

  it("反向：越界页码钳制到末页", () => {
    expect(clampListPage(99, 42, 10)).toBe(5)
    expect(clampListPage(0, 42, 10)).toBe(1)
  })
})

describe("ListPage 三态", () => {
  it("正向：加载中保留分页提示，列表只显示加载标志", () => {
    renderList({ loadState: "loading", rows: [] })

    expect(screen.getByText("加载中…")).toBeInTheDocument()
    expect(screen.getByRole("region", { name: "数据列表" })).toHaveAttribute("aria-busy", "true")
    expect(screen.getByRole("status", { name: "正在读取列表…" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="table-skeleton"], .ly-skeleton')).toBeNull()
  })

  it("正向：空态展示 EmptyState 文案", () => {
    renderList({ loadState: "empty", rows: [], pagination: { total: 0, page: 1, pageSize: 10, onPageChange: vi.fn() } })

    expect(screen.getByText("暂无数据")).toBeInTheDocument()
  })

  it("空列表只提供已授权的创建动作，筛选无结果时改为清除筛选", async () => {
    const user = userEvent.setup()
    const run = vi.fn()
    const onClear = vi.fn()
    const { props, rerender } = renderList({ loadState: "empty", rows: [] })
    expect(screen.queryByRole("button", { name: "新建测试记录" })).not.toBeInTheDocument()
    const emptyAction = { label: "新建测试记录", run }
    rerender(<ListPage {...props} emptyAction={emptyAction} />)
    await user.click(screen.getByRole("button", { name: "新建测试记录" }))
    expect(run).toHaveBeenCalledTimes(1)
    rerender(
      <ListPage
        {...props}
        emptyAction={emptyAction}
        appliedFilters={{ items: [{ label: "姓名", value: "测试-无匹配", remove: onClear }], onClear }}
      />,
    )
    expect(screen.queryByRole("button", { name: "新建测试记录" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "查看全部记录" }))
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("正向：错误态展示说明与重试", async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    renderList({
      loadState: "error",
      rows: [],
      onRetry,
      errorTitle: "测试-加载失败（演示）",
    })

    expect(screen.getByRole("alert")).toHaveTextContent("测试-加载失败（演示）")
    await user.click(screen.getByRole("button", { name: "重试" }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe("ListPage 分页", () => {
  it("正向：展示区间文案，越界 page 由 Pagination 钳制显示", () => {
    renderList({ pagination: { total: 42, page: 99, pageSize: 10, onPageChange: vi.fn() } })

    expect(screen.getByText("第 41–42 条，共 42 条")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "第 5 页" })).toHaveAttribute("aria-current", "page")
  })
})

describe("ListPage 排序与勾选", () => {
  it("键盘：Tab 聚焦表头排序按钮，Enter 触发 onSortChange", async () => {
    const user = userEvent.setup()
    const onSortChange = vi.fn()
    renderList({ onSortChange, sort: { columnId: "code", direction: "asc" } })

    const sortButton = screen.getByRole("button", { name: /编号/ })
    sortButton.focus()
    await user.keyboard("{Enter}")

    expect(onSortChange).toHaveBeenCalledWith({ columnId: "code", direction: "desc" })
  })

  it("正向：行勾选与表头全选联动", async () => {
    const user = userEvent.setup()
    const onSelectedIdsChange = vi.fn()
    renderList({ selectable: true, selectedIds: new Set(), onSelectedIdsChange })

    await user.click(screen.getByRole("checkbox", { name: "全选当前页" }))
    expect(onSelectedIdsChange).toHaveBeenCalledWith(new Set(["D-0001", "D-0002"]))
  })
})

describe("ListPage 行详情与选择隔离", () => {
  it("部分选中显示半选，按方向键移到下一行后空格选中，禁选行和行内控件不触发选中", async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    const select = vi.fn()
    const props = {
      onRowOpen: open, selectable: true, selectedIds: new Set(["D-0001"]), onSelectedIdsChange: select,
    }
    const view = renderList(props)
    const all = screen.getByRole("checkbox", { name: "全选当前页" })
    expect(all).toBePartiallyChecked()
    expect(all.querySelector('[data-slot="checkbox-indicator"]')).toBeInTheDocument()
    const first = screen.getByText("测试条目A（演示）").closest<HTMLElement>('[role="row"]')!
    const second = screen.getByText("测试条目B（演示）").closest<HTMLElement>('[role="row"]')!
    first.focus()
    await user.keyboard("{ArrowDown} ")
    expect(second).toHaveFocus()
    expect(select).toHaveBeenCalledWith(new Set(["D-0001", "D-0002"]))
    const check = screen.getByRole("checkbox", { name: "选择 测试条目B（演示）" })
    check.focus()
    await user.keyboard("{ArrowUp}")
    expect(check).toHaveFocus()
    view.unmount()
    renderList({ ...props, isRowSelectable: (row) => row.id !== "D-0002" })
    screen.getByText("测试条目B（演示）").closest<HTMLElement>('[role="row"]')!.focus()
    await user.keyboard(" ")
    expect(select).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it("点行或按回车只打开当前行，勾选、复制文字和点操作不打开详情", async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    const edit = vi.fn()
    const select = vi.fn()
    renderList({
      columns: [...columns, {
        id: "actions",
        header: "操作",
        render: (row) => <button onClick={() => edit(row.id)}>编辑 {row.code}</button>,
      }],
      onRowOpen: open,
      selectable: true,
      onSelectedIdsChange: select,
    })
    await user.click(screen.getByRole("checkbox", { name: "选择 测试条目A（演示）" }))
    expect(select).toHaveBeenCalledWith(new Set(["D-0001"]))
    await user.click(screen.getByRole("button", { name: "编辑 T-B" }))
    expect(edit).toHaveBeenCalledWith("D-0002")
    const name = screen.getByText("测试条目A（演示）")
    const range = document.createRange()
    range.selectNodeContents(name)
    const selection = window.getSelection()
    expect(open).not.toHaveBeenCalled()
    selection?.removeAllRanges()
    selection?.addRange(range)
    expect(selection?.toString()).toBe("测试条目A（演示）")
    fireEvent.click(name)
    selection?.removeAllRanges()
    expect(open).not.toHaveBeenCalled()
    await user.click(name)
    expect(open).toHaveBeenNthCalledWith(1, rows[0])
    screen.getByText("测试条目B（演示）").closest<HTMLElement>('[role="row"]')?.focus()
    await user.keyboard("{Enter}")
    expect(open).toHaveBeenNthCalledWith(2, rows[1])
    expect(open).toHaveBeenCalledTimes(2)
  })
})

describe("ListPage 全选禁用条件", () => {
  it("正向：未传 isRowSelectable 时不因空列表默认禁用全选", () => {
    const onSelectedIdsChange = vi.fn()
    const { unmount } = renderList({
      loadState: "ready",
      rows: [],
      selectable: true,
      selectedIds: new Set(),
      onSelectedIdsChange,
    })

    // 空列表不渲染表格表头，因此不会出现被默认禁用的「全选当前页」。
    expect(screen.queryByRole("checkbox", { name: "全选当前页" })).toBeNull()
    unmount()

    renderList({ selectable: true, selectedIds: new Set(), onSelectedIdsChange })
    expect(screen.getByRole("checkbox", { name: "全选当前页" })).not.toHaveAttribute(
      "data-disabled",
    )
  })

  it("反向：传 isRowSelectable 且无可选行时全选禁用", () => {
    renderList({
      selectable: true,
      selectedIds: new Set(),
      onSelectedIdsChange: vi.fn(),
      isRowSelectable: () => false,
    })

    expect(screen.getByRole("checkbox", { name: "全选当前页" })).toHaveAttribute(
      "aria-disabled",
      "true",
    )
  })
})
