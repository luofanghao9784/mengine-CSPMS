import { lazy, Suspense, useEffect, useState, type ReactNode } from "react"
import {
  Button, Empty, Grid, IconChevronRight, KeyValue, LineChart, List, ListHead, ListRow, Loader,
  Pagination, Panel, Progress, Segmented, Select, Sheet, Stack, StatusDot, Tag, formatNumber,
} from "@lanyun/ui"

import { ChevronRight } from "lucide-react"
import { apiRequest } from "@/lib/api/client"
import { recordStatusLabel, type DailyRecordStatus } from "@/components/daily-records/catalog"
import { navigateTo } from "@/components/shell/shell-state"

// 风险趋势进入首屏，跟踪弹窗和归档下载逻辑只在打开工程时加载。
const HazardWorkflowDialog = lazy(async () => ({
  default: (await import("@/components/hazards/hazard-workflow")).HazardWorkflowDialog,
}))

export interface AnalysisProps {
  group: "quality" | "staff" | "expiry"
  projectId: string
  permissions: ReadonlySet<string>
  width: number
  version: number
}

function AnalysisData<T>({ path, version, loading, children }: {
  path: string
  version: number
  loading?: ReactNode
  children: (data: T) => ReactNode
}) {
  const [result, setResult] = useState<{ path: string; data: T | null }>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      const response = await apiRequest<T>(path, { signal: controller.signal })
      if (!controller.signal.aborted) setResult({ path, data: response.ok ? response.data : null })
    }
    // 在本轮挂载结束后再发请求，跳过已卸载的分组和开发模式下的重复挂载。
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load()
    })
    return () => controller.abort()
  }, [path, version, retry])

  if (result?.path !== path) return loading ?? (
    <div className="grid min-h-52 place-items-center">
      <Loader label="正在加载履职记录" />
    </div>
  )
  if (result.data === null) return (
    <Stack direction="row" gap="sm">
      <span role="alert" className="ly-footnote">分析数据加载失败</span>
      <Button size="sm" variant="outline" onClick={() => {
        setResult(undefined)
        setRetry((value) => value + 1)
      }}>重试</Button>
    </Stack>
  )
  return children(result.data)
}

interface Risk {
  kind: string
  added: Record<string, number>
  closed: Record<string, number>
  open: number
  overdue: number
  soon: number
  short: number
  medium: number
  long: number
  averageDays: number | null
  repeated: number
}

interface Hazard {
  id: string
  part: string
  content: string
  status: number
  total: number
  missing: string[]
}

interface Quality {
  today: string
  risks?: Risk[]
  hazards?: Hazard[]
}

const categories = [
  { label: "全部", value: "all" },
  { label: "质量", value: "quality" },
  { label: "安全", value: "safety" },
]

function riskSeries(today: string, risk: Risk, compact: boolean) {
  const end = Date.parse(today)
  const weekDay = new Date(end).getUTCDay() || 7
  let weekAdded = 0
  let weekClosed = 0
  const labels: string[] = []
  const added: number[] = []
  const closed: number[] = []
  // 窄屏按 5 个自然日合计，保留完整的 30 天统计周期。
  const step = compact ? 5 : 1
  for (let i = 0; i < 30; i++) {
    const day = new Date(end - (29 - i) * 86400000).toISOString().slice(0, 10)
    const index = Math.floor(i / step)
    const a = risk.added[day] ?? 0
    const c = risk.closed[day] ?? 0
    added[index] = (added[index] ?? 0) + a
    closed[index] = (closed[index] ?? 0) + c
    labels[index] = compact ? day.slice(5).replace("-", "/") : day.slice(8)
    if (i >= 30 - weekDay) {
      weekAdded += a
      weekClosed += c
    }
  }
  return { labels, added, closed, weekAdded, weekClosed }
}

