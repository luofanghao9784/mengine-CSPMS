import { useEffect, useMemo, useState, type MouseEvent } from "react"
import {
  AlertTriangle,
  Building2,
  CalendarDays,
  ClipboardCheck,
  FolderKanban,
  Handshake,
  HardHat,
  MapPin,
  Search,
  Users,
} from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { CardGridSkeleton } from "@/components/business/skeletons"
import { StatusTag } from "@/components/business/status-tag"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useReducedMotion } from "@/components/motion/useReducedMotion"
import { usePathname } from "@/components/shell/shell-state"
import {
  OVERVIEW_PROJECT_STATUSES,
  OVERVIEW_PROJECT_STATUS_LABELS,
  listCompanyOverview,
  type CompanyOverview,
  type CompanyOverviewProject,
  type CompanyOverviewQuery,
  type OverviewMetricKey,
  type OverviewProjectStatus,
} from "@/lib/api/company-overview"
import type { ApiResult } from "@/lib/api/client"

import { navigateToProjectHome } from "@/app/project-navigation"

export type CompanyOverviewPageApi = {
  listCompanyOverview: (query: CompanyOverviewQuery) => Promise<ApiResult<CompanyOverview>>
}

const defaultApi: CompanyOverviewPageApi = { listCompanyOverview }

const PAGE_SIZE = 10
const ALL_STATUS_VALUE = "__all__"

const POSITION_LABELS: Record<string, string> = {
  chief_supervisor: "总监",
  prof_supervisor: "专业监理",
  safety_supervisor: "安全监理",
  inspector: "监理员",
  external: "外部",
}

const METRIC_DEFINITIONS: Record<OverviewMetricKey, { label: string; hint: string }> = {
  siteLocation: { label: "建设地点", hint: "待项目档案模块接入" },
  supervisionLog: { label: "监理日志（已填/应填）", hint: "待每日记录模块接入" },
  safetyLog: { label: "安全日志（已填/应填）", hint: "待每日记录模块接入" },
  hazardousWorks: { label: "危大工程", hint: "待危大管理模块接入" },
  eventHandling: { label: "事件处理", hint: "待事件提醒模块接入" },
  investmentProgress: { label: "投资进度", hint: "待造价模块接入" },
  contractAmount: { label: "监理合同金额", hint: "待合同模块接入" },
  constructionProgress: { label: "建设进度", hint: "待施工进度模块接入" },
  feeProgress: { label: "监理费进度款", hint: "待合同模块接入" },
  workerCount: { label: "施工人数", hint: "待施工人员模块接入" },
}

type LoadState = "loading" | "ready" | "empty" | "error"

type OverviewCountKey = "total" | "negotiating" | "inProgress" | "closing"

const COUNT_CARDS: ReadonlyArray<{
  key: OverviewCountKey
  label: string
  icon: typeof FolderKanban
}> = [
  { key: "total", label: "三态项目合计", icon: FolderKanban },
  { key: "negotiating", label: "商议中", icon: Handshake },
  { key: "inProgress", label: "进行中", icon: HardHat },
  { key: "closing", label: "结束申请中", icon: ClipboardCheck },
]

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "请稍后重试"
}

