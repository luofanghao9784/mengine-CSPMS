import { useState } from "react"
import {
  Button, DonutChart, Empty, Grid, LineChart, List, ListRow, Panel, RankList, Segmented, Select,
  Sheet, Stack, formatNumber,
} from "@lanyun/ui"
import { findRecordGroup } from "@/components/daily-records/catalog"
import type { RecordAnalysisData } from "./types"

const periods = [
  { label: "近7天", value: "7" },
  { label: "近30天", value: "30" },
]

function Period({ label, width, value, onChange }: {
  label: string
  width: number
  value: number
  onChange: (days: number) => void
}) {
  const props = { label, value: String(value), onChange: (next: string) => onChange(Number(next)) }
  return width < 290
    ? <Select {...props} options={periods} />
    : <Segmented {...props} size="sm" items={periods} />
}

function dayBefore(today: string, offset: number) {
  return new Date(Date.parse(today) - offset * 86400000).toISOString().slice(0, 10)
}

// 与每日记录趋势使用相同的日期区间，30 天合并为 6 段，每段 5 天。
function trend(data: RecordAnalysisData, days: number) {
  const step = days === 30 ? 5 : 1
  const daily = new Map(data.days.map((item) => [item.day, item]))
  const buckets = []
  for (let start = days - 1; start >= 0; start -= step) {
    const label = dayBefore(data.today, start - step + 1).slice(5).replace("-", "/")
    const bucket = { label, passed: 0, failed: 0, people: 0, managers: 0, machines: 0 }
    for (let offset = start; offset > start - step; offset--) {
      const item = daily.get(dayBefore(data.today, offset))
      if (!item) continue
      bucket.passed += item.passed
      bucket.failed += item.failed
      bucket.people += item.people ?? 0
      bucket.managers += item.managers ?? 0
      bucket.machines += item.machines ?? 0
    }
    buckets.push(bucket)
  }
  return buckets
}

function Acceptance({ data, width }: { data: RecordAnalysisData; width: number }) {
  const [days, setDays] = useState(30)
  const buckets = trend(data, days)
  const passed = buckets.reduce((sum, item) => sum + item.passed, 0)
  const failed = buckets.reduce((sum, item) => sum + item.failed, 0)
  const total = passed + failed
  const ratio = total ? formatNumber(passed / total * 100, { decimals: passed === total || !passed ? 0 : 1 }) + "%" : "—"
  return (
    <Panel className="h-full" title="质量验收分析" action={<Period width={width} label="验收周期" value={days} onChange={setDays} />}>
      {!total ? <Empty size="sm" title="暂无已审批的质量验收记录" /> : (
        <Stack gap="sm">
          <DonutChart label={`验收 ${total} 次，通过 ${passed} 次，不通过 ${failed} 次`}
            size={width < 330 ? 82 : 98} total={ratio} totalLabel="通过率"
            format={(n) => `${formatNumber(n)} 次`}
            data={[{ label: "通过", value: passed, tone: "green" }, { label: "不通过", value: failed, tone: "red" }]} />
          <LineChart label={`近 ${days} 天质量验收趋势`} height={74}
            labels={buckets.map((item) => width < 340 ? item.label.slice(-2) : item.label)}
            max={Math.max(1, ...buckets.map((item) => Math.ceil(Math.max(item.passed, item.failed) / 2))) * 2}
            series={[
              { name: "通过", tone: "green", values: buckets.map((item) => item.passed) },
              { name: "不通过", tone: "red", values: buckets.map((item) => item.failed) },
            ]} />
          <span className="ly-footnote text-muted-foreground">
            已审批 {formatNumber(total)} 次{days === 30 && " · 每 5 天合计"}
          </span>
        </Stack>
      )}
    </Panel>
  )
}