function EventPanels({ today, risks, width, projectPath }: {
  today: string
  risks: Risk[]
  width: number
  projectPath: string
}) {
  const [kind, setKind] = useState("all")
  const risk = risks.find((item) => item.kind === kind)
  if (!risk) return null
  const chartWidth = width >= 1056 ? (width - 24) * 2 / 3 + 12 : width >= 680 ? (width - 12) / 2 : width
  const compact = chartWidth < 620
  const trend = riskSeries(today, risk, compact)
  const intervals = [
    { label: "逾期 3 天内", value: risk.short, tone: "amber" },
    { label: "逾期 4–7 天", value: risk.medium, tone: "red" },
    { label: "逾期超过 7 天", value: risk.long, tone: "red" },
  ] as const
  const filters = chartWidth < 380
    ? <Select label="事件分类" options={categories} value={kind} onChange={setKind} />
    : <Segmented label="事件分类" size="sm" items={categories} value={kind} onChange={setKind} />
  const category = categories.find((item) => item.value === kind)?.label

  return (
    <Grid columns={width >= 1056 ? 3 : width >= 680 ? 2 : 1} gap="md">
      <Panel title="质量安全风险趋势" className={width >= 1056 ? "col-span-2" : undefined} action={filters}>
        <Stack gap="md">
          <Grid columns={chartWidth < 340 ? 2 : 4} gap="sm">
            {([
              ["本周新增", trend.weekAdded], ["本周闭环", trend.weekClosed],
              ["未闭环", risk.open], ["已逾期", risk.overdue],
            ] as const).map(([label, value]) => (
              <Stack key={label} gap="xs">
                <span className="ly-footnote text-muted-foreground">{label}</span>
                <span className="ly-title ly-num">{formatNumber(value)}</span>
              </Stack>
            ))}
          </Grid>
          <LineChart label={`${category}事件近30天新增与闭环趋势`} height={146}
            labels={trend.labels} max={Math.max(1, Math.ceil(Math.max(...trend.added, ...trend.closed) / 2)) * 2}
            format={(count) => `${formatNumber(count)} 项`}
            series={[
              { name: "新增", values: trend.added, tone: "blue" },
              { name: "闭环", values: trend.closed, tone: "green" },
            ]} />
          <span className="ly-caption text-muted-foreground ly-num">
            {new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10)} 至 {today}
            {compact && " · 每 5 天合计"}
          </span>
        </Stack>
      </Panel>
      <Panel title="整改时效分析" meta={category} action={kind === "all" && (
        <Button size="sm" variant="plain" onClick={() => navigateTo(`${projectPath}/events?filter=overdue`)}>
          查看逾期<IconChevronRight />
        </Button>
      )}>
        <Stack gap="md">
          <KeyValue columns={1} items={[
            { label: "72 小时内到期", value: `${formatNumber(risk.soon)} 项` },
            { label: "近 30 天平均闭环时长", value: risk.averageDays === null ? "—" : `${formatNumber(risk.averageDays, { decimals: 1 })} 天` },
            { label: "反复整改（未闭环且复查未过 ≥ 2 次）", value: `${formatNumber(risk.repeated)} 项` },
          ]} />
          {intervals.map(({ label, value, tone }) => (
            <Progress key={label} label={label} valueText={`${formatNumber(value)} 项`}
              value={risk.overdue ? value / risk.overdue * 100 : 0} tone={tone} />
          ))}
        </Stack>
      </Panel>
    </Grid>
  )
}

