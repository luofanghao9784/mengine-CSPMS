import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { Page, Panel, SearchField, Stack, Toolbar } from "@lanyun/ui"
import { FilterSelect } from "@/components/list/filter-select"
import { FilterSummary } from "@/components/list/filter-summary"
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle } from "lucide-react"
import { cn } from "cn"

import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { DashboardLoading } from "@/components/business/skeletons"
import {
  SlidingIndicator,
  DotGrid,
  motionVars,
  useReducedMotion,
} from "@/components/motion"
import { Button } from "@/components/ui/button"
import { usePathname } from "@/components/shell/shell-state"
import {
  OVERVIEW_PROJECT_STATUSES,
  OVERVIEW_PROJECT_STATUS_LABELS,
  listCompanyOverview,
  type CompanyOverview,
  type CompanyOverviewQuery,
  type OverviewProjectStatus,
} from "@/lib/api/company-overview"
import {
  updateSupervisionFeeProgress,
  type UpdateSupervisionFeeProgress,
} from "@/lib/api/company-projects"
import type { ApiResult } from "@/lib/api/client"

import { formatSupervisionFeeProgress } from "./supervision-fee-progress"
import { ProjectComparison, StaffDetails } from "./overview-details"
import { OverviewHero } from "./overview-hero"
import { OverviewProjectCard } from "./overview-project-card"
import "./overview.css"

export type CompanyOverviewPageApi = {
  listCompanyOverview: (query: CompanyOverviewQuery) => Promise<ApiResult<CompanyOverview>>
  /** 测试可注入；生产走默认 PATCH 接口。 */
  updateSupervisionFeeProgress?: UpdateSupervisionFeeProgress
}

const defaultApi: CompanyOverviewPageApi = {
  listCompanyOverview,
  updateSupervisionFeeProgress,
}

const EMPTY_PERMISSIONS: ReadonlySet<string> = new Set()

const PAGE_SIZE = 6
const ALL_STATUS_VALUE = "__all__"

const ATTENTION_LABELS = {
  contract_missing: "合同未填或无效",
  progress_missing: "进度款未填",
  over_contract: "进度款超合同",
}

const STATUS_OPTIONS = [
  { value: ALL_STATUS_VALUE, label: "全部" },
  ...OVERVIEW_PROJECT_STATUSES.map((status) => ({
    value: status,
    label: OVERVIEW_PROJECT_STATUS_LABELS[status],
  })),
] as const

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "请稍后重试"
}

/** 只认三个已有状态值；其他值（含重复参数）一律按「全部」处理。 */
function statusFromSearch(search: string): string {
  const value = new URLSearchParams(search).get("status")
  if (value === null) return ALL_STATUS_VALUE
  return (OVERVIEW_PROJECT_STATUSES as readonly string[]).includes(value)
    ? value
    : ALL_STATUS_VALUE
}

/** 状态只作为前端同步写回 URL：合计/全部时删掉参数，其余参数原样保留。 */
function writeStatusToSearch(status: string): void {
  if (typeof window === "undefined") return
  const params = new URLSearchParams(window.location.search)
  if (status === ALL_STATUS_VALUE) params.delete("status")
  else params.set("status", status)
  const query = params.toString()
  const next = `${window.location.pathname}${query.length > 0 ? `?${query}` : ""}`
  const current = `${window.location.pathname}${window.location.search}`
  if (next !== current) window.history.replaceState(window.history.state, "", next)
}

