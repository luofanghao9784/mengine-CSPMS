import { useEffect, useRef, useState } from "react"
import {
  Button, Cell, CellGroup, Empty, KeyValue, List, ListHead, ListRow, Page, PageHeader,
  Section, Segmented, Stack, Tag, Timeline, formatDate, formatMoney,
} from "@lanyun/ui"

import { ActionMenu } from "@/components/business/action-menu"
import { SuccessFeedback } from "@/components/business/success-feedback"
import { Pagination } from "@/components/business/pagination"
import { DashboardLoading } from "@/components/business/skeletons"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { ProjectFeeDialog } from "@/components/company/project-fee-dialog"
import { clampListPage } from "@/components/list"
import { navigateTo } from "@/components/shell/shell-state"
import { apiRequest } from "@/lib/api/client"
import type { PlatformPriceProject, PlatformPriceTotals } from "@/lib/api/platform-home-stats"
import { PLATFORM_STATUS_LABELS, type PlatformProjectStatus } from "./platform-project-approvals-page"
import { ActivityReport, causes, healthLabels, signals, WorkTag, type CustomerActivity } from "./platform-customer-activity"
import { ServiceDialog, type ServiceAction } from "./platform-service-dialog"
import { PlatformStatsError } from "./platform-stats-shared"
import { CUSTOMER_STAGES, type CustomerStage, type PlatformTenantRow } from "./platform-tenant-accounts-api"

const actions = {
  assign: "分配负责人", handover: "移交跟进",
  verified: "回访确认恢复", returned: "回访未恢复，退回运维", rebooked: "另约回访",
  scheduled: "记录跟进", resolved: "复核解决", confirmed: "核实正常",
  takeover: "授权接管主管理员", renewal_review: "预约续期复核",
  open: "开通公司", edit: "修改公司资料", transfer: "交接主管理员",
  activate: "启用公司", deactivate: "停用公司", renew: "登记服务期限",
  terminate: "终止合作", restore: "恢复合作", retain: "登记资料保管", release: "结束资料保管",
}

type ServiceEvent = {
  action: keyof typeof actions
  cause: keyof typeof causes | null
  signals: CustomerActivity["signals"] | null
  actor: string | null
  projectName: string | null
  reason: string | null
  untilDate: string | null
  at: string
}

export type ServiceProject = PlatformPriceProject & {
  status: PlatformProjectStatus
  reviewVersion: string
  startedAt: string | null
  closedAt: string | null
  retainUntil: string | null
  retentionDeadline: string | null
  latest: string | null
  participants: number
  unsettled: boolean
}

export type CustomerDetail = {
  activityOnly?: boolean
  activity: CustomerActivity
  tenant: PlatformTenantRow
  info: {
    owner: string | null
    ownerPhoneMasked: string
    ownerState: "unavailable" | "password" | "ready"
    stage: CustomerStage
    serviceUntil: string | null
    renewalDue: boolean
    renewalReviewOn: string | null
    renewalNote: string | null
    endedAt: string | null
    version: string
    today: string
  }
  people: { staff: number; external: number; available: number }
  usage: { first: string | null; latest: string | null; recent: number; participants: number }
  fees: Pick<PlatformPriceTotals, "totalCost" | "totalAllCost" | "remaining" | "overdueAmount" | "review" | "missing">
  exitObstacle: string | null
  exitProjectPage: number | null
  exitFeeProject: Pick<ServiceProject, "id" | "name"> | null
  page: number
  pageSize: number
  projects: ServiceProject[]
  history: { total: number; items: ServiceEvent[] }
}

type Props = {
  id: string
  reloadKey: number
  onEdit: (row: PlatformTenantRow) => void
  onOwner: (row: PlatformTenantRow) => void
  onToggle: (row: PlatformTenantRow) => void
  onReload: () => void
  error?: string
}