function HazardPanel({ hazards, projectId, permissions, width }: AnalysisProps & { hazards: Hazard[] }) {
  const [selected, setSelected] = useState<string>()
  const [page, setPage] = useState(1)
  const current = Math.min(page, Math.ceil(hazards.length / 5) || 1)
  const active = hazards.filter((item) => item.status === 1).length
  const finished = hazards.filter((item) => item.status === 2).length
  const compact = width < 720
  return (
    <Panel title="危大工程管控完成情况" action={
      <Button size="sm" variant="plain" onClick={() => navigateTo(`/projects/${projectId}/hazards`)}>
        查看工程<IconChevronRight />
      </Button>
    }>
      {hazards.length === 0 ? <Empty size="sm" title="暂无未销项的危大工程" /> : (
        <Stack gap="md">
          <Stack direction="row" gap="lg" wrap>
            <StatusDot tone="blue">进行中 {active}</StatusDot>
            <StatusDot tone="amber">已完成待销项 {finished}</StatusDot>
            <StatusDot>未进行 {hazards.length - active - finished}</StatusDot>
          </Stack>
          <List label="危大工程管控清单" columns={compact ? "minmax(0, 1fr) auto" : "minmax(0, 1fr) 20% minmax(0, 1.4fr) auto"}>
            {hazards.slice((current - 1) * 5, current * 5).map((item) => {
              const done = item.total - item.missing.length
              const progress = <Progress ariaLabel={`${item.part} 已满足 ${done} 项`} label="已满足"
                value={done / item.total * 100} valueText={`${done} / ${item.total}`} />
              const missing = item.missing.length === 0 ? <Tag tone="green">已满足销项条件</Tag> : (
                <Stack gap="xs" direction="row" wrap>
                  <Tag tone="amber">缺 {item.missing.length} 项</Tag>
                  <span className="ly-footnote wrap-anywhere">{item.missing[0]}{item.missing.length > 1 && "等"}</span>
                </Stack>
              )
              return (
                <ListRow key={item.id} onClick={() => setSelected(item.id)}>
                  <Stack role="cell" gap="xs">
                    <span className="ly-headline wrap-anywhere">{item.part}</span>
                    <span className="ly-footnote text-muted-foreground wrap-anywhere">
                      {["未进行", "进行中", "待销项"][item.status]} · {item.content}
                    </span>
                    {compact && progress}
                    {compact && missing}
                  </Stack>
                  {!compact && <div role="cell">{progress}</div>}
                  {!compact && <div role="cell">{missing}</div>}
                  <div role="cell"><ChevronRight size={14} strokeWidth={1.6} aria-hidden /></div>
                </ListRow>
              )
            })}
          </List>
          {hazards.length > 5 && <Pagination page={current} pageSize={5} total={hazards.length} onChange={setPage} />}
          {selected && (
            <Suspense fallback={<Loader size="sm" label="正在加载危大工程跟踪" />}>
              <HazardWorkflowDialog readOnly id={selected} projectId={projectId} permissions={permissions}
                onClose={() => setSelected(undefined)} onSaved={() => setSelected(undefined)} />
            </Suspense>
          )}
        </Stack>
      )}
    </Panel>
  )
}

const periods = [
  { label: "今日", value: "day" },
  { label: "本周", value: "week" },
  { label: "本月", value: "month" },
]
const metrics = [
  { key: "total", label: "全部记录" },
  { key: "returned", label: "其中退回" },
  { key: "inspections", label: "巡视" },
  { key: "stations", label: "旁站" },
  { key: "acceptances", label: "验收" },
  { key: "samples", label: "见证取样" },
  { key: "other", label: "其他" },
] as const
type Member = { id: string; name: string } & Record<Exclude<typeof metrics[number]["key"], "other">, number>
interface PersonalRecords {
  total: number
  items: { record: string; day: string; label: string; summary: string; status: DailyRecordStatus }[]
}

function MemberSheet({ path, version, title, onClose }: {
  path: string
  version: number
  title: string
  onClose: () => void
}) {
  const [page, setPage] = useState(1)
  return (
    <Sheet open size="xl" showClose title={title} onClose={onClose}>
      <AnalysisData<PersonalRecords> path={`${path}&page=${page}`} version={version}>
        {({ total, items }) => (
          <Stack gap="lg">
            {items.length === 0 ? <Empty size="sm" title="暂无已填报记录" /> : (
              <List label="个人每日记录" columns="minmax(0, 1fr) auto">
                {items.map((item) => (
                  <ListRow key={item.record}>
                    <div role="cell" className="wrap-anywhere">
                      <div className="ly-headline">{item.label}</div>
                      <div className="ly-footnote text-muted-foreground">{item.summary || "—"}</div>
                    </div>
                    <div role="cell" className="ly-r">
                      <StatusDot tone={item.status === "returned" ? "amber" : item.status === "approved" ? "green" : "blue"}>
                        {recordStatusLabel(item.status)}
                      </StatusDot>
                      <div className="ly-num ly-footnote">{item.day}</div>
                    </div>
                  </ListRow>
                ))}
              </List>
            )}
            {total > 10 && <Pagination page={page} pageSize={10} total={total} onChange={setPage} />}
          </Stack>
        )}
      </AnalysisData>
    </Sheet>
  )
}

