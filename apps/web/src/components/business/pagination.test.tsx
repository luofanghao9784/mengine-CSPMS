import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { Pagination } from "./pagination"

describe("Pagination 分页", () => {
  it("正向：展示区间与总条数，当前页标记 aria-current=page", () => {
    render(<Pagination total={65} page={2} pageSize={10} />)

    expect(screen.getByText("第 11–20 条，共 65 条")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "第 2 页" })).toHaveAttribute("aria-current", "page")
    expect(screen.getByRole("button", { name: "第 1 页" })).not.toHaveAttribute("aria-current")
  })

  it("正向：点击页码、上一页、下一页都回传目标页", async () => {
    const user = userEvent.setup()
    const onPageChange = vi.fn()
    render(<Pagination total={65} page={2} pageSize={10} onPageChange={onPageChange} />)

    await user.click(screen.getByRole("button", { name: "第 3 页" }))
    await user.click(screen.getByRole("button", { name: "下一页" }))
    await user.click(screen.getByRole("button", { name: "上一页" }))

    expect(onPageChange.mock.calls).toEqual([[3], [3], [1]])
  })

  it("反向：第一页时上一页禁用，最后一页时下一页禁用", () => {
    const { rerender } = render(<Pagination total={65} page={1} pageSize={10} />)
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled()

    rerender(<Pagination total={65} page={7} pageSize={10} />)
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled()
  })

  it("正向：加载中（total=-1）显示加载文案，所有翻页按钮禁用", () => {
    render(<Pagination total={-1} page={1} pageSize={10} />)

    expect(screen.getByText("加载中…")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled()
  })

  it("反向：0 条时显示「共 0 条」，只有第 1 页且两侧都禁用", () => {
    render(<Pagination total={0} page={1} pageSize={10} />)

    expect(screen.getByText("共 0 条")).toBeInTheDocument()
    expect(screen.getAllByRole("button", { name: /^第 .* 页$/ })).toHaveLength(1)
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled()
  })

  it("翻页按钮可用 Tab 聚焦、Enter 触发", async () => {
    const user = userEvent.setup()
    const onPageChange = vi.fn()
    render(<Pagination total={65} page={2} pageSize={10} onPageChange={onPageChange} />)

    await user.tab()
    expect(screen.getByRole("button", { name: "上一页" })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole("button", { name: "第 1 页" })).toHaveFocus()
    await user.keyboard("{Enter}")

    expect(onPageChange).toHaveBeenCalledWith(1)
  })
})

describe("岚云分页折叠", () => {
  it.each([
    [1, 1, ["1"]],
    [3, 7, ["1", "2", "3", "4", "…", "7"]],
    [5, 20, ["1", "…", "4", "5", "6", "…", "20"]],
    [1, 20, ["1", "2", "…", "20"]],
    [20, 20, ["1", "…", "19", "20"]],
  ] as const)("当前第 %i 页，共 %i 页", (page, pages, expected) => {
    render(<Pagination page={page} total={pages * 10} />)
    const items = screen.getByRole("navigation", { name: "分页" }).querySelectorAll("button, i")
    expect(Array.from(items, (node) => node.textContent).slice(1, -1)).toEqual(expected)
  })
})
