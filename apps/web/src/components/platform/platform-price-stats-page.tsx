import { DashboardLoading } from "@/components/business/skeletons"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { FilterActions } from "@/components/list/filter-actions"
import { Button as ActionButton, Grid, Loader, Page, SearchField, Segmented, Stack, Stat, StatusDot, Toolbar, formatMoney, toast } from "@lanyun/ui"
import { FilterSelect } from "@/components/list/filter-select"
import { FilterSummary } from "@/components/list/filter-summary"
import { DateRangeFilter, dateRangeLabel } from "@/components/list/date-range-filter"
import { PageHelp } from "@/components/ui/popover"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { ProjectFeeDialog, feeBalance, feeText } from "@/components/company/project-fee-dialog"
import { Button } from "@/components/ui/button"
import { ListPage, clampListPage } from "@/components/list/list-page"
import type { ListColumn, ListLoadState } from "@/components/list/types"
import {
  COLLECTION_LABELS,
  getPlatformPriceStats,
  type Collection,
  type PlatformPriceProject,
  type PlatformPriceQuery,
  type BillingState,
  type PlatformPriceStats,
} from "@/lib/api/platform-home-stats"
import type { ApiResult } from "@/lib/api/client"

import { PRICE_STATUS_LABELS, BILLING_LABELS, collectionAction, collectionColumns, companyColumns, historyColumns, PriceFilters } from "./platform-price-analysis"
import { Receivables } from "./platform-receivables"
import { formatCount } from "./platform-stats-shared"

export type PlatformPriceStatsApi = {
  getPlatformPriceStats: (query: PlatformPriceQuery) => Promise<ApiResult<PlatformPriceStats>>
}

const defaultApi: PlatformPriceStatsApi = { getPlatformPriceStats }

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "请稍后重试"
}

const PAGE_SIZES = [10, 20, 30, 50].map((size) => ({ value: String(size), label: `每页 ${size} 条` }))

function billingStatus(row: PlatformPriceProject) {
  if (row.priceReviewRequired) return <StatusDot tone="amber">{row.approvedCost == null ? "待核价" : "改价待复核"}</StatusDot>
  if (row.approvedCost == null) return <StatusDot>未定价</StatusDot>
  if (Number(row.overdueAmount) > 0) return <StatusDot tone="red">已逾期</StatusDot>
  if (row.billing === "above") return <StatusDot tone="amber">多收</StatusDot>
  if (row.settled || row.billing === "matched") {
    return <StatusDot tone="green">{Number(row.approvedCost) === 0 ? "零元" : "已收齐"}</StatusDot>
  }
  if (row.remaining == null) {
    return row.canSettle === false ? <StatusDot>未登记实收</StatusDot> : <StatusDot tone="amber">实收待核实</StatusDot>
  }
  return <StatusDot tone="blue">{Number(row.totalFee) > 0 ? "部分收款" : "待收款"}</StatusDot>
}

function priceColumns(open: (item: PlatformPriceProject) => void): ListColumn<PlatformPriceProject>[] {
  return [
    {
      id: "name",
      header: "项目名称",
      className: "w-44",
      render: (row) => (
        <span className="block truncate font-medium" title={[row.name, row.tenantName].filter(Boolean).join(" · ")}>{row.name}</span>
      ),
    },
    { id: "status", header: "收费状态", className: "w-20", render: billingStatus },
    {
      id: "approvedCost",
      header: "平台核准价",
      className: "w-26 ly-num ly-r text-right",
      render: (row) => row.approvedCost == null ? "—" : feeText(row.approvedCost),
    },
    {
      id: "totalFee",
      header: "累计实收",
      className: "w-26 ly-num ly-r text-right",
      render: (row) => row.totalFee == null ? "—" : feeText(row.totalFee),
    },
    {
      id: "remaining",
      header: "未收金额",
      className: "ly-num ly-r text-right",
      render: (row) => {
        const overdue = Number(row.overdueAmount) > 0
        let description
        if (overdue) description = `逾期 ${feeText(row.overdueAmount)}`
        else if (row.billing === "above") description = feeBalance(row.approvedCost, row.totalFee)
        else if (row.nextDueDate) description = `${row.nextDueDate} 到期`
        return (
          <span title={description} className={overdue ? "font-semibold text-destructive"
            : Number(row.remaining) > 0 ? "font-semibold" : "text-muted-foreground"}>
            {row.remaining == null ? "—" : feeText(row.remaining)}
          </span>
        )
      },
    },
    {
      id: "actions",
      header: "操作",
      className: "w-20 text-right",
      render: (row) => (
        <ActionButton variant="plain" size="sm" onClick={() => open(row)}>
          {row.canSettle === false ? "查看记录"
            : row.priceReviewRequired ? "核价登记" : row.tenantActive === false ? "办理结算" : "登记收费"}
        </ActionButton>
      ),
    },
  ]
}

