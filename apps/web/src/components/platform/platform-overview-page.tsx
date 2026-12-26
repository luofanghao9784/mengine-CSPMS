import { useEffect, useRef, useState } from "react"
import {
  Cell, CellGroup, Empty, Greeting, Grid, IconButton, LineChart, List, ListHead, ListRow,
  KeyValue, Page, Panel, Select, Stack, Stat, TodoList, formatMoney, formatNumber, formatPercent, type TodoItem,
} from "@lanyun/ui"
import { Building2, CalendarClock, FolderKanban, HandCoins, RefreshCw } from "lucide-react"

import { Pagination } from "@/components/business/pagination"
import { DashboardLoading } from "@/components/business/skeletons"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { clampListPage } from "@/components/list"
import { navigateTo } from "@/components/shell/shell-state"
import { apiRequest } from "@/lib/api/client"
import { ActivityPeriod, WorkTag, type Work } from "./platform-customer-activity"
import { PlatformStatsError } from "./platform-stats-shared"

interface Customer {
  id: string
  name: string
  serving: number
  recent: number
  participants: number
  available: number
  work: Work | null
  latest: string | null
  remaining: string | null
  overdue: string
}

interface Deadline {
  responsible: string | null
  id: string
  name: string
  deadline: string
  reviewOn: string | null
  projectId: string | null
  projectName: string | null
}

interface Tasks {
  taskOnly?: boolean
  asOf: string
  incidents?: number
  overdue?: number
  chase?: number
  brokenDue?: number
  dueToday?: number
  review?: number
  missing?: number
  unchecked?: number
  pending?: number
  receiptDue?: number
}

interface Overview extends Tasks {
  deadlines: Deadline[]
  renewals: number
  retention?: number
  activityOnly?: boolean
  page: number
  pageSize: number
  companies: number
  projects: number
  overdueAmount: string
  trend: { month: string; approved: string; net: string }[]
  customerTotal: number
  usage: {
    active: number
    users: number
    projects: number
    new: number
    activated: number
    unactivated: number
    late: number
    lateCallbacks: number
    callback: number
    risk: number
    open: number
    review: number
  }
  customers: Customer[]
}

const accounts = "/platform/company/accounts?state=active"
const prices = "/platform/home/prices"

const views = [
  { value: "all", label: "全部客户" }, { value: "mine", label: "我负责的" },
  { value: "active", label: "活跃客户" },
  { value: "unassigned", label: "未分配" }, { value: "risk", label: "高风险" },
  { value: "watch", label: "需关注" }, { value: "technical", label: "运维处理中" },
  { value: "callback", label: "待回访" }, { value: "open", label: "待跟进" },
  { value: "review", label: "待复核" }, { value: "scheduled", label: "跟进中" },
  { value: "unactivated", label: "未激活" }, { value: "closed", label: "已办结" },
  { value: "renewals", label: "待续期跟进" }, { value: "appointments", label: "已预约续期复核" },
  { value: "retention", label: "资料保管到期" },
]

function openCustomer(href: string) {
  window.history.replaceState({ ...window.history.state, returnToUsage: true }, "")
  navigateTo(href)
  window.history.replaceState({ ...window.history.state, fromOverview: true }, "")
}

function DeadlineList({ rows, today, compact, retention }: {
  rows: Deadline[]; today: string; compact: boolean; retention: boolean
}) {
  if (!rows.length) return <Empty title="暂无到期事项" />
  const href = (row: Deadline) => `/platform/company/accounts/${row.id}?${row.projectId ? "retention=" + row.projectId : "renewal=1"}`
  function timing(row: Deadline) {
    const days = (Date.parse(row.deadline) - Date.parse(today)) / 86400000
    const text = days < 0 ? `已过期 ${-days} 天` : days === 0 ? "今天到期" : `${days} 天后到期`
    return <span className={days <= 0 ? "text-destructive" : days <= 7 ? "ly-body-strong" : "text-muted-foreground"}>{text}</span>
  }
  function review(row: Deadline) {
    const owner = row.responsible ?? "未分配"
    if (!row.reviewOn) return owner + " · 待跟进"
    if (row.reviewOn === today) return owner + " · 今天复核"
    return owner + " · " + row.reviewOn + (row.reviewOn < today ? " 复核逾期" : " 复核")
  }
  if (compact) return (
    <CellGroup>
      {rows.map((row) => (
        <Cell key={row.projectId ?? row.id} title={row.projectName ?? row.name}
          value={timing(row)} onClick={() => openCustomer(href(row))} />
      ))}
    </CellGroup>
  )
  return (
    <List label={retention ? "资料保管到期" : "续期跟进"} columns="minmax(0,2fr) minmax(0,1.5fr) 1fr 1fr">
      <ListHead columns={[
        { key: "name", label: "监理公司" },
        { key: "subject", label: retention ? "项目" : "跟进安排" },
        { key: "date", label: retention ? "保管至" : "服务至", align: "end" },
        { key: "time", label: "期限", align: "end" },
      ]} />
      {rows.map((row) => (
        <ListRow key={row.projectId ?? row.id} className="cursor-pointer" onClick={(event) => {
          if (!(event.target as Element).closest("a")) openCustomer(href(row))
        }}>
          <a href={href(row)} className="truncate font-medium hover:text-primary" title={row.name} onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            openCustomer(href(row))
          }}>{row.name}</a>
          <span className="truncate" title={row.projectName ?? undefined}>{row.projectName ?? review(row)}</span>
          <span className="ly-r ly-num">{row.deadline}</span>
          <span className="ly-r">{timing(row)}</span>
        </ListRow>
      ))}
    </List>
  )
}

