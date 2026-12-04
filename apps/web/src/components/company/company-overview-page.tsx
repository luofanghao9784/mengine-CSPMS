import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react"
import { AlertTriangle, ArrowRight, Search } from "lucide-react"
import { cn } from "cn"

import { EmptyState } from "@/components/business/empty-state"
import { pageItems } from "@/components/business/pagination"
import { CardGridSkeleton } from "@/components/business/skeletons"
import {
  MOTION_STAGGER_MS,
  SlidingIndicator,
  cssTransition,
  DotGrid,
  Magnet,
  motionVars,
  useReducedMotion,
} from "@/components/motion"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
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

const STATUS_OPTIONS = [
  { value: ALL_STATUS_VALUE, label: "全部" },
  ...OVERVIEW_PROJECT_STATUSES.map((status) => ({
    value: status,
    label: OVERVIEW_PROJECT_STATUS_LABELS[status],
  })),
] as const

type LoadState = "loading" | "ready" | "empty" | "error"

const REVEAL_DURATION = motionVars("reveal")["--motion-duration"]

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
      className="relative flex rounded-lg bg-muted p-[3px]"
    >
      <SlidingIndicator
        x={pill.x}
        width={pill.width}
        className="top-[3px] bottom-[3px] rounded-md bg-card shadow-[0_1px_2px_rgba(19,23,31,0.08),0_0_0_1px_rgba(19,23,31,0.04)] dark:bg-ink-700"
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
              "relative z-10 h-[30px] rounded-md px-3 text-[13px] whitespace-nowrap transition-colors",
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