function SummaryCard({
  compact,
  label,
  children,
  description,
}: {
  compact: boolean
  label: string
  children: ReactNode
  description?: string
}) {
  return (
    <div role="region" aria-label={label} data-slot="platform-price-summary" className="grid min-w-0 tnum">
      {compact ? (
        <div className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div>
            <div className="ly-body">{label}</div>
            {description && <div className="ly-footnote text-muted-foreground">{description}</div>}
          </div>
          <strong className="ly-headline tnum ml-auto break-all">{children}</strong>
        </div>
      ) : (
        <Stat label={label} value={<span className="min-w-0 break-all">{children}</span>} footer={description} />
      )}
    </div>
  )
}

export function PlatformPriceStatsPage({ api = defaultApi }: { api?: PlatformPriceStatsApi }) {
  const compact = useCompactDetail(true)
  const [project, setProject] = useState<Pick<PlatformPriceProject, "id" | "name"> | null>(null)
  const [params] = useState(() => new URLSearchParams(window.location.search))
  const [keyword, setKeyword] = useState("")
  const [q, setQuery] = useState("")
  const [tenantId, setTenantId] = useState(() => params.get("tenantId") ?? "")
  const [collection, setCollection] = useState<Collection>(() =>
    (Object.keys(COLLECTION_LABELS) as Collection[]).find((key) => key === params.get("collection")) ?? "outstanding",
  )
  const [view, setView] = useState<"projects" | "collection" | "companies" | "history">(() => {
    if (params.has("collection")) return "collection"
    const requested = params.get("view")
    return requested === "history" || requested === "companies" ? requested : "projects"
  })
  const [range, setRange] = useState(() => {
    const from = params.get("from") ?? ""
    const to = params.get("to") ?? ""
    const date = /^\d{4}-\d{2}-\d{2}$/u
    return view === "history" && date.test(from) && date.test(to) && from <= to
      ? { from, to } : { from: "", to: "" }
  })
  const [dates, setDates] = useState(range)
  const [companyDetail, setCompanyDetail] = useState<{ id: string; page: number } | null>(null)
  const [status, setStatus] = useState<keyof typeof PRICE_STATUS_LABELS | undefined>(() =>
    params.get("status") === "serving" ? "serving" : undefined,
  )
  const [billing, setBilling] = useState<BillingState | undefined>(() =>
    (Object.keys(BILLING_LABELS) as BillingState[]).find((key) => key === params.get("billing")),
  )
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const listTop = useRef<HTMLDivElement>(null)
  const pagination = {
    page,
    pageSize,
    onPageChange: (next: number) => {
      setPage(next)
      listTop.current?.scrollIntoView?.({ block: "start" })
    },
  }
  const selectedCompany = companyDetail?.id ?? tenantId
  const [loadedAt, setLoadedAt] = useState("")
  const query = useMemo<PlatformPriceQuery>(() => ({
    page: view === "projects" || view === "collection" ? page : 1,
    ...(view === "collection" && { collection }),
    pageSize,
    ...(view === "companies" && { companyPage: page }),
    ...(view === "history" && { historyPage: page, ...range }),
    ...(q && { q }),
    ...(selectedCompany && { tenantId: selectedCompany }),
    ...(status && { status }),
    ...(billing && { billing }),
  }), [page, pageSize, selectedCompany, q, status, billing, view, range, collection])
  const [loaded, setLoaded] = useState<{
    query: PlatformPriceQuery
    data: PlatformPriceStats
    state: "empty" | "ready"
  }>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError(undefined)
    void Promise.resolve()
      .then(() => api.getPlatformPriceStats(query))
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setLoaded(undefined)
          setLoadError(errorMessage(result.error))
          setLoading(false)
          return
        }
        let total = result.data.total
        if (view === "companies") total = result.data.summary.companyCount ?? 0
        if (view === "history") total = result.data.history?.total ?? 0
        const currentPage = clampListPage(page, total, pageSize)
        if (currentPage !== page) {
          setPage(currentPage)
          return
        }
        setLoaded({ query, data: result.data, state: total === 0 ? "empty" : "ready" })
        setLoadedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }))
        setLoading(false)
      })
      .catch((error: unknown) => {
        if (!active) return
        setLoaded(undefined)
        setLoadError(
          error instanceof Error && error.message.length > 0 ? error.message : "请稍后重试",
        )
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [api, page, pageSize, refreshKey, query, view])

  const switchView = (next: typeof view) => {
    if (next === view) return
    if (next === "collection") {
      setCollection(billing === "overdue" ? "overdue" : "outstanding")
      setBilling(undefined)
    }
    setView(next)
    setPage(next === "companies" && companyDetail ? companyDetail.page : 1)
    if (next === "companies") setCompanyDetail(null)
  }
  // 刷新同一查询时继续显示原表，切换视图或条件时不沿用旧账目。
  const current = loaded?.query === query ? loaded : undefined
  const data = current?.data ?? null
  const listState: ListLoadState = loadError !== undefined ? "error" : current?.state ?? "loading"

  const resetFilters = () => {
    setKeyword("")
    setQuery("")
    setTenantId("")
    setRange({ from: "", to: "" })
    setDates({ from: "", to: "" })
    setStatus(undefined)
    setBilling(undefined)
    setCollection("outstanding")
    setCompanyDetail(null)
    window.history.replaceState(window.history.state, "", window.location.pathname)
    setPage(1)
  }

  const phone = useCompactDetail(true, 550)
  const medium = useCompactDetail(true, 1100)
  const summary = data?.summary
  const isCollection = view === "collection"
  const reconcile = collection === "unchecked" || (collection === "all" && !!companyDetail)
  const currentProject = project && view !== "history" ? data?.items.find((item) => item.id === project.id) : undefined
  const collectionProject = isCollection ? currentProject : undefined
  const statusOptions = Object.entries(COLLECTION_LABELS).map(([value, label]) => ({ value, label }))
  return (
    <Page className="platform-page" bg="paper" width="full" layout="flow">
      <h2 className="sr-only">价格统计</h2>

      {project && <ProjectFeeDialog project={project} mode="billing" memberCount={currentProject?.memberCount}
        initialAction={collectionProject ? collectionAction(collectionProject, collection, reconcile).action : undefined}
        onClose={() => setProject(null)}
        onSaved={(message) => {
          toast(message, { tone: "success" })
          setProject(null)
          setRefreshKey((value) => value + 1)
        }} />}
      <form className="min-w-0" onSubmit={(event) => {
        event.preventDefault()
        if (view === "history") {
          if (dates.to && dates.from > dates.to) return
          setRange({ ...dates })
        }
        setQuery(keyword.trim())
        setPage(1)
        setRefreshKey((value) => value + 1)
      }}>
        <Toolbar className="page-toolbar"
          actions={<>
            <Button type="button" variant="outline" size="sm" loading={loading}
              title={loadedAt ? `读取于 ${loadedAt}` : undefined}
              onClick={() => setRefreshKey((key) => key + 1)}>刷新</Button>
            <PageHelp>{view === "history"
              ? "按业务日期汇总。净收款为收款减退款，调账单列。历史累计登记按登记日展示，不计入收退。"
              : isCollection
                ? "账龄按每期未收金额计算，到期日次日起算逾期。同一项目可分布在多段，未排账期单列。回款承诺按登记后的实际收款核销，调账、改价或重排账期后需重新约定。"
                : <Stack gap="sm">
                    {summary?.collectionRate != null && <span>
                      可比项目 {summary.pairedCount} 个，实收 {feeText(summary.pairedFee)} / 核准 {feeText(summary.pairedCost)}，回款率 {summary.collectionRate}%。
                    </span>}
                    {!!summary?.unverified && <span>实收待核实 {summary.unverified} 个，核准 {formatMoney(summary.unverifiedCost)}，暂不计入未收金额。</span>}
                    <span>改价待复核时沿用原核准价。有账期的项目按到期日先后核销。其余项目已核价且已登记实收时计算差额，多收不抵扣其他项目。</span>
                    <span>回款率仅统计核准价大于零且已登记实收的项目。</span>
                    {summary && <span>本月核准净增 {formatMoney(summary.monthApproved, { signed: true })}，本月到期 {formatMoney(summary.monthDue)}。</span>}
                  </Stack>}</PageHelp>
          </>}
        >
          <FilterSelect
            className="max-w-full" value={selectedCompany} aria-label="监理公司"
            onValueChange={(value) => {
              setCompanyDetail(null)
              setTenantId(value)
              setPage(1)
            }}
            options={[
              { value: "", label: "全部监理公司" },
              ...(loaded?.data.companies ?? []).map((item) => ({ value: item.id, label: item.name })),
            ]}
          />
          <PriceFilters summary={data?.summary} status={status} billing={billing}
            collectionFilter={isCollection ? (
              <FilterSelect aria-label="应收范围" value={collection} options={statusOptions}
                onValueChange={(value) => { setCollection(value as Collection); setPage(1) }} />
            ) : undefined}
            onStatus={(value) => { setStatus(value); setPage(1) }}
            onBilling={(value) => { setBilling(value); setPage(1) }} />
          <SearchField className="min-w-36 max-w-56 flex-1" aria-label="项目名称" placeholder="项目名称" value={keyword}
            maxLength={120} onChange={(event) => setKeyword(event.target.value)} />
          {view === "history" && (
            <>
              <span className="ly-body">业务日期</span>
              <DateRangeFilter
                id="billing"
                from={dates.from}
                to={dates.to}
                setFrom={(from) => setDates((current) => ({ ...current, from }))}
                setTo={(to) => setDates((current) => ({ ...current, to }))}
              />
              {dates.to && dates.from > dates.to && (
                <span role="alert" className="ly-footnote text-destructive">结束日期不能早于开始日期</span>
              )}
            </>
          )}
          <FilterActions onReset={resetFilters} />
        </Toolbar>
      </form>
      <FilterSummary
        onClear={resetFilters}
        items={[
          {
            label: "监理公司",
            value: loaded?.data.companies?.find((item) => item.id === selectedCompany)?.name,
            remove: () => {
              setCompanyDetail(null)
              setTenantId("")
              setPage(1)
            },
          },
          {
            label: "项目",
            value: q,
            remove: () => {
              setKeyword("")
              setQuery("")
              setPage(1)
            },
          },
          {
            label: "状态",
            value: status && PRICE_STATUS_LABELS[status],
            remove: () => {
              setStatus(undefined)
              setPage(1)
            },
          },
          {
            label: "收费",
            value: billing && BILLING_LABELS[billing],
            remove: () => {
              setBilling(undefined)
              setPage(1)
            },
          },
          {
            label: "业务日期",
            value: view === "history" ? dateRangeLabel(range.from, range.to) : "",
            remove: () => {
              setRange({ from: "", to: "" })
              setDates({ from: "", to: "" })
              setPage(1)
            },
          },
        ]}
      />
      {isCollection ? data?.analysis && (
        <Receivables data={data.analysis} compact={compact} selected={collection}
          select={(key) => { setCollection(key); setPage(1) }} />
      ) : listState !== "error" ? (
        <Grid columns={compact ? 1 : medium ? 2 : 4} gap={compact ? "xs" : "md"}>
          {!data ? (view === "history"
            ? ["收款", "退款", "净收款", "调账净额"]
            : ["未收金额", "累计实收", "核准价合计", "项目总数"]
          ).map((label) => (
            <SummaryCard key={label} compact={compact} label={label}>
              <Loader size="sm" />
            </SummaryCard>
          )) : view === "history" ? (
            <>
              <SummaryCard compact={compact} label="收款">{formatMoney(data.history?.received)}</SummaryCard>
              <SummaryCard compact={compact} label="退款">{formatMoney(data.history?.refunded)}</SummaryCard>
              <SummaryCard compact={compact} label="净收款">{formatMoney(data.history?.net)}</SummaryCard>
              <SummaryCard compact={compact} label="调账净额">{formatMoney(data.history?.adjusted, { signed: true })}</SummaryCard>
            </>
          ) : (
            <>
              <SummaryCard compact={compact} label="未收金额" description={`逾期 ${formatMoney(data.summary.overdueAmount ?? 0)}`}>
                {data.summary.remaining == null ? "—" : feeText(data.summary.remaining)}
              </SummaryCard>
              <SummaryCard compact={compact} label="累计实收" description={`本月净收款 ${formatMoney(data.summary.monthNet)}`}>
                {data.summary.totalAllCost === null ? "—" : feeText(data.summary.totalAllCost)}
              </SummaryCard>
              <SummaryCard compact={compact} label="核准价合计" description={data.summary.unverified
                ? `${data.summary.unverified} 个项目实收待核实`
                : `本月核准净增 ${formatMoney(data.summary.monthApproved, { signed: true })}`}>
                {data.summary.totalCost === null ? "—" : feeText(data.summary.totalCost)}
              </SummaryCard>
              <SummaryCard compact={compact} label="项目总数" description={`${data.summary.companyCount ?? 0} 家公司 · 待核价 ${data.summary.review ?? 0} 个`}>
                {formatCount(data.summary.totalProjectCount)}
              </SummaryCard>
            </>
          )}
        </Grid>
      ) : null}

      <div ref={listTop} className="min-w-0" data-slot="platform-price-stats-page">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Segmented label="统计视图" role="tabs" value={view} onChange={(value) => switchView(value as typeof view)}
            items={[
              { value: "projects", label: phone ? "项目" : "项目明细" },
              { value: "collection", label: phone ? "应收" : "应收跟进" },
              { value: "companies", label: phone ? "公司" : companyDetail ? "返回公司对比" : "公司对比" },
              { value: "history", label: phone ? "流水" : "收费记录" },
            ]} />
          <Stack direction="row" gap="sm" className="ml-auto items-center" wrap>
            {isCollection && data && (
              <span className="ly-footnote ly-num text-muted-foreground">
                {COLLECTION_LABELS[collection]} · {data.total} 个项目 · 已对账 {data.summary.checked} 个
              </span>
            )}
            {!isCollection && view !== "history" && summary?.collectionRate != null && (
              <span className="ly-footnote ly-num text-muted-foreground">可比项目回款率 {summary.collectionRate}%</span>
            )}
            <FilterSelect aria-label="每页条数" value={String(pageSize)} options={PAGE_SIZES}
              onValueChange={(value) => {
                setPageSize(Number(value))
                setPage(1)
                if (companyDetail) setCompanyDetail({ ...companyDetail, page: 1 })
              }} />
          </Stack>
        </div>
        {listState === "loading" ? (
          isCollection && <DashboardLoading />
        ) : view === "history" ? (
          <ListPage
            primaryColumn="name"
            data-slot="platform-billing-history"
            loadState={listState}
            columns={historyColumns(setProject)}
            rows={data?.history?.items ?? []}
            pagination={{ ...pagination, total: data?.history?.total ?? 0 }}
            errorTitle="收费记录加载失败"
            errorDescription={loadError ?? "请稍后重试"}
            onRetry={() => setRefreshKey((value) => value + 1)}
            emptyTitle="暂无收费记录"
            emptyDescription="当前范围内没有收费登记。"
          />
        ) : view === "companies" ? (
          <ListPage
            primaryColumn="name"
            data-slot="platform-company-comparison"
            loadState={listState}
            columns={companyColumns((id, reconcile) => {
              setCompanyDetail({ id, page })
              if (reconcile) setCollection("all")
              setView(reconcile ? "collection" : "projects")
              setPage(1)
            })}
            rows={data?.byCompany ?? []}
            pagination={{ ...pagination, total: data?.summary.companyCount ?? 0 }}
            errorTitle="统计加载失败"
            errorDescription={loadError ?? "请稍后重试"}
            onRetry={() => setRefreshKey((value) => value + 1)}
            emptyTitle="暂无数据"
            emptyDescription="没有含匹配项目的公司，可调整筛选条件。"
          />
        ) : (
          <ListPage
            primaryColumn="name"
            data-slot="platform-price-list"
            loadState={listState}
            onRowOpen={setProject}
            columns={isCollection ? collectionColumns(collection, reconcile, setProject) : priceColumns(setProject)}
            rows={data?.items ?? []}
            pagination={{ ...pagination, total: data?.total ?? 0 }}
            errorTitle="统计加载失败"
            errorDescription={loadError ?? "请稍后重试"}
            onRetry={() => setRefreshKey((value) => value + 1)}
            emptyTitle="暂无数据"
            emptyDescription={isCollection ? undefined : selectedCompany || q || status || billing ? "当前条件下没有项目。" : "平台上还没有项目，新增项目后再查看价目统计。"}
          />
        )}
      </div>
    </Page>
  )
}