function shouldUseInAppNavigation(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.defaultPrevented &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

function CountCard({
  label,
  value,
  icon: Icon,
}: {
  label: string
  value: number
  icon: typeof FolderKanban
}) {
  return (
    <Card size="sm" data-slot="overview-count">
      <CardContent className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
        </div>
        <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="size-4" aria-hidden="true" />
        </span>
      </CardContent>
    </Card>
  )
}

function ProjectCard({
  project,
  motionClass,
  pathname,
}: {
  project: CompanyOverviewProject
  motionClass: string
  pathname: string
}) {
  const chief = project.chiefSupervisor
  return (
    <Card data-slot="overview-project" className={motionClass}>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="truncate">
              <a
                href={`/projects/${project.id}/home`}
                data-slot="overview-project-link"
                className="hover:text-primary hover:underline focus-visible:underline focus-visible:outline-none"
                onClick={(event) => {
                  if (!shouldUseInAppNavigation(event)) return
                  event.preventDefault()
                  void navigateToProjectHome(project.id, pathname)
                }}
              >
                {project.name}
              </a>
            </CardTitle>
            <CardDescription className="mt-1 flex items-center gap-1.5">
              <span className="tabular-nums">{project.code}</span>
            </CardDescription>
          </div>
          <StatusTag status={OVERVIEW_PROJECT_STATUS_LABELS[project.status]} />
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
          <div>
            <dt className="text-muted-foreground">项目周期</dt>
            <dd className="mt-0.5 tabular-nums">
              {project.startDate} 至 {project.endDate ?? "未定"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">开工天数</dt>
            <dd className="mt-0.5 tabular-nums">
              {project.daysSinceStart > 0 ? `已开工 ${project.daysSinceStart} 天` : "尚未开工"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">现场人员</dt>
            <dd className="mt-0.5 tabular-nums">{project.memberCount} 人</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">参建单位</dt>
            <dd className="mt-0.5 tabular-nums">{project.partyCount} 家</dd>
          </div>
        </dl>

        <div className="flex flex-col gap-1.5 text-xs">
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Users className="size-3.5" aria-hidden="true" />
            <span>总监</span>
          </div>
          <p className="font-medium">{chief?.displayName ?? "未指定"}</p>
        </div>

        <div className="flex flex-col gap-1.5 text-xs" data-slot="overview-positions">
          <p className="text-muted-foreground">现场岗位</p>
          {project.positions.length === 0 ? (
            <p className="text-muted-foreground">暂无在职岗位</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5" aria-label={`${project.name}现场岗位`}>
              {project.positions.map((position) => (
                <li
                  key={`${position.position}-${position.displayName}`}
                  className="rounded-md bg-muted px-2 py-1"
                >
                  <span className="text-muted-foreground">
                    {POSITION_LABELS[position.position] ?? position.position}
                  </span>
                  <span className="ml-1">{position.displayName}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-dashed bg-muted/30 p-3">
          <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <MapPin className="size-3.5" aria-hidden="true" />
            待接入指标
          </p>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
            {project.pendingMetrics.map((metric) => {
              const definition = METRIC_DEFINITIONS[metric]
              return (
                <div
                  key={metric}
                  data-slot="pending-metric"
                  data-metric={metric}
                  title={definition.hint}
                  className="flex min-w-0 items-baseline justify-between gap-2"
                >
                  <dt className="truncate text-muted-foreground">{definition.label}</dt>
                  <dd className="shrink-0 text-muted-foreground">待接入</dd>
                </div>
              )
            })}
          </dl>
        </div>
      </CardContent>
    </Card>
  )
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

  const motionClass = useMemo(
    () =>
      reducedMotion
        ? ""
        : "motion-safe:transition-shadow motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.2,0.8,0.2,1)] hover:shadow-sm",
    [reducedMotion],
  )

  const counts = data?.counts
  const hasFilters = appliedQ.length > 0 || statusFilter !== ALL_STATUS_VALUE

  const clearFilters = () => {
    setNameInput("")
    setAppliedQ("")
    setStatusFilter(ALL_STATUS_VALUE)
    setPage(1)
  }

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Building2 className="size-5" aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-heading text-lg font-semibold">项目总览</h2>
            <p className="text-xs text-muted-foreground">
              {data?.tenant.name ?? "正在读取公司信息…"}
            </p>
          </div>
        </div>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CalendarDays className="size-3.5" aria-hidden="true" />
          只统计商议中、进行中与结束申请中的项目
        </p>
      </header>

      {loadState === "loading" ? (
        <div data-slot="overview-skeleton" aria-busy="true" className="flex flex-col gap-5">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Card key={index} size="sm">
                <CardContent className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-3 w-20" />
                    <Skeleton className="h-7 w-12" />
                  </div>
                  <Skeleton className="size-9 rounded-lg" />
                </CardContent>
              </Card>
            ))}
          </div>
          <CardGridSkeleton />
        </div>
      ) : loadState === "error" ? (
        <div
          role="alert"
          data-slot="overview-error"
          className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-14 text-center"
        >
          <AlertTriangle className="size-6 text-destructive" aria-hidden="true" />
          <div>
            <p className="text-sm font-medium">项目总览加载失败</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {loadError ?? "请稍后重试。"}
            </p>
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
          {counts === undefined ? null : (
            <section aria-label="项目状态计数" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {COUNT_CARDS.map((card) => (
                <CountCard
                  key={card.key}
                  label={card.label}
                  value={counts[card.key]}
                  icon={card.icon}
                />
              ))}
            </section>
          )}

          <div className="flex flex-wrap items-end justify-between gap-3">
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                setPage(1)
                setAppliedQ(nameInput.trim())
              }}
            >
              <div className="space-y-1">
                <label htmlFor="overview-project-q" className="text-xs text-muted-foreground">
                  项目名称
                </label>
                <Input
                  id="overview-project-q"
                  value={nameInput}
                  placeholder="按项目名称筛选"
                  className="w-56"
                  onChange={(event) => setNameInput(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="overview-project-status"
                  className="text-xs text-muted-foreground"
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
                  <SelectTrigger id="overview-project-status" className="w-40">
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
              <Button type="submit" size="sm" variant="outline">
                <Search className="size-3.5" aria-hidden="true" />
                查询
              </Button>
              {hasFilters ? (
                <Button type="button" size="sm" variant="ghost" onClick={clearFilters}>
                  清除筛选
                </Button>
              ) : null}
            </form>
            <p className="text-xs text-muted-foreground tnum">
              {data === null ? "" : `共 ${data.total} 个项目`}
            </p>
          </div>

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
              className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3"
            >
              {data?.projects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  motionClass={motionClass}
                  pathname={pathname}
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
  )
}