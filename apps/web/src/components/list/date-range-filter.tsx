import { DateInput } from "@/components/ui/input"
import { FilterSelect } from "./filter-select"

export function dateRangeLabel(from: string, to: string) {
  if (!from && !to) return ""
  return `${from || "不限"} 至 ${to || "不限"}`
}

export function DateRangeFilter({ id, from, to, setFrom, setTo, kind = "default" }: {
  id: string
  from: string
  to: string
  setFrom: (value: string) => void
  setTo: (value: string) => void
  kind?: "default" | "report" | "registration"
}) {
  const [startLabel, endLabel] = {
    default: ["开始日期", "结束日期"],
    report: ["查询时间（开始）", "查询时间（结束）"],
    registration: ["登记开始日期", "登记结束日期"],
  }[kind]

  const chooseRange = (range: string) => {
    if (range === "clear") {
      setFrom("")
      setTo("")
      return
    }
    if (range !== "week" && range !== "month") return
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date())
    const start = new Date(today)
    if (range === "week") start.setUTCDate(start.getUTCDate() - 6)
    else start.setUTCDate(1)
    setFrom(start.toISOString().slice(0, 10))
    setTo(today)
  }

  return (
    <div className="range-filter" role="group" aria-label="日期区间">
      <DateInput id={id + "-from"} max={kind === "registration" ? to : undefined} aria-label={startLabel} placeholder="开始日期" value={from} onValueChange={setFrom} />
      <span aria-hidden="true">至</span>
      <DateInput id={id + "-to"} min={kind === "registration" ? from : undefined} aria-label={endLabel} placeholder="结束日期" value={to} onValueChange={setTo} />
      <FilterSelect
        aria-label="快捷日期"
        value=""
        onValueChange={chooseRange}
        options={[
          { value: "", label: "快捷" },
          { value: "week", label: "近7天" },
          { value: "month", label: "本月至今" },
          { value: "clear", label: "清空日期" },
        ]}
      />
    </div>
  )
}