function StaffPanel({ path, version, width }: { path: string; version: number; width: number }) {
  const [period, setPeriod] = useState("week")
  const [selected, setSelected] = useState<string>()
  const [page, setPage] = useState(1)
  const url = `${path}&period=${period}`
  const compact = width < 736
  const changePeriod = (value: string) => {
    setPeriod(value)
    setPage(1)
    setSelected(undefined)
  }
  return (
    <Panel title="人员履职" action={width < 350
      ? <Select label="履职周期" options={periods} value={period} onChange={changePeriod} />
      : <Segmented size="sm" label="履职周期" items={periods} value={period} onChange={changePeriod} />}>
      <AnalysisData<Member[]> path={url} version={version}>
        {(members) => {
          const current = Math.min(page, Math.ceil(members.length / 8) || 1)
          const member = members.find((item) => item.id === selected)
          if (!members.length) return <Empty size="sm" title="暂无在岗监理人员" />
          return (
            <Stack gap="md">
              <List label="监理人员履职统计" columns={compact ? "minmax(0, 1fr) auto" : "minmax(0, 1.5fr) repeat(7, 1fr) auto"}>
                {!compact && <ListHead columns={[
                  { key: "name", label: "填报人" },
                  ...metrics.map(({ key, label }) => ({ key, label, align: "end" as const })),
                  { key: "detail", label: "" },
                ]} />}
                {members.slice((current - 1) * 8, current * 8).map((item) => ({
                  ...item, other: item.total - item.inspections - item.stations - item.acceptances - item.samples,
                })).map((item) => (
                  <ListRow key={item.id} onClick={item.total > 0 ? () => setSelected(item.id) : undefined}>
                    <div role="cell" className="wrap-anywhere">
                      <span className="ly-headline">{item.name}</span>
                      {compact && <KeyValue columns={2} items={metrics.map(({ label, key }) =>
                        ({ label, value: formatNumber(item[key]) }))} />}
                    </div>
                    {!compact && metrics.map(({ key }) => (
                      <div role="cell" className="ly-num ly-r" key={key}>
                        {key === "returned" && item.returned
                          ? <Tag tone="amber">{formatNumber(item.returned)}</Tag> : formatNumber(item[key])}
                      </div>
                    ))}
                    <div role="cell">{item.total > 0 && <ChevronRight size={14} strokeWidth={1.6} aria-hidden />}</div>
                  </ListRow>
                ))}
              </List>
              {members.length > 8 && <Pagination page={current} pageSize={8} total={members.length} onChange={setPage} />}
              {member && <MemberSheet path={`${url}&member=${member.id}`} version={version}
                title={`${member.name} · ${periods.find((item) => item.value === period)?.label}每日记录`}
                onClose={() => setSelected(undefined)} />}
            </Stack>
          )
        }}
      </AnalysisData>
    </Panel>
  )
}

interface Expiry {
  kind: "person" | "equipment"
  id: string
  name: string
  detail: string | null
  deadline: string
  days: number
}

