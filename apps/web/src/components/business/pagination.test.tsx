import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { Pagination, pageItems } from "./pagination"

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

describe("pageItems 页码折叠", () => {
  it("正向：总页数不超过 7 时全部展开", () => {
    expect(pageItems(1, 1)).toEqual([1])
    expect(pageItems(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it("正向：中间页折叠成 首 / 省略 / 当前±1 / 省略 / 尾", () => {
    expect(pageItems(5, 20)).toEqual([1, "gap", 4, 5, 6, "gap", 20])
  })

  it("边界：靠近首页与末页时不出现多余省略号", () => {
    expect(pageItems(1, 20)).toEqual([1, 2, "gap", 20])
    expect(pageItems(20, 20)).toEqual([1, "gap", 19, 20])
  })
})
