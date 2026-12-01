import { type CSSProperties, useEffect, useState } from "react"
import { AlertTriangle, ArrowRight, Search } from "lucide-react"
import { cn } from "cn"

import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { CardGridSkeleton } from "@/components/business/skeletons"
import {
  MOTION_STAGGER_MS,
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
import type { ApiResult } from "@/lib/api/client"

import { OverviewHero } from "./overview-hero"
import { OverviewProjectCard } from "./overview-project-card"
import "./overview.css"

export type CompanyOverviewPageApi = {
  listCompanyOverview: (query: CompanyOverviewQuery) => Promise<ApiResult<CompanyOverview>>
}

const defaultApi: CompanyOverviewPageApi = { listCompanyOverview }

const PAGE_SIZE = 10
const ALL_STATUS_VALUE = "__all__"

type LoadState = "loading" | "ready" | "empty" | "error"

const REVEAL_DURATION = motionVars("reveal")["--motion-duration"]

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "请稍后重试"
}

export function CompanyOverviewPage({ api = defaultApi }: { api?: CompanyOverviewPageApi }) {
  const pathname = usePathname()
  const reducedMotion = useReducedMotion()

  const [page, setPage] = useState(1)
  const [nameInput, setNameInput] = useState("")
  const [appliedQ, setAppliedQ] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>(ALL_STATUS_VALUE)
  const [data, setData] = useState<CompanyOverview | null>(null)
  const [loadState, setLoadState] = useState<LoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    let active = true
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
  }, [api, page, appliedQ, statusFilter, refreshKey])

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
            gap={22}
            baseColor="#2c3442"
            activeColor="#e5671a"
            proximity={150}
            strength={0.7}
          />
        </div>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-48 -left-24 size-[560px] rounded-full bg-brand-600/25 blur-[120px]"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-52 -right-28 size-[480px] rounded-full bg-brand-600/15 blur-[120px]"
        />
      </div>

      <div className="relative z-10 flex flex-col gap-4">
        <OverviewHero
          tenantName={data?.tenant.name ?? null}
          counts={data?.counts ?? null}
          trend={data?.trend ?? null}
          loading={loadState === "loading"}
          reducedMotion={reducedMotion}
        />

        {loadState === "error" ? (
          <div
            role="alert"
            data-slot="overview-error"
            className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-card/60 px-6 py-14 text-center dark:bg-ink-900/40"
          >
            <AlertTriangle className="size-6 text-destructive" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium">项目总览加载失败</p>
              <p className="mt-1 text-xs text-muted-foreground">{loadError ?? "请稍后重试。"}</p>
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
                "flex flex-wrap items-center gap-2.5 rounded-xl bg-card p-2.5 ring-1 ring-foreground/10 shadow-sm dark:bg-ink-900/55 dark:ring-white/10 dark:backdrop-blur-md",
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
                <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-2.5 dark:bg-ink-900/40">
                  <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <label
                    htmlFor="overview-project-q"
                    className="text-[13px] font-medium whitespace-nowrap"
                  >
                    项目名称
                  </label>
                  <input
                    id="overview-project-q"
                    value={nameInput}
                    placeholder="按项目名称筛选"
                    className="h-8 w-40 border-0 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground focus-visible:outline-none"
                    onChange={(event) => setNameInput(event.target.value)}
                  />
                </div>

                <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-2.5 dark:bg-ink-900/40">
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
                      setStatusFilter(value ?? ALL_STATUS_VALUE)
                      setPage(1)
                    }}
                  >
                    <SelectTrigger
                      id="overview-project-status"
                      className="h-8 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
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

                <div
                  data-slot="overview-status-segments"
                  role="group"
                  aria-label="项目状态快捷筛选"
                  className="flex items-center rounded-lg bg-muted p-0.5"
                >
                  {[
                    { value: ALL_STATUS_VALUE, label: "全部" },
                    ...OVERVIEW_PROJECT_STATUSES.map((status) => ({
                      value: status,
                      label: OVERVIEW_PROJECT_STATUS_LABELS[status],
                    })),
                  ].map((option) => {
                    const active = statusFilter === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        data-status={option.value}
                        aria-pressed={active}
                        onClick={() => {
                          setStatusFilter(option.value)
                          setPage(1)
                        }}
                        className={cn(
                          "h-7 rounded-md px-2.5 text-[12px] whitespace-nowrap transition-colors",
                          active
                            ? "bg-card font-medium text-foreground shadow-sm dark:bg-ink-700"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {option.label}
                      </button>
                    )
                  })}
                </div>

                <Magnet
                  padding={40}
                  maxOffset={6}
                  strength={4}
                  className="shrink-0"
                  disabled={reducedMotion}
                >
                  <Button type="submit" className="group/query h-9 px-4">
                    查询
                    <ArrowRight
                      aria-hidden="true"
                      className="size-4 group-hover/query:translate-x-0.5"
                      style={{ transition: cssTransition("transform", "fast") }}
                    />
                  </Button>
                </Magnet>

                <button
                  type="button"
                  disabled={!hasFilters}
                  className="inline-flex h-8 shrink-0 items-center rounded-lg px-2.5 text-[13px] text-brand-700 transition-colors hover:text-brand-800 disabled:cursor-not-allowed disabled:text-muted-foreground dark:text-brand-300 dark:hover:text-brand-200 dark:disabled:text-muted-foreground"
                  onClick={clearFilters}
                >
                  清除筛选
                </button>
              </form>

              <p
                data-slot="overview-result-summary"
                className="ml-auto text-xs text-muted-foreground tnum"
              >
                {data === null
                  ? ""
                  : `共 ${data.total} 个项目 · 本页 ${data.projects.length} 个`}
              </p>
            </section>

            {loadState === "empty" ? (
              <EmptyState
                title="暂无项目"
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
                  />
                ))}
              </section>
            )}

            {data !== null && data.total > 0 ? (
              <Pagination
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