function ExpiryPanel({ items, width, projectPath }: { items: Expiry[]; width: number; projectPath: string }) {
  const [range, setRange] = useState("all")
  const [page, setPage] = useState(1)
  const ranges = [
    { value: "all", label: "全部", match: () => true },
    { value: "late", label: "已过期", match: (item: Expiry) => item.days < 0 },
    { value: "soon", label: "0–7 天", match: (item: Expiry) => item.days >= 0 && item.days <= 7 },
    { value: "later", label: "8–30 天", match: (item: Expiry) => item.days > 7 },
  ]
  const filters = ranges.map(({ value, label, match }) => ({ value, label, count: items.filter(match).length }))
  const rows = items.filter(ranges.find((item) => item.value === range)!.match)
  const current = Math.min(page, Math.ceil(rows.length / 8) || 1)
  const compact = width < 610
  const change = (value: string) => {
    setRange(value)
    setPage(1)
  }

  return (
    <Panel title="人员证书及设备年检到期预警" className="h-full">
      <Stack gap="md">
        <Stack direction="row" justify="between" gap="sm" wrap>
          {width < 440
            ? <Select label="到期范围" options={filters.map((item) => ({
                value: item.value, label: `${item.label}（${item.count}）`,
              }))} value={range} onChange={change} />
            : <Segmented size="sm" label="到期范围" items={filters} value={range} onChange={change} />}
          <Stack direction="row" gap="sm" wrap>
            <Button size="sm" variant="plain" onClick={() => navigateTo(`${projectPath}/ledger?code=contractor_personnel`)}>人员台账</Button>
            <Button size="sm" variant="plain" onClick={() => navigateTo(`${projectPath}/ledger?code=equipment`)}>设备台账</Button>
          </Stack>
        </Stack>
        {!rows.length ? <Empty size="sm" title={range === "all" ? "暂无过期或近 30 天到期的记录" : "该时段暂无到期记录"} /> : (
          <List label="到期预警明细" columns={compact ? "minmax(0, 1fr) auto" : "1.2fr 1fr 1fr 1.4fr 1fr"}>
            {!compact && <ListHead columns={[
              { key: "name", label: "人员 / 设备" }, { key: "status", label: "到期状态", align: "end" },
              { key: "deadline", label: "到期日期", align: "end" },
              { key: "detail", label: "证书 / 使用部位" }, { key: "type", label: "类别" },
            ]} />}
            {rows.slice((current - 1) * 8, current * 8).map((item) => {
              const type = item.kind === "person" ? "人员证书" : "设备年检"
              const status = item.days < 0 ? `已过期 ${-item.days} 天` : item.days === 0 ? "今日到期" : `剩余 ${item.days} 天`
              return (
                <ListRow key={`${item.kind}-${item.id}`}>
                  <div role="cell" className="wrap-anywhere">
                    <span className="ly-headline">{item.name || "—"}</span>
                    {compact && <div className="ly-footnote text-muted-foreground">{type} · {item.detail || "—"}</div>}
                  </div>
                  <div role="cell" className="ly-r">
                    <StatusDot tone={item.days < 0 ? "red" : item.days <= 7 ? "amber" : "blue"}>{status}</StatusDot>
                    {compact && <div className="ly-footnote ly-num">{item.deadline}</div>}
                  </div>
                  {!compact && <div role="cell" className="ly-r ly-num">{item.deadline}</div>}
                  {!compact && <div role="cell" className="wrap-anywhere">{item.detail || "—"}</div>}
                  {!compact && <div role="cell">{type}</div>}
                </ListRow>
              )
            })}
          </List>
        )}
        {rows.length > 8 && <Pagination page={current} pageSize={8} total={rows.length} onChange={setPage} />}
      </Stack>
    </Panel>
  )
}

export default function ProjectAnalysis(props: AnalysisProps & { loading: ReactNode }) {
  const { group, projectId, version, width } = props
  const projectPath = `/projects/${encodeURIComponent(projectId)}`
  const path = `${projectPath}/home/analysis?group=${group}`
  if (group === "staff") return <StaffPanel path={path} version={version} width={width} />
  if (group === "expiry") return (
    <AnalysisData<Expiry[]> path={path} version={version} loading={props.loading}>
      {(items) => <ExpiryPanel items={items} width={width} projectPath={projectPath} />}
    </AnalysisData>
  )
  return (
    <AnalysisData<Quality> path={path} version={version} loading={props.loading}>
      {({ today, risks, hazards }) => (
        <Stack gap="md">
          {risks && <EventPanels today={today} risks={risks} width={width} projectPath={projectPath} />}
          {hazards && <HazardPanel {...props} hazards={hazards} />}
        </Stack>
      )}
    </AnalysisData>
  )
}
