import { Label } from "@/components/ui/label"
import { FilterSelect } from "@/components/list/filter-select"

const views = { all: "全部记录", reported: "已填报（不含暂存）", mineReturned: "退回给我的" }

export type ReportView = keyof typeof views

export function initialReportView(): ReportView {
  const value = new URLSearchParams(window.location.search).get("view")
  return value === "mineReturned" || value === "reported" ? value : "all"
}

export function ReportViewFilter({ value, onChange }: {
  value: ReportView
  onChange: (next: ReportView) => void
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor="report-view" className="ly-footnote text-muted-foreground">记录范围</Label>
      <FilterSelect
        id="report-view"
        value={value}
        options={Object.entries(views).map(([key, label]) => ({ value: key, label }))}
        onValueChange={(next) => {
          if (next === "reported" || next === "mineReturned" || next === "all") onChange(next)
        }}
      />
    </div>
  )
}
