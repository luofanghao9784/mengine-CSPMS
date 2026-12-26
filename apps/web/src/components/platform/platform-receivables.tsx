import { useState } from "react"
import { Cell, CellGroup, Grid, Panel, TodoList, formatMoney, type TodoItem } from "@lanyun/ui"
import { AGING_LABELS, type Collection, type ReceivableAnalysis } from "@/lib/api/platform-home-stats"

export function Receivables({ data, selected, compact, select }: {
  data: ReceivableAnalysis
  selected: Collection
  compact: boolean
  select: (key: Collection) => void
}) {
  const [open, setOpen] = useState<"aging" | "plan" | null>(null)
  function row(key: Collection, label: string, value: string, tone: TodoItem["tone"], meta?: string): TodoItem {
    const current = key === selected
    return {
      title: current ? <strong className="text-primary">{label}</strong> : label,
      due: <span className="ly-num">{formatMoney(value)}</span>,
      tone: Number(value) > 0 ? tone : "neutral",
      meta,
      onClick: () => {
        select(current ? "outstanding" : key)
        setOpen(null)
      },
    }
  }
  const aging = (Object.keys(AGING_LABELS) as (keyof typeof AGING_LABELS)[]).map((key) => {
    const band = data.aging[key]
    return row(key, `${AGING_LABELS[key]} · ${band.count}个项目`, band.amount,
      key === "notDue" ? "blue" : key === "age30" ? "amber" : "red")
  })
  if (Number(data.unplanned) || data.unverified) {
    aging.push(row("unplanned", "未排账期", data.unplanned, "neutral",
      data.unverified ? `另有${data.unverified}个项目实收待核实` : undefined))
  }
  const plan = [
    row("month", "本月计划应收", data.monthDue, "blue", `已核销 ${formatMoney(data.monthSettled)}`),
    row("today", "今日到期未收", data.dueToday, "amber"),
    row("upcoming", "未来7天到期未收", data.upcoming, "blue"),
    row("nextMonth", "下月计划应收", data.nextMonth, "neutral"),
    row("promised", "承诺待收", data.promiseLeft, "blue", Number(data.promised) ? `有效承诺 ${formatMoney(data.promised)}` : undefined),
    row("broken", "其中逾期未兑现", data.broken, "red"),
  ]
  const balance = `未收 ${formatMoney(data.remaining)}`
  const month = `本月待收 ${formatMoney(data.monthLeft)}`
  if (compact) {
    const rows = (items: TodoItem[]) => items.map((item, index) => (
      <Cell key={index} title={item.title} subtitle={item.due} onClick={item.onClick}>{item.meta}</Cell>
    ))
    return (
      <CellGroup>
        <Cell title="应收账龄" subtitle={`${balance} · 逾期 ${formatMoney(data.overdue)}`} open={open === "aging"}
          onClick={() => setOpen(open === "aging" ? null : "aging")} />
        {open === "aging" && rows(aging)}
        <Cell title="回款计划" subtitle={month} open={open === "plan"}
          onClick={() => setOpen(open === "plan" ? null : "plan")} />
        {open === "plan" && rows(plan)}
      </CellGroup>
    )
  }
  return (
    <Grid columns={2} gap="md">
      <Panel title="应收账龄" meta={`${balance} · 逾期 ${formatMoney(data.overdue)}`}>
        <TodoList items={aging} />
      </Panel>
      <Panel title="回款计划" meta={month}><TodoList items={plan} /></Panel>
    </Grid>
  )
}
