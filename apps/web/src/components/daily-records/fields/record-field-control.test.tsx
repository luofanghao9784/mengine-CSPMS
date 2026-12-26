import { act, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it } from "vitest"

import type { RecordFieldDef, RecordTableFieldDef } from "../catalog-groups/types"
import { RecordFieldControl } from "./record-field-control"

function ScalarHarness({
  field,
  initial = "",
}: {
  readonly field: RecordFieldDef
  readonly initial?: string
}) {
  const [value, setValue] = useState(initial)
  return (
    <RecordFieldControl
      field={field}
      inputId="test-field"
      value={value}
      readOnly={false}
      onChange={setValue}
    />
  )
}

function TableHarness({ field }: { readonly field: RecordTableFieldDef }) {
  const [rows, setRows] = useState<Record<string, string>[]>([])
  return (
    <RecordFieldControl
      field={field}
      inputId="test-field"
      value=""
      readOnly={false}
      onChange={() => undefined}
      tableRows={rows}
      onTableChange={setRows}
    />
  )
}

describe("F-40 通用字段控件", () => {
  it("日期与日期时间使用统一日历，日期时间回填时按本地时间显示", () => {
    const { unmount } = render(
      <ScalarHarness field={{ id: "acceptedAt", label: "验收时间", type: "datetime", required: true }} />,
    )
    const datetime = screen.getByLabelText("验收时间")
    expect(datetime).toHaveAttribute("type", "text")
    expect(datetime).toHaveAttribute("placeholder", "请选择日期和时间")
    expect(screen.getByRole("button", { name: "打开日历" })).toBeEnabled()
    fireEvent.change(datetime, { target: { value: "2026-11-30T10:30" } })
    expect(datetime).toHaveValue("2026-11-30 10:30")
    unmount()

    render(<ScalarHarness field={{ id: "reportDueDate", label: "报告日期", type: "date", required: false }} />)
    const date = screen.getByLabelText("报告日期")
    expect(date).toHaveAttribute("type", "text")
    expect(date).toHaveAttribute("placeholder", "请选择日期")
    expect(screen.getByRole("button", { name: "打开日历" })).toBeEnabled()
    fireEvent.change(date, { target: { value: "2026-12-05" } })
    expect(date).toHaveValue("2026-12-05")
  })

  it("日历方向键从实际焦点移动，确认后回填目标日期", async () => {
    const user = userEvent.setup()
    render(
      <ScalarHarness
        field={{ id: "reportDueDate", label: "报告日期", type: "date", required: false }}
        initial="2026-12-21"
      />,
    )
    const input = screen.getByLabelText("报告日期")
    await user.click(input)
    const calendar = within(await screen.findByRole("group", { name: "选择日期" }))
    const day = calendar.getByRole("button", { name: "2026 年 12 月 10 日" })
    act(() => day.focus())
    await user.keyboard("{ArrowRight}")
    expect(calendar.getByRole("button", { name: "2026 年 12 月 11 日" })).toHaveFocus()
    await user.keyboard("{Enter}")
    expect(input).toHaveValue("2026-12-11")
  })

  it.each(["date", "datetime"] as const)("直接点击 %s 输入框打开日历并保留键盘输入", async (type) => {
    const user = userEvent.setup()
    render(<ScalarHarness field={{ id: "acceptedAt", label: "验收时间", type, required: true }} />)
    const input = screen.getByLabelText("验收时间")
    await user.click(input)
    expect(await screen.findByRole("dialog", { name: "选择日期" })).toBeVisible()
    expect(input).toHaveFocus()
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog", { name: "选择日期" })).not.toBeInTheDocument()
  })

  it("整数控件限定数字输入与边界，小数控件使用 decimal 输入模式", () => {
    const { unmount } = render(
      <ScalarHarness
        field={{ id: "count", label: "数量", type: "integer", required: true, min: 0, max: 9999 }}
      />,
    )
    const integer = screen.getByLabelText("数量")
    expect(integer).toHaveAttribute("type", "number")
    expect(integer).toHaveAttribute("min", "0")
    expect(integer).toHaveAttribute("max", "9999")
    fireEvent.change(integer, { target: { value: "12" } })
    expect(integer).toHaveValue(12)
    unmount()

    render(
      <ScalarHarness
        field={{ id: "quantity", label: "数量", type: "decimal", required: true, currency: true }}
      />,
    )
    const decimal = screen.getByLabelText("数量")
    expect(decimal).toHaveAttribute("inputmode", "decimal")
    expect(screen.getByText("元")).toBeInTheDocument()
    fireEvent.change(decimal, { target: { value: "12.50" } })
    expect(decimal).toHaveValue("12.50")
  })

  it("百分比控件显示 %，分段控件用中文选项名回显并写回代码", async () => {
    const user = userEvent.setup()
    const { unmount } = render(
      <ScalarHarness field={{ id: "rate", label: "比例", type: "percent", required: false }} />,
    )
    expect(screen.getByText("%")).toBeInTheDocument()
    unmount()

    render(
      <ScalarHarness
        field={{
          id: "category",
          label: "类型",
          type: "select",
          required: true,
          options: [
            { value: "material", label: "材料" },
            { value: "component", label: "构配件" },
          ],
        }}
      />,
    )
    const group = screen.getByRole("radiogroup", { name: "类型" })
    expect(within(group).getAllByRole("radio", { checked: false })).toHaveLength(2)
    await user.click(within(group).getByRole("radio", { name: "构配件" }))
    expect(within(group).getByRole("radio", { checked: true })).toHaveTextContent("构配件")
  })

  it("可选布尔控件初始显示未填写，可选择是/否", async () => {
    const user = userEvent.setup()
    render(
      <ScalarHarness
        field={{ id: "meetsDesign", label: "是否满足设计要求", type: "boolean", required: false }}
      />,
    )
    const group = screen.getByRole("radiogroup", { name: "是否满足设计要求" })
    expect(within(group).getByRole("radio", { checked: true })).toHaveTextContent("未填写")
    await user.click(within(group).getByRole("radio", { name: "是" }))
    expect(within(group).getByRole("radio", { checked: true })).toHaveTextContent("是")
  })

  it("通用表格可加减行并写回列值", async () => {
    const user = userEvent.setup()
    const field: RecordTableFieldDef = {
      id: "labor",
      label: "管理人员及劳动力",
      type: "table",
      required: false,
      addLabel: "添加劳动力",
      maxRows: 20,
      columns: [
        { id: "type", label: "类型", type: "text", required: true, maxLength: 500 },
        { id: "count", label: "数量", type: "integer", required: true, min: 0, max: 9999 },
      ],
    }
    render(<TableHarness field={field} />)
    expect(screen.getByText("暂无管理人员及劳动力明细。")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "添加劳动力" }))
    const typeInput = screen.getByLabelText("类型")
    const countInput = screen.getByLabelText("数量")
    expect(countInput).toHaveValue(0)
    fireEvent.change(typeInput, { target: { value: "木工（测试）" } })
    fireEvent.change(countInput, { target: { value: "8" } })
    expect(typeInput).toHaveValue("木工（测试）")
    expect(countInput).toHaveValue(8)

    await user.click(screen.getByRole("button", { name: "删除管理人员及劳动力第 1 行" }))
    expect(screen.getByText("暂无管理人员及劳动力明细。")).toBeInTheDocument()
  })
})