function serviceStatus(row: ServiceProject, info: CustomerDetail["info"]) {
  if (info.endedAt) return "服务结束"
  if (row.status === "closed") {
    if (row.retentionDeadline && !row.retainUntil) return "保管已到期"
    if (row.retainUntil) return "资料保管"
    return row.unsettled ? "待结算" : "服务结束"
  }
  if (!row.tenantActive) return "已暂停"
  if (row.status === "closing") return "待结算"
  return row.status === "in_progress" ? "服务中" : "未开通"
}

function ProjectServices({ detail, compact, onChange, onBilling }: {
  detail: CustomerDetail
  compact: boolean
  onChange: (change: ServiceAction) => void
  onBilling: (project: ServiceProject) => void
}) {
  const { projects, info, tenant } = detail
  if (!projects.length) return <Empty title="暂无项目" />
  function controls(row: ServiceProject) {
    const retain = !info.endedAt && row.status === "closed" && (tenant.isActive || row.retentionDeadline)
    return (
      <ActionMenu label="项目服务操作">
        <Button size="sm" variant="plain" onClick={() => onBilling(row)}>
          {row.priceReviewRequired ? "核价" : row.canSettle && !tenant.isActive ? "办理结算" : "收费详情"}
        </Button>
        {retain && <Button size="sm" variant="plain" onClick={() => onChange({ action: "retain", project: row })}>
          {row.retentionDeadline ? "办理保管" : "资料保管"}
        </Button>}
      </ActionMenu>
    )
  }

  if (compact) {
    return (
      <CellGroup>
        {projects.map((row) => (
          <Cell key={row.id} title={row.name} actions={controls(row)}
            value={serviceStatus(row, info)} onClick={() => onBilling(row)} />
        ))}
      </CellGroup>
    )
  }
  return (
    <List label="项目服务" columns="minmax(0, 2fr) 1.25fr 1fr 1fr 1fr 1fr 0.8fr" minWidth={820}>
      <ListHead columns={[
        { key: "name", label: "项目名称" },
        { key: "service", label: "服务状态" },
        { key: "usage", label: "参与人数", align: "end" },
        { key: "approved", label: "核准价", align: "end" },
        { key: "paid", label: "累计实收", align: "end" },
        { key: "unpaid", label: "未收", align: "end" },
        { key: "action", label: "操作", align: "end" },
      ]} />
      {projects.map((row) => (
        <ListRow key={row.id} className="cursor-pointer" onClick={(event) => {
          if (event.currentTarget.contains(event.target as Node) && !(event.target as Element).closest("button, a")) onBilling(row)
        }}>
          <span className="truncate ly-body-strong" title={`${row.name} · ${PLATFORM_STATUS_LABELS[row.status]}`}>{row.name}</span>
          <span title={row.retentionDeadline ? `保管至 ${row.retentionDeadline}` : undefined}>
            {serviceStatus(row, info)}
          </span>
          <span className="ly-r ly-num" title={detail.activity.unusedProjectIds.includes(row.id)
            ? "满7天未使用" : row.latest ? `最近业务 ${formatDate(row.latest)}` : "暂无业务"}>
            {row.participants}
          </span>
          <span className="ly-r ly-num">
            {row.priceReviewRequired && row.approvedCost == null ? "待核价" : formatMoney(row.approvedCost)}
          </span>
          <span className="ly-r ly-num">{formatMoney(row.totalFee)}</span>
          <span className="ly-r ly-num">
            {Number(row.overdueAmount) > 0 ? (
              <span className="text-destructive" title={`逾期 ${formatMoney(row.overdueAmount)}`}>{formatMoney(row.remaining)}</span>
            ) : formatMoney(row.remaining)}
          </span>
          <div className="ly-r">{controls(row)}</div>
        </ListRow>
      ))}
    </List>
  )
}