/** 状态分段：滑动底块按当前按钮的实际几何定位，减少动态效果时由 SlidingIndicator 关掉过渡。 */
function StatusSegments({
  value,
  onChange,
}: {
  value: string
  onChange: (next: string) => void
}) {
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  const [pill, setPill] = useState({ x: 0, width: 0 })

  useLayoutEffect(() => {
    const place = () => {
      const active = itemRefs.current.get(value)
      if (active === undefined) return
      setPill({ x: active.offsetLeft, width: active.offsetWidth })
    }
    place()
    window.addEventListener("resize", place)
    return () => window.removeEventListener("resize", place)
  }, [value])

  return (
    <div
      data-slot="overview-status-segments"
      role="group"
      aria-label="项目状态快捷筛选"
      className="relative rounded-full bg-muted p-1"
    >
      <SlidingIndicator
        x={pill.x}
        width={pill.width}
        className="top-[3px] bottom-[3px] rounded-full bg-card shadow-sm"
      />
      {STATUS_OPTIONS.map((option) => {
        const active = value === option.value
        return (
          <button
            key={option.value}
            ref={(element) => {
              if (element) itemRefs.current.set(option.value, element)
              else itemRefs.current.delete(option.value)
            }}
            type="button"
            data-status={option.value}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "relative z-10 h-7 rounded-full px-3 ly-body whitespace-nowrap transition-colors",
              active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export function CompanyOverviewPage({
  api = defaultApi,
  permissions = EMPTY_PERMISSIONS,
  tenantId,
}: {
  api?: CompanyOverviewPageApi
  /** 当前账号在本公司的权限集；仅 `company.project.manage` 显示修改入口。 */
  permissions?: ReadonlySet<string>
  /** 当前租户 ID；变化时丢弃上一家数据并重新取数，避免数据与权限错配。 */
  tenantId?: string | null
}) {
  const pathname = usePathname()
  const reducedMotion = useReducedMotion()
  const canManage = permissions.has("company.project.manage")
  const canViewStaff = permissions.has("company.member.view")
  const [view, setView] = useState<"cards" | "compare" | "staff">("cards")
  const [attention, setAttention] = useState<CompanyOverviewQuery["attention"]>()
  const showStaff = view === "staff" && canViewStaff
  const updateFeeProgress = api.updateSupervisionFeeProgress ?? updateSupervisionFeeProgress

  const [page, setPage] = useState(1)
  const [nameInput, setNameInput] = useState("")
  const [appliedQ, setAppliedQ] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>(() =>
    statusFromSearch(typeof window === "undefined" ? "" : window.location.search),
  )
  const [loadedAt, setLoadedAt] = useState("")
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)
  const query = useMemo<CompanyOverviewQuery>(() => ({
    page,
    pageSize: PAGE_SIZE,
    q: appliedQ || undefined,
    ...(attention && { attention }),
    status: statusFilter === ALL_STATUS_VALUE ? undefined : statusFilter as OverviewProjectStatus,
  }), [page, appliedQ, attention, statusFilter])
  const [loaded, setLoaded] = useState<{
    tenantId: typeof tenantId
    query: CompanyOverviewQuery
    data: CompanyOverview
  }>()
  // 同一公司、同一组筛选条件刷新时保留明细。切换公司时连统计卡一起清空。
  const current = loaded?.tenantId === tenantId ? loaded : undefined
  const data = current?.query === query ? current.data : null
  const empty = data?.projects.length === 0

  /** 状态筛选的唯一入口：统计卡、分段按钮与下拉都走这里，保证 URL 与分页一起复位。 */
  const applyStatus = (next: string) => {
    setStatusFilter(next)
    setPage(1)
  }

  useEffect(() => {
    writeStatusToSearch(statusFilter)
  }, [statusFilter])

  useEffect(() => {
    const syncFromLocation = () => {
      setStatusFilter(statusFromSearch(window.location.search))
      setPage(1)
    }
    window.addEventListener("popstate", syncFromLocation)
    return () => window.removeEventListener("popstate", syncFromLocation)
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError(undefined)
    void Promise.resolve()
      .then(() => api.listCompanyOverview(query))
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setLoaded(undefined)
          setLoadError(errorMessage(result.error))
          setLoading(false)
          return
        }
        const lastPage = Math.max(1, Math.ceil(result.data.total / PAGE_SIZE))
        if (query.attention && query.page > lastPage) {
          setPage(lastPage)
          return
        }
        setLoaded({ tenantId, query, data: result.data })
        setLoadedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }))
        setLoading(false)
      })
      .catch((error: unknown) => {
        if (!active) return
        setLoaded(undefined)
        setLoadError(error instanceof Error && error.message.length > 0 ? error.message : "请稍后重试")
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [api, tenantId, query, refreshKey])

  const hasFilters = attention !== undefined || appliedQ.length > 0 || statusFilter !== ALL_STATUS_VALUE

  let resultSummary = ""
  if (data) {
    resultSummary = showStaff || hasFilters ? `筛选出 ${data.total} 个项目` : `共 ${data.total} 个项目`
    if (!showStaff && !hasFilters && (!data.summary || data.total > PAGE_SIZE)) {
      resultSummary += ` · 本页 ${data.projects.length} 个`
    }
  }

  const clearAttention = () => {
    setAttention(undefined)
    setPage(1)
  }

  const clearFilters = () => {
    setAttention(undefined)
    setNameInput("")
    setAppliedQ("")
    setStatusFilter(ALL_STATUS_VALUE)
    setPage(1)
  }

  return (
    <Page bg="paper" width="full" layout="flow">
      <div className="company-overview relative">
        {/* 总览页专属的深色底：只在本组件范围内铺点阵与光晕，不动外壳的全局背景。 */}
        <div
          aria-hidden="true"
          data-slot="overview-backdrop"
          className="pointer-events-none absolute inset-0 z-0 hidden overflow-hidden dark:block"
        >
          <div
            aria-hidden="true"
            data-slot="overview-backdrop-dotgrid-mask"
            className="pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_80%_70%_at_40%_30%,black,transparent)]"
          >
            <DotGrid
              dotSize={3}
              gap={19}
              baseColor="var(--ly-ink-4)"
              activeColor="var(--ly-blue)"
              proximity={150}
              strength={0.7}
            />
          </div>
          <span
            aria-hidden="true"
            data-slot="overview-backdrop-glow"
            data-glow="left"
            className={cn(
              "pointer-events-none absolute -bottom-48 -left-24 size-[560px] rounded-full bg-brand-600/[0.34] blur-[120px]",
              reducedMotion ? "" : "overview-ambience-breathe",
            )}
          />
          <span
            aria-hidden="true"
            data-slot="overview-backdrop-glow"
            data-glow="right"
            className={cn(
              "pointer-events-none absolute -top-52 -right-28 size-[480px] rounded-full bg-brand-600/[0.24] blur-[120px]",
              reducedMotion ? "" : "overview-ambience-breathe",
            )}
            style={motionVars("slow") as CSSProperties}
          />
        </div>

        {/* 浅色模式的同一套氛围：点阵与光晕只在浅色显示，深色下整层隐藏且不参与绘制。 */}
        <div
          aria-hidden="true"
          data-slot="overview-backdrop-light"
          className="pointer-events-none absolute inset-0 z-0 block overflow-hidden dark:hidden"
        >
          <div
            aria-hidden="true"
            data-slot="overview-backdrop-light-dotgrid-mask"
            className="pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_80%_70%_at_40%_30%,black,transparent)]"
          >
            <DotGrid
              dotSize={3}
              gap={19}
              baseColor="var(--ly-ink-4)"
              activeColor="var(--ly-blue)"
              proximity={150}
              strength={0.7}
            />
          </div>
          <span
            aria-hidden="true"
            data-slot="overview-backdrop-light-glow"
            data-glow="left"
            className="pointer-events-none absolute -bottom-48 -left-24 size-[560px] rounded-full bg-brand-500/[0.14] blur-[120px]"
          />
          <span
            aria-hidden="true"
            data-slot="overview-backdrop-light-glow"
            data-glow="right"
            className={cn(
              "pointer-events-none absolute -top-52 -right-28 size-[480px] rounded-full bg-brand-500/[0.16] blur-[120px]",
              reducedMotion ? "" : "overview-ambience-breathe",
            )}
            style={motionVars("slow") as CSSProperties}
          />
        </div>

        <div className="relative z-10 flex flex-col">
          <OverviewHero
            counts={current?.data.counts ?? null}
            trend={current?.data.trend ?? null}
            loading={!current && loadError === undefined}
            reducedMotion={reducedMotion}
            activeStatus={
              statusFilter === ALL_STATUS_VALUE
                ? null
                : (statusFilter as OverviewProjectStatus)
            }
            onStatusChange={(status) => applyStatus(status ?? ALL_STATUS_VALUE)}
          />

          {loadError !== undefined ? (
            <div
              role="alert"
              data-slot="overview-error"
              className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-card/60 px-6 py-14 text-center dark:bg-ink-900/40"
            >
              <AlertTriangle className="size-6 text-destructive" aria-hidden="true" />
              <div>
                <p className="ly-headline leading-[1.5] font-medium">项目总览加载失败</p>
                <p className="mt-1 ly-footnote leading-[1.5] text-muted-foreground">{loadError ?? "请稍后重试。"}</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRefreshKey((value) => value + 1)}
              >
                重试
              </Button>
            </div>
          ) : (
            <>
              <section
                data-slot="overview-filters"
                aria-label="项目筛选"
                className={cn(
                  "overview-filters mb-3 rounded-xl bg-card",
                  reducedMotion ? "" : "overview-enter",
                )}
                style={motionVars("slow") as CSSProperties}
              >
                <Toolbar className="page-toolbar"
                  actions={<>
                    {data && <span className="ly-footnote text-muted-foreground">读取于 {loadedAt}</span>}
                    <Button size="sm" variant="outline" loading={loading} onClick={() => setRefreshKey((value) => value + 1)}>刷新</Button>
                    <p
                      data-slot="overview-result-summary"
                      className="ly-footnote text-muted-foreground"
                    >
                      {resultSummary}
                    </p>
                  </>}
                >
                  <form
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault()
                      setPage(1)
                      setAppliedQ(nameInput.trim())
                    }}
                  >
                    <div className="overview-status-select">
                      <label
                        htmlFor="overview-project-status"
                        className="sr-only"
                      >
                        项目状态
                      </label>
                      <FilterSelect
                        id="overview-project-status"
                        className="h-7 w-32"
                        value={statusFilter}
                        options={[
                          { value: ALL_STATUS_VALUE, label: "全部状态" },
                          ...OVERVIEW_PROJECT_STATUSES.map((status) => ({
                            value: status,
                            label: OVERVIEW_PROJECT_STATUS_LABELS[status],
                          })),
                        ]}
                        onValueChange={(value) => {
                          applyStatus(value ?? ALL_STATUS_VALUE)
                        }}
                      />
                    </div>

                    <StatusSegments
                      value={statusFilter}
                      onChange={applyStatus}
                    />

                    <div className="min-w-0">
                      <label
                        htmlFor="overview-project-q"
                        className="sr-only"
                      >
                        项目名称
                      </label>
                      <SearchField aria-label={undefined}
                        id="overview-project-q"
                        value={nameInput}
                        placeholder="按项目名称筛选"
                        className="w-full"
                        onChange={(event) => setNameInput(event.target.value)}
                      />
                    </div>

                    <FilterActions onReset={clearFilters} />
                  </form>
                </Toolbar>
              </section>

              <FilterSummary
                showClear={!empty && !attention}
                onClear={clearFilters}
                items={[
                  {
                    label: "状态",
                    value: statusFilter === ALL_STATUS_VALUE ? "" : OVERVIEW_PROJECT_STATUS_LABELS[statusFilter as OverviewProjectStatus],
                    remove: () => applyStatus(ALL_STATUS_VALUE),
                  },
                  {
                    label: "项目名称",
                    value: appliedQ,
                    remove: () => {
                      setAppliedQ("")
                      setNameInput("")
                      setPage(1)
                    },
                  },
                  {
                    label: "关注",
                    value: attention && ATTENTION_LABELS[attention],
                    remove: () => {
                      setAttention(undefined)
                      setPage(1)
                    },
                  },
                ]}
              />
              {data?.summary && data.total > 0 && (
                <div role="region" aria-label="跨项目汇总" className="mb-3">
                  <Panel title="项目汇总" meta="监理人员去重，金额仅计有效值">
                    <dl className="overview-totals grid gap-3 ly-footnote">
                      {[
                        ["监理合同金额", data.summary.contractTotal, data.summary.contractCount],
                        ["监理费进度款", data.summary.progressTotal, data.summary.progressCount],
                      ].map(([label, amount, count]) => (
                        <div key={String(label)}>
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd className="tnum mt-1 break-all ly-headline font-semibold">
                            {typeof amount === "string" ? formatSupervisionFeeProgress(amount) : "未填"}
                          </dd>
                          <dd className="text-muted-foreground">{count} 个项目已计入</dd>
                        </div>
                      ))}
                      {[
                        ["监理人员", data.summary.staffCount], ["今日在场施工人员", data.summary.onSiteCount],
                        ["监理日志", data.summary.supervisionLog], ["安全日志", data.summary.safetyLog],
                        ["在施危大工程", data.summary.activeHazards], ["待办事件", data.summary.pendingEvents],
                      ].map(([label, count]) => (
                        <div key={label}>
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd className="tnum mt-1 ly-headline font-semibold">{count}</dd>
                        </div>
                      ))}
                    </dl>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                      <div className="ly-body">
                        进度款占合同金额
                        <strong className="tnum ml-2 ly-headline">
                          {data.summary.progressRate == null ? "暂无可比数据" : `${data.summary.progressRate}%`}
                        </strong>
                        <p className="mt-1 ly-footnote text-muted-foreground">
                          {data.summary.pairedCount > 0 && (
                            <>共 {data.summary.pairedCount} 个项目，{formatSupervisionFeeProgress(data.summary.pairedProgress)} / {formatSupervisionFeeProgress(data.summary.pairedContract)}。 </>
                          )}
                          仅统计合同金额大于零且已填进度款的项目
                        </p>
                      </div>
                      <Stack direction="row" gap="sm" wrap role="group" aria-label="金额筛选">
                        {([
                          ["contract_missing", data.total - data.summary.contractCount],
                          ["progress_missing", data.total - data.summary.progressCount],
                          ["over_contract", data.summary.overCount],
                        ] as const).map(([key, count]) => (
                          <Button key={key} size="sm" variant={attention === key ? "default" : "outline"}
                            aria-pressed={attention === key}
                            onClick={() => {
                              setAttention(attention === key ? undefined : key)
                              setPage(1)
                            }}>
                            {ATTENTION_LABELS[key]}{!attention || attention === key ? ` ${count}` : ""}
                          </Button>
                        ))}
                      </Stack>
                    </div>
                  </Panel>
                </div>
              )}

              {data?.summary && data.total > 0 && (
                <div className="mb-3 flex items-center gap-2">
                  <span className="ly-body font-medium">{showStaff ? "人员履职" : view === "cards" ? "项目卡片" : "项目对比"}</span>
                  <ActionMenu label="查看方式">
                    <Button size="sm" variant={view === "cards" ? "secondary" : "ghost"}
                      aria-pressed={view === "cards"} onClick={() => setView("cards")}>项目卡片</Button>
                    <Button size="sm" variant={view === "compare" ? "secondary" : "ghost"}
                      aria-pressed={view === "compare"} onClick={() => setView("compare")}>项目对比</Button>
                    {canViewStaff && (
                      <Button size="sm" variant={showStaff ? "secondary" : "ghost"}
                        aria-pressed={showStaff} onClick={() => setView("staff")}>人员履职</Button>
                    )}
                  </ActionMenu>
                </div>
              )}

              {!data ? (
                <DashboardLoading />
              ) : empty && attention ? (
                <EmptyState
                  title={`没有符合“${ATTENTION_LABELS[attention]}”的项目`}
                  actionLabel="取消金额筛选"
                  onAction={clearAttention}
                />
              ) : empty ? (
                <EmptyState
                  title={hasFilters ? "没有符合条件的项目" : "暂无未结束的项目"}
                  actionLabel={hasFilters ? "清除筛选" : undefined}
                  onAction={hasFilters ? clearFilters : undefined}
                />
              ) : showStaff ? (
                <StaffDetails refreshKey={refreshKey} q={appliedQ} attention={attention}
                  status={statusFilter === ALL_STATUS_VALUE ? undefined : statusFilter as OverviewProjectStatus} />
              ) : view === "compare" && data ? (
                <ProjectComparison projects={data.projects} />
              ) : (
                <section
                  aria-label="项目卡片"
                  className="grid gap-4 md:grid-cols-2 min-[1400px]:grid-cols-3"
                >
                  {data?.projects.map((project, index) => (
                    <OverviewProjectCard
                      key={project.id}
                      project={project}
                      pathname={pathname}
                      reducedMotion={reducedMotion}
                      index={index}
                      canManage={canManage}
                      updateSupervisionFeeProgress={updateFeeProgress}
                      onAmountSaved={data.summary ? () => setRefreshKey((key) => key + 1) : undefined}
                    />
                  ))}
                </section>
              )}

              {data !== null && data.total > PAGE_SIZE && !showStaff ? (
                <div data-slot="overview-pager">
                  <Pagination
                  total={data.total}
                  page={page}
                  pageSize={PAGE_SIZE}
                  onPageChange={setPage}
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </Page>
  )
}