function CustomerSummary({ rows, compact, period, activityOnly }: {
  rows: Customer[]; compact: boolean; period: string; activityOnly?: boolean
}) {
  if (!rows.length) return <Empty title="暂无符合条件的客户" />
  const href = (row: Customer) => `/platform/company/accounts/${row.id}?tab=activity&period=${period}`
  function open(row: Customer) {
    openCustomer(href(row))
  }
  if (compact) {
    return (
      <CellGroup>
        {rows.map((row) => (
          <Cell key={row.id} title={row.name} onClick={() => open(row)} value={<WorkTag work={row.work} />} />
        ))}
      </CellGroup>
    )
  }
  return (
    <List label="客户使用情况" columns={activityOnly ? "minmax(0,2fr) 1fr 1fr 1fr" : "minmax(0,2.2fr) 1fr 1fr 1fr 1fr 1fr"} minWidth={activityOnly ? 580 : 790}>
      <ListHead columns={[
        { key: "name", label: "监理公司" },
        { key: "users", label: "活跃 / 可用账号", align: "end" },
        { key: "recent", label: "活跃 / 在服项目", align: "end" },
        { key: "latest", label: "最近业务", align: "end" },
        ...(activityOnly ? [] : [
          { key: "remaining", label: "未收金额", align: "end" as const },
          { key: "overdue", label: "逾期金额", align: "end" as const },
        ]),
      ]} />
      {rows.map((row) => (
        <ListRow key={row.id} className="cursor-pointer" onClick={() => open(row)}>
          <Stack direction="row" gap="sm" className="min-w-0 items-center">
            <a className="truncate font-medium hover:text-primary" href={href(row)} title={row.name}
              onClick={(event) => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                open(row)
              }}>{row.name}</a>
            <WorkTag work={row.work} />
          </Stack>
          <span className="ly-num ly-r">{row.participants} / {row.available}</span>
          <span className="ly-num ly-r">{row.recent} / {row.serving}</span>
          <span className="ly-num ly-r">{row.latest ?? "—"}</span>
          {!activityOnly && <span className="ly-num ly-r">{formatMoney(row.remaining, { unit: "auto" })}</span>}
          {!activityOnly && <span className="ly-num ly-r">{Number(row.overdue) > 0
            ? <strong className="text-destructive">{formatMoney(row.overdue, { unit: "auto" })}</strong> : "—"}</span>}
        </ListRow>
      ))}
    </List>
  )
}

function chartAmount(value: number) {
  if (Math.abs(value) >= 10_000) return formatMoney(value, { unit: "wan", decimals: value % 10_000 === 0 ? 0 : 2 })
  return formatMoney(value, { decimals: Number.isInteger(value) ? 0 : 2 })
}

function roleTasks(data: Tasks): TodoItem[] {
  const items: TodoItem[] = [
    { title: "运行异常", count: data.incidents ?? 0, tone: "red", onClick: () => navigateTo("/platform/system") },
    { title: "待催收项目", count: data.chase ?? 0, tone: data.brokenDue || data.overdue ? "red" : "amber",
      due: data.brokenDue ? `承诺逾期 ${data.brokenDue} 个` : null, onClick: () => navigateTo(prices + "?collection=chase") },
    { title: "今日到期应收", count: data.dueToday ?? 0, tone: "blue", onClick: () => navigateTo(prices + "?collection=today") },
    { title: "待核价项目", count: data.review ?? 0, tone: "amber", onClick: () => navigateTo(prices + "?billing=review") },
    { title: "未登记实收", count: data.missing ?? 0, tone: "blue", onClick: () => navigateTo(prices + "?billing=missing") },
    { title: "待对账项目", count: data.unchecked ?? 0, tone: "blue", onClick: () => navigateTo(prices + "?collection=unchecked") },
    { title: "待回执文件", count: data.pending ?? 0, tone: data.receiptDue ? "red" : "neutral",
      due: data.receiptDue ? `${data.receiptDue} 份待跟进` : null, onClick: () => navigateTo("/platform/knowledge?view=pending") },
  ]
  return items.filter((item) => item.count)
}