function Overview({ detail, compact, onChange, onActivity }: {
  onActivity: () => void
  detail: CustomerDetail
  compact: boolean
  onChange: (change: ServiceAction) => void
}) {
  const { tenant, info, fees, people, usage } = detail
  const columns = compact ? 2 : 4
  const expired = info.serviceUntil && info.serviceUntil < info.today && !info.endedAt
  return (
    <>
      <Section title="公司与服务" actions={tenant.isActive &&
        <Button size="sm" variant="plain" onClick={() => onChange({ action: "renew" })}>
          {info.renewalDue ? "跟进续期" : info.serviceUntil ? "登记续期" : "登记期限"}
        </Button>}>
        <KeyValue columns={columns} items={[
          { label: "联系人", value: tenant.contactName || "—" },
          { label: "联系方式", value: tenant.contactPhoneMasked || "—" },
          { label: "开通日期", value: formatDate(tenant.createdAt) },
          info.endedAt ? { label: "终止日期", value: formatDate(info.endedAt) }
            : { label: "服务至", value: expired ? <span className="text-destructive">{info.serviceUntil} 已到期</span> : info.serviceUntil },
          ...(info.renewalReviewOn ? [{ label: "续期复核", value: info.renewalReviewOn, span: columns }] : []),
          ...(info.renewalNote ? [{ label: "跟进记录", value: info.renewalNote, span: columns }] : []),
          ...(tenant.remark ? [{ label: "备注", value: tenant.remark, span: columns }] : []),
        ]} />
      </Section>
      <Section title="人员与账号" actions={<Button variant="plain" size="sm" asChild>
        <a href={`/platform/users?tenantId=${tenant.id}`}>查看员工</a>
      </Button>}>
        <KeyValue columns={columns} items={[
          { label: "主管理员", value: [info.owner, info.ownerPhoneMasked].filter(Boolean).join(" · ") || "—" },
          { label: "管理员账号", value: { unavailable: "不可用", password: "待修改密码", ready: "已启用" }[info.ownerState] },
          { label: "员工 / 外部联系人", value: `${people.staff} / ${people.external}` },
          { label: "可用账号", value: people.available },
        ]} />
      </Section>
      <Section title="项目使用" meta={<WorkTag work={detail.activity.work} />}
        actions={<Button size="sm" variant="plain" onClick={onActivity}>使用分析</Button>}>
        <KeyValue columns={columns} items={[
          { label: "客户健康度", value: healthLabels[detail.activity.health] },
          { label: "跟进负责人", value: detail.activity.responsible ?? (info.endedAt ? "—" : "未分配") },
          { label: "项目总数", value: tenant.projectCount },
          { label: "近7天记录参与", value: `${usage.recent} 个项目 · ${usage.participants} 人` },
          { label: "最早记录提交", value: formatDate(usage.first), span: columns / 2 },
          { label: "最近记录更新", value: formatDate(usage.latest, "datetime"), span: columns / 2 },
        ]} />
      </Section>
      <Section title="收费情况" actions={<Button size="sm" variant="plain" asChild>
        <a href={`/platform/home/prices?tenantId=${tenant.id}`}>查看明细</a>
      </Button>}>
        <KeyValue columns={columns} items={[
          { label: "核准合计", value: formatMoney(fees.totalCost) },
          { label: "累计实收", value: formatMoney(fees.totalAllCost) },
          { label: "未收金额", value: formatMoney(fees.remaining) },
          { label: "逾期金额", value: formatMoney(fees.overdueAmount) },
        ]} />
        {(fees.review > 0 || fees.missing > 0) && <Stack direction="row" gap="sm">
          {fees.review > 0 && <Button variant="plain" size="sm" asChild>
            <a href={`/platform/home/prices?tenantId=${tenant.id}&billing=review`}>待核价 {fees.review}</a>
          </Button>}
          {fees.missing > 0 && <Button variant="plain" size="sm" asChild>
            <a href={`/platform/home/prices?tenantId=${tenant.id}&billing=missing`}>未登记实收 {fees.missing}</a>
          </Button>}
        </Stack>}
      </Section>
    </>
  )
}