function Resources({ data, width }: { data: RecordAnalysisData; width: number }) {
  const [days, setDays] = useState(30)
  const active = data.days.filter((row) => row.parts > 0 && row.day >= dayBefore(data.today, days - 1))
  const buckets = trend(data, days)
  const latest = active.at(-1)
  const series = ([
    { key: "people", name: "人员", tone: "blue" },
    { key: "managers", name: "其中管理", tone: "purple" },
    { key: "machines", name: "机械", tone: "green" },
  ] as const).filter(({ key }) => active.some((row) => row[key] !== null))
    .map(({ key, name, tone }) => ({ name, tone, values: buckets.map((item) => item[key]) }))
  return (
    <Panel className="h-full" title="施工资源投入分析" action={<Period width={width} label="资源周期" value={days} onChange={setDays} />}>
      {!latest ? <Empty size="sm" title="暂无施工进展记录" /> : (
        <Stack gap="md">
          <span className="ly-footnote text-muted-foreground ly-num">
            {latest.day === data.today ? "今日填报" : "最近填报"} · {latest.day}
          </span>
          <Grid columns={width < 460 ? 2 : 4} gap="sm">
            {([
              ["人员投入", latest.people, "人次"], ["其中管理", latest.managers, "人次"],
              ["机械投入", latest.machines, "台次"], ["施工部位", latest.parts, "处"],
            ] as const).map(([label, value, unit]) => (
              <Stack key={label} gap="xs">
                <span className="ly-footnote text-muted-foreground">{label}</span>
                <span className="ly-headline ly-num">{value == null ? "—" : `${formatNumber(value)} ${unit}`}</span>
              </Stack>
            ))}
          </Grid>
          {series.length > 0 ? (
            <LineChart label={`近 ${days} 天按填报量统计的人员和机械投入`}
              height={width < 460 ? 68 : 110} series={series}
              max={Math.max(1, ...series.map((item) => Math.ceil(Math.max(...item.values) / 2))) * 2}
              labels={buckets.map((item) => width < 340 ? item.label.slice(-2) : item.label)} />
          ) : <Empty size="sm" title="暂无人员和机械数量" />}
          <span className="ly-footnote text-muted-foreground">
            {active.length} 天有填报 · 人次 / 台次{days === 30 && " · 每 5 天合计"}
          </span>
        </Stack>
      )}
    </Panel>
  )
}

function Composition({ data, width }: { data: RecordAnalysisData; width: number }) {
  const [days, setDays] = useState(30)
  const [open, setOpen] = useState(false)
  const groups = new Map<string, number>()
  const from = dayBefore(data.today, days - 1)
  for (const row of data.days) {
    if (row.day < from) continue
    for (const [code, value] of Object.entries(row.groups)) groups.set(code, (groups.get(code) ?? 0) + value)
  }
  const items = Array.from(groups, ([code, value]) => ({
    code, label: findRecordGroup(code)?.label ?? "其他记录", value,
  })).sort((a, b) => b.value - a.value)
  const total = items.reduce((sum, row) => sum + row.value, 0)
  const share = (n: number) => `${formatNumber(n)} 份 · ${formatNumber(n * 100 / total, { decimals: 1 })}%`
  const ring = items.length >= 2 && items.length <= 5 && width >= 362
  return (
    <Panel className="h-full" title="监理工作构成" action={<Period width={width} label="工作构成周期" value={days} onChange={setDays} />}>
      {!total ? <Empty size="sm" title="暂无已填报的每日记录" /> : (
        <Stack gap="md">
          <Stack direction="row" wrap justify="between" gap="xs">
            <span className="ly-headline ly-num">{formatNumber(total)} 份 · {items.length} 类</span>
            <Button variant="plain" size="sm" onClick={() => setOpen(true)}>查看明细</Button>
          </Stack>
          {ring ? (
            <DonutChart label="各类每日记录占比" size={110} data={items}
              total={formatNumber(total)} totalLabel="已填报（份）" />
          ) : (
            <RankList items={items.slice(0, 5).map((row) => ({ ...row, display: share(row.value) }))} />
          )}
          {items.length > 5 && <span className="ly-footnote text-muted-foreground">前 5 类 · 按填报份数排序</span>}
          <Sheet open={open} size="xl" showClose title="监理工作构成" subtitle={`${from} 至 ${data.today} · 共 ${formatNumber(total)} 份`}
            onClose={() => setOpen(false)}>
            <List label="各类每日记录数量及占比" columns="minmax(0, 1fr) auto">
              {items.map((row) => (
                <ListRow key={row.code}>
                  <div role="cell" className="wrap-anywhere">{row.label}</div>
                  <div role="cell" className="ly-num ly-r">{share(row.value)}</div>
                </ListRow>
              ))}
            </List>
          </Sheet>
        </Stack>
      )}
    </Panel>
  )
}

export type RecordChart = "acceptance" | "resources" | "composition"

export default function ProjectRecordAnalysis({ chart, data, width }: {
  chart: RecordChart
  data: RecordAnalysisData
  width: number
}) {
  if (chart === "acceptance") return <Acceptance data={data} width={width} />
  if (chart === "resources") return <Resources data={data} width={width} />
  return <Composition data={data} width={width} />
}