function OverviewContent({ data, period, view, onPeriod, onView, onPageChange }: {
  data: Overview
  period: string
  view: string
  onPeriod: (value: string) => void
  onView: (value: string) => void
  onPageChange: (page: number) => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const { usage } = data
  useEffect(() => {
    if (window.history.state?.returnToUsage) {
      panel.current?.scrollIntoView?.({ block: "start" })
      window.history.replaceState({ ...window.history.state, returnToUsage: false }, "")
    }
  }, [data])
  function showCustomers(next: string) {
    onView(next)
    panel.current?.scrollIntoView?.({ block: "start" })
  }
  const compact = useCompactDetail(true, 1100)
  const phone = useCompactDetail(true, 480)
  const narrow = useCompactDetail(true, 365)
  function amount(value: string) {
    const text = formatMoney(value, { unit: "auto" })
    if (!phone && text.length <= 11) return text
    const size = narrow ? "ly-body-strong" : "ly-title"
    return <span className={`min-w-0 break-all ${size}`}>{text}</span>
  }
  const { trend = [], asOf } = data
  const month = trend[trend.length - 1]!
  const approvals = trend.map((point) => Number(point.approved))
  const receipts = trend.map((point) => Number(point.net))
  const minimum = Math.min(0, ...approvals, ...receipts)
  const deadlines = ["renewals", "appointments", "retention"].includes(view)
  const tasks: TodoItem[] = [
    { title: "客户回访", count: usage.callback, tone: usage.lateCallbacks ? "red" : "blue",
      due: usage.lateCallbacks ? `逾期 ${usage.lateCallbacks} 家` : null, onClick: () => showCustomers("callback") },
    { title: "到期复核", count: usage.review, tone: usage.late ? "red" : "amber",
      due: usage.late ? `逾期 ${usage.late} 家` : null, onClick: () => showCustomers("review") },
    { title: "待跟进客户", count: usage.open, tone: "blue", onClick: () => showCustomers("open") },
    { title: "服务续期跟进", count: data.renewals, tone: "amber", onClick: () => showCustomers("renewals") },
    { title: "资料保管到期", count: data.retention ?? 0, tone: "amber", onClick: () => showCustomers("retention") },
    ...roleTasks(data),
  ]
  const pending = tasks.filter((task) => task.count)

  return (
    <Stack gap="lg">
      {data.activityOnly ? (
        <Grid columns={compact ? 2 : 4}>
          <Stat label="启用客户" value={data.companies} unit="家" onClick={() => showCustomers("all")} />
          <Stat label="未激活" value={usage.unactivated} unit="家" onClick={() => showCustomers("unactivated")} />
          <Stat label="高风险" value={usage.risk} unit="家" onClick={() => showCustomers("risk")} />
          <Stat label="活跃客户" value={usage.active} unit="家" onClick={() => showCustomers("active")} />
        </Grid>
      ) : <>
      <Grid columns={compact ? 2 : 4}>
        <Stat label="启用客户" value={formatNumber(data.companies)} unit="家" icon={!phone && <Building2 />}
          onClick={() => navigateTo(accounts)} />
        <Stat label="在服项目" value={formatNumber(data.projects)} unit="个" icon={!phone && <FolderKanban />}
          onClick={() => navigateTo(prices + "?status=serving")} />
        <Stat label="本月净收款" value={amount(month.net)} icon={!phone && <HandCoins />}
          onClick={() => navigateTo(`${prices}?view=history&from=${month.month}-01&to=${asOf.slice(0, 10)}`)} />
        <Stat label="逾期未收" value={amount(data.overdueAmount)} icon={!phone && <CalendarClock />}
          tone={data.overdue ? "red" : "neutral"} onClick={() => navigateTo(prices + "?collection=overdue")} />
      </Grid>
      <Grid columns={compact ? 1 : "minmax(0, 2fr) minmax(0, 1fr)"} gap="lg">
        <Panel title="经营趋势" meta="近6个月">
          {approvals.some(Boolean) || receipts.some(Boolean) ? (
            <div className="pl-3">
              <LineChart label="近六个月核准金额变动与净收款" labels={trend.map((point) => Number(point.month.slice(5)) + "月")}
                series={[{ name: "核准净增", values: approvals, tone: "blue" }, { name: "净收款", values: receipts, tone: "green" }]}
                min={minimum} format={chartAmount} />
            </div>
          ) : <Empty title="近6个月暂无金额变动" />}
        </Panel>
        <Panel title="待处理">
          <TodoList items={pending} empty="暂无待处理事项" />
        </Panel>
      </Grid>
      </>}
      {data.activityOnly && pending.length > 0 && <Panel title="待处理"><TodoList items={pending} /></Panel>}
      <div ref={panel}>
        <Panel title={deadlines ? "服务期限" : "客户使用情况"} action={!deadlines && <ActivityPeriod value={period} onChange={onPeriod} />}>
          <Stack gap="md">
            {!deadlines && <KeyValue columns={compact ? 2 : 4} items={[
              { label: "活跃客户", value: `${usage.active} / ${data.companies}家` },
              { label: "活跃人数", value: `${formatNumber(usage.users)}人` },
              { label: "在服项目使用率", value: data.projects
                ? `${formatPercent(usage.projects / data.projects)}（${usage.projects}/${data.projects}）` : "—" },
              { label: "新客激活率", value: usage.new
                ? `${formatPercent(usage.activated / usage.new)}（${usage.activated}/${usage.new}）` : "—" },
            ]} />}
            <Stack direction="row" gap="sm">
              <Select value={view} options={data.activityOnly ? views.filter((item) => item.value !== "retention") : views}
                label="客户范围" onChange={onView} />
              <span className="ly-footnote text-muted-foreground">{data.customerTotal} {view === "retention" ? "个项目" : "家"}</span>
            </Stack>
            {deadlines
              ? <DeadlineList rows={data.deadlines} today={asOf.slice(0, 10)} compact={compact} retention={view === "retention"} />
              : <CustomerSummary rows={data.customers} compact={compact} period={period} activityOnly={data.activityOnly} />}
            {data.customerTotal > data.pageSize && (
              <Pagination total={data.customerTotal} pageSize={data.pageSize} page={data.page} onPageChange={onPageChange} />
            )}
          </Stack>
        </Panel>
      </div>
    </Stack>
  )
}

export function PlatformOverviewPage() {
  const [data, setData] = useState<Overview & { view: string; period: string }>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(() => {
    const saved = window.history.state?.customerPage
    return Number.isSafeInteger(saved) && saved > 0 ? saved : 1
  })
  const [view, setView] = useState<string>(() => window.history.state?.usageView ?? "all")
  const [period, setPeriod] = useState<string>(() => window.history.state?.usagePeriod ?? "7")
  const [version, setVersion] = useState(0)
  const refresh = () => setVersion((current) => current + 1)

  useEffect(() => {
    const syncAlerts = (event: Event) => {
      const count = (event as CustomEvent<number>).detail
      setData((current) => current?.incidents != null && current.incidents !== count
        ? { ...current, incidents: count }
        : current)
    }
    window.addEventListener("platform-alerts-updated", syncAlerts)
    return () => window.removeEventListener("platform-alerts-updated", syncAlerts)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError("")
    void apiRequest<Overview>(`/platform/home/overview?page=${page}&period=${period}&view=${view}`, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      setLoading(false)
      if (!result.ok || (!result.data.taskOnly && !result.data.activityOnly && !result.data.trend?.length)) {
        setData(undefined)
        setError(result.ok ? "未能读取平台概览" : result.error.message)
        return
      }
      const currentPage = result.data.taskOnly ? page : clampListPage(page, result.data.customerTotal, result.data.pageSize)
      if (page !== currentPage) {
        setPage(currentPage)
        return
      }
      window.history.replaceState({ ...window.history.state, customerPage: page, usagePeriod: period, usageView: view }, "")
      setData({ ...result.data, view, period })
    })
    return () => controller.abort()
  }, [page, version, view, period])

  return (
    <Page bg="paper" width="full" layout="flow" scene="architecture">
      <h2 className="sr-only">平台概览</h2>
      {error ? <PlatformStatsError message={error} onRetry={refresh} /> : !data ? (
        <DashboardLoading title="平台概览" />
      ) : (
        <Stack gap="lg">
          <Greeting title={data.asOf.slice(0, 10)} asOf={data.asOf.slice(11) + " 更新"}
            actions={<IconButton label="刷新概览" disabled={loading} onClick={refresh}><RefreshCw size={16} /></IconButton>} />
          {data.taskOnly ? (
            <Panel title="待处理"><TodoList items={roleTasks(data)} empty="暂无待处理事项" /></Panel>
          ) : <OverviewContent data={data} period={data.period} view={data.view} onPageChange={setPage}
            onPeriod={(next) => { setPeriod(next); setPage(1) }}
            onView={(next) => { setView(next); setPage(1) }} />}
        </Stack>
      )}
    </Page>
  )
}