export function PlatformCustomerPage({ id, reloadKey, onEdit, onOwner, onToggle, onReload, error }: Props) {
  const initial = useRef(new URLSearchParams(window.location.search))
  const [tab, setTab] = useState(() => initial.current.get("tab") === "activity" ? "activity" : "overview")
  const phone = useCompactDetail(true, 410)
  const [page, setPage] = useState(1)
  const [historyPage, setHistoryPage] = useState(1)
  const [detail, setDetail] = useState<CustomerDetail>()
  const [loadError, setLoadError] = useState("")
  const [notice, setNotice] = useState("")
  const [change, setChange] = useState<ServiceAction>()
  const [billing, setBilling] = useState<Pick<ServiceProject, "id" | "name">>()
  const compact = useCompactDetail(true, 960)

  useEffect(() => {
    const controller = new AbortController()
    setLoadError("")
    const focus = initial.current.get("retention")
    const query = new URLSearchParams({ page: String(page), historyPage: String(historyPage) })
    if (focus) query.set("project", focus)
    void apiRequest<CustomerDetail>(`/platform/tenants/${id}/service?${query}`,
      { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (!result.ok) {
        setDetail(undefined)
        setLoadError(result.error.message)
        return
      }
      const data = result.data
      if (focus || initial.current.has("renewal")) {
        const url = new URL(window.location.href)
        url.searchParams.delete("retention")
        url.searchParams.delete("renewal")
        window.history.replaceState(window.history.state, "", url)
      }
      if (focus && !data.activityOnly) {
        initial.current.delete("retention")
        const project = data.projects.find((row) => row.id === focus)
        setTab("projects")
        setPage(data.page)
        if (project?.retentionDeadline && !data.info.endedAt) setChange({ action: "retain", project })
        setDetail(data)
        return
      }
      if (initial.current.has("renewal")) {
        initial.current.delete("renewal")
        if (data.info.renewalDue) setChange({ action: "renew" })
      }
      const current = clampListPage(page, data.tenant.projectCount, data.pageSize)
      if (page !== current) {
        setPage(current)
        return
      }
      setDetail(data)
    })
    return () => controller.abort()
  }, [id, reloadKey, page, historyPage])

  const startChange = (action: ServiceAction) => {
    setNotice("")
    setChange(action)
  }
  const back = () => {
    if (window.history.state?.fromCompanies || window.history.state?.fromOverview) window.history.back()
    else navigateTo(detail?.activityOnly ? "/platform/home/users" : "/platform/company/accounts", { replace: true })
  }
  const tenant = detail?.tenant
  const info = detail?.info
  return (
    <Page bg="paper" width="full" layout="flow" header={
      <PageHeader onBack={back} backLabel={window.history.state?.fromOverview ? "返回平台概览" : "返回监理公司"} title={<span className="whitespace-normal wrap-anywhere">{tenant?.name ?? "客户详情"}</span>}
        status={info && <Tag tone={tenant?.isActive ? "blue" : "neutral"}>{CUSTOMER_STAGES[info.stage]}</Tag>}
        actions={!detail?.activityOnly && tenant && info && (info.endedAt
          ? <Button size="sm" onClick={() => startChange({ action: "restore" })}>恢复合作</Button>
          : <ActionMenu label="公司操作">
              <Button onClick={() => onEdit(tenant)}>编辑资料</Button>
              {tenant.isActive && <Button onClick={() => onOwner(tenant)}>交接主管理员</Button>}
              <Button onClick={() => onToggle(tenant)}>{tenant.isActive ? "停用" : "启用"}</Button>
              <Button variant="danger-text" onClick={() => startChange({ action: "terminate" })}>终止合作</Button>
            </ActionMenu>)} />
    }>
      {loadError && <PlatformStatsError message={loadError} onRetry={onReload} />}
      {!detail && !loadError && <DashboardLoading />}
      {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
      {detail && (
        <Stack gap="md">
          {!detail.activityOnly && <Stack direction="row">
            <Segmented role="tabs" label="客户详情" value={tab} onChange={(next) => { setNotice(""); setTab(next) }}
              items={[
                { value: "overview", label: phone ? "概况" : "客户概况" },
                { value: "projects", label: phone ? "项目" : "项目服务" },
                { value: "activity", label: phone ? "跟进" : "使用与跟进" },
                { value: "history", label: phone ? "记录" : "服务记录" },
              ]} />
          </Stack>}
          {!detail.activityOnly && tab === "overview" && <Overview detail={detail} compact={compact} onChange={startChange} onActivity={() => setTab("activity")} />}
          {detail.activityOnly && detail.info.renewalDue && <Section title="服务期限" actions={
            <Button variant="plain" size="sm" onClick={() => startChange({ action: "renew" })}>跟进续期</Button>
          }>
            <KeyValue columns={compact ? 1 : 2} items={[
              { label: "服务至", value: detail.info.serviceUntil },
              ...(detail.info.renewalReviewOn ? [{ label: "复核日", value: detail.info.renewalReviewOn }] : []),
              ...(detail.info.renewalNote ? [{ label: "跟进记录", value: detail.info.renewalNote }] : []),
            ]} />
          </Section>}
          {(detail.activityOnly || tab === "activity") && <ActivityReport detail={detail} compact={compact} onReload={onReload}
            onSaved={(message) => {
              setNotice(message)
              setHistoryPage(1)
              onReload()
            }} />}
          {tab === "projects" && (
            <Section title="项目服务" meta={`${detail.tenant.projectCount} 个`} flush>
              <ProjectServices detail={detail} compact={compact} onBilling={(row) => { setNotice(""); setBilling(row) }} onChange={startChange} />
              {detail.tenant.projectCount > detail.pageSize && <Pagination total={detail.tenant.projectCount}
                page={page} pageSize={detail.pageSize} onPageChange={setPage} />}
            </Section>
          )}
          {(detail.activityOnly ? detail.history.total > 0 : tab === "history") && (
            <Section title={detail.activityOnly ? "服务记录" : undefined}>
              <Timeline items={detail.history.items.map((event) => ({
                time: formatDate(event.at, "datetime"),
                title: [
                  actions[event.action], event.projectName, event.cause && causes[event.cause],
                  event.signals?.map((key) => signals[key]).join("、"),
                  event.untilDate && (event.action === "returned" || event.action === "rebooked" ? `${event.untilDate} 回访`
                    : event.action === "scheduled" || event.action === "renewal_review" ? `${event.untilDate} 复核` : `至 ${event.untilDate}`),
                ].filter(Boolean).join(" · "),
                detail: <span className="whitespace-pre-wrap wrap-anywhere">{[event.actor, event.reason].filter(Boolean).join(" · ")}</span>,
              }))} />
              {detail.history.total > detail.pageSize && <Pagination total={detail.history.total}
                page={historyPage} pageSize={detail.pageSize} onPageChange={setHistoryPage} />}
            </Section>
          )}
          {notice && !change && !billing && <SuccessFeedback message={notice} />}
          {change && <ServiceDialog detail={detail} change={change}
            onViewProject={() => {
              setChange(undefined)
              setTab("projects")
              setPage(detail.exitProjectPage ?? 1)
              if (detail.exitFeeProject) setBilling(detail.exitFeeProject)
            }}
            onClose={(refresh) => { setChange(undefined); if (refresh) onReload() }}
            onSaved={(action) => {
              setNotice(`已${actions[action]}`)
              setChange(undefined)
              setHistoryPage(1)
              onReload()
            }} />}
          {billing && <ProjectFeeDialog project={billing} mode="billing" onClose={() => setBilling(undefined)}
            onSaved={(message) => { setBilling(undefined); setNotice(message); onReload() }} />}
        </Stack>
      )}
    </Page>
  )
}