/** 总览分页：只显示页码按钮，居中 32×32，页多时按现有 pageItems 折叠。 */
function OverviewPager({
  total,
  page,
  pageSize,
  onPageChange,
}: {
  total: number
  page: number
  pageSize: number
  onPageChange: (next: number) => void
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const current = Math.min(Math.max(1, page), pageCount)
  if (pageCount <= 1) return null

  return (
    <nav
      data-slot="overview-pager"
      aria-label="分页"
      className="mt-5 flex items-center justify-center gap-1.5"
    >
      {pageItems(current, pageCount).map((item, index) =>
        item === "gap" ? (
          <span key={`gap-${index}`} aria-hidden="true" className="px-1 text-[13px] text-muted-foreground">
            …
          </span>
        ) : (
          <button
            key={item}
            type="button"
            aria-label={`第 ${item} 页`}
            aria-current={item === current ? "page" : undefined}
            onClick={() => onPageChange(item)}
            className={cn(
              "flex size-8 items-center justify-center rounded-[6.4px] border bg-card text-[13px] transition-colors",
              item === current
                ? "border-brand-500 bg-brand-50 font-semibold text-brand-700 dark:bg-[rgba(229,103,26,0.12)] dark:text-brand-300"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {item}
          </button>
        ),
      )}
    </nav>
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
  const updateFeeProgress = api.updateSupervisionFeeProgress ?? updateSupervisionFeeProgress

  const [page, setPage] = useState(1)
  const [nameInput, setNameInput] = useState("")
  const [appliedQ, setAppliedQ] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>(() =>
    statusFromSearch(typeof window === "undefined" ? "" : window.location.search),
  )
  const [data, setData] = useState<CompanyOverview | null>(null)
  const [loadState, setLoadState] = useState<LoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)
  const previousTenantRef = useRef(tenantId)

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
    // 租户变化时不能保留上一家的 data：编辑态与卡片都必须在重新取数前丢掉。
    if (previousTenantRef.current !== tenantId) {
      previousTenantRef.current = tenantId
      setData(null)
    }
    setLoadState("loading")
    setLoadError(undefined)
    void Promise.resolve()
      .then(() =>
        api.listCompanyOverview({
          page,
          pageSize: PAGE_SIZE,
          q: appliedQ.length > 0 ? appliedQ : undefined,
          status:
            statusFilter === ALL_STATUS_VALUE
              ? undefined
              : (statusFilter as OverviewProjectStatus),
        }),
      )
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setData(null)
          setLoadError(errorMessage(result.error))
          setLoadState("error")
          return
        }
        setData(result.data)
        setLoadState(result.data.projects.length === 0 ? "empty" : "ready")
      })
      .catch((error: unknown) => {
        if (!active) return
        setData(null)
        setLoadError(error instanceof Error && error.message.length > 0 ? error.message : "请稍后重试")
        setLoadState("error")
      })
    return () => {
      active = false
    }
  }, [api, tenantId, page, appliedQ, statusFilter, refreshKey])

  const hasFilters = appliedQ.length > 0 || statusFilter !== ALL_STATUS_VALUE

  const clearFilters = () => {
    setNameInput("")
    setAppliedQ("")
    setStatusFilter(ALL_STATUS_VALUE)
    setPage(1)
  }

  return (
    <div className="relative mx-auto w-full max-w-[1320px]">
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
            baseColor="#2c3442"
            activeColor="#e5671a"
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
          style={{ ...motionVars("slow"), animationDelay: "-4.5s" } as CSSProperties}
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
            baseColor="#d3d9e2"
            activeColor="#e5671a"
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
          tenantName={data?.tenant.name ?? null}
          counts={data?.counts ?? null}
          trend={data?.trend ?? null}
          loading={loadState === "loading"}
          reducedMotion={reducedMotion}
          activeStatus={
            statusFilter === ALL_STATUS_VALUE
              ? null
              : (statusFilter as OverviewProjectStatus)
          }
          onStatusChange={(status) => applyStatus(status ?? ALL_STATUS_VALUE)}
        />

        {loadState === "error" ? (
          <div
            role="alert"
            data-slot="overview-error"
            className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-card/60 px-6 py-14 text-center dark:bg-ink-900/40"
          >
            <AlertTriangle className="size-6 text-destructive" aria-hidden="true" />
            <div>
              <p className="text-[14px] leading-[1.5] font-medium">项目总览加载失败</p>
              <p className="mt-1 text-[12px] leading-[1.5] text-muted-foreground">{loadError ?? "请稍后重试。"}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRefreshKey((value) => value + 1)}
            >
              重试
            </Button>
          </div>
        ) : loadState === "loading" ? (
          <div data-slot="overview-skeleton" aria-busy="true">
            <CardGridSkeleton cards={3} className="md:grid-cols-2 xl:grid-cols-3" />
          </div>
        ) : (
          <>
            <section
              data-slot="overview-filters"
              aria-label="项目筛选"
              className={cn(
                "overview-filters mb-4 flex flex-wrap items-center gap-2.5 rounded-[11.2px] bg-white/[0.72] p-3 backdrop-blur-[10px] dark:bg-[rgba(35,43,54,0.72)] dark:backdrop-blur-[10px]",
                reducedMotion ? "" : "overview-enter",
              )}
              style={
                {
                  ...motionVars("slow"),
                  "--overview-reveal": REVEAL_DURATION,
                  animationDelay: `${4 * MOTION_STAGGER_MS}ms`,
                } as CSSProperties
              }
            >
              <form
                className="flex flex-1 flex-wrap items-center gap-2.5"
                onSubmit={(event) => {
                  event.preventDefault()
                  setPage(1)
                  setAppliedQ(nameInput.trim())
                }}
              >
                <div className="flex h-9 items-center gap-2 rounded-[6.4px] border border-border bg-card px-2.5 transition-colors focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/25 dark:bg-ink-900/40">
                  <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <label
                    htmlFor="overview-project-q"
                    className="text-[13px] font-medium whitespace-nowrap"
                  >
                    项目名称
                  </label>
                  {/* 设计稿用浏览器默认占位色 #757575，浅色/深色一致 */}
                  <input
                    id="overview-project-q"
                    value={nameInput}
                    placeholder="按项目名称筛选"
                    className="h-8 w-[170px] border-0 bg-transparent text-[13px] outline-none placeholder:text-[#757575] focus-visible:outline-none"
                    onChange={(event) => setNameInput(event.target.value)}
                  />
                </div>

                <div className="flex h-9 items-center gap-2 rounded-[6.4px] border border-border bg-card px-2.5 transition-colors focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/25 dark:bg-ink-900/40">
                  <label
                    htmlFor="overview-project-status"
                    className="text-[13px] font-medium whitespace-nowrap"
                  >
                    项目状态
                  </label>
                  <Select<string>
                    value={statusFilter}
                    items={[
                      { value: ALL_STATUS_VALUE, label: "全部状态" },
                      ...OVERVIEW_PROJECT_STATUSES.map((status) => ({
                        value: status,
                        label: OVERVIEW_PROJECT_STATUS_LABELS[status],
                      })),
                    ]}
                    onValueChange={(value) => {
                      applyStatus(value ?? ALL_STATUS_VALUE)
                    }}
                  >
                    <SelectTrigger
                      id="overview-project-status"
                      className="h-8 w-[86px] justify-between border-0 bg-transparent pr-px pl-1 text-[13px] shadow-none focus-visible:ring-0 dark:bg-transparent [&_svg]:size-3.5 [&_svg]:text-foreground"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_STATUS_VALUE}>全部状态</SelectItem>
                      {OVERVIEW_PROJECT_STATUSES.map((status) => (
                        <SelectItem key={status} value={status}>
                          {OVERVIEW_PROJECT_STATUS_LABELS[status]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <StatusSegments
                  value={statusFilter}
                  onChange={applyStatus}
                />

                <Magnet
                  padding={40}
                  maxOffset={6}
                  strength={4}
                  className="shrink-0"
                  disabled={reducedMotion}
                >
                  <Button
                    type="submit"
                    className="group/query h-9 gap-1.5 rounded-[6.4px] border-0 px-4 text-[13px] leading-[1.5] font-medium"
                  >
                    查询
                    <ArrowRight
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className="size-4 group-hover/query:translate-x-0.5"
                      style={{ transition: cssTransition("transform", "fast") }}
                    />
                  </Button>
                </Magnet>

                <button
                  type="button"
                  className="inline-flex h-9 shrink-0 items-center rounded-[6.4px] px-3 text-[13px] text-brand-700 transition-colors hover:underline hover:underline-offset-4 dark:text-brand-300"
                  onClick={clearFilters}
                >
                  清除筛选
                </button>
              </form>

              <p
                data-slot="overview-result-summary"
                className="ml-auto text-[13px] leading-[1.5] text-muted-foreground"
              >
                {data === null
                  ? ""
                  : hasFilters
                    ? `筛选出 ${data.total} 个项目`
                    : `共 ${data.total} 个项目 · 本页 ${data.projects.length} 个`}
              </p>
            </section>

            {loadState === "empty" ? (
              <EmptyState
                title="暂无商议中/进行中/结束申请的项目"
                description="当前筛选条件下没有可见的三态项目，可调整筛选后重试。"
                actionLabel={hasFilters ? "清除筛选" : undefined}
                onAction={hasFilters ? clearFilters : undefined}
              />
            ) : (
              <section
                aria-label="项目卡片"
                className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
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
                  />
                ))}
              </section>
            )}

            {data !== null && data.total > 0 ? (
              <OverviewPager
                total={data.total}
                page={page}
                pageSize={PAGE_SIZE}
                onPageChange={setPage}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}