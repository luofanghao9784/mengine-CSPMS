import { type CSSProperties, type MouseEvent } from "react"
import { Layers, Users } from "lucide-react"
import { cn } from "cn"

import { StatusTag } from "@/components/business/status-tag"
import { MOTION_STAGGER_MS, SpotlightCard, motionVars } from "@/components/motion"
import {
  OVERVIEW_PROJECT_STATUS_LABELS,
  type CompanyOverviewProject,
  type OverviewMetricKey,
} from "@/lib/api/company-overview"

import { navigateToProjectHome } from "@/app/project-navigation"

export const POSITION_LABELS: Record<string, string> = {
  chief_supervisor: "总监",
  prof_supervisor: "专业监理",
  safety_supervisor: "安全监理",
  inspector: "监理员",
  external: "外部",
}

export const METRIC_DEFINITIONS: Record<OverviewMetricKey, { label: string; hint: string }> = {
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

export type OverviewProjectCardProps = {
  project: CompanyOverviewProject
  pathname: string
  reducedMotion: boolean
  /** 网格中的位置，用于错开入场时间 */
  index: number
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

const DAY_MS = 24 * 60 * 60 * 1000

/** 入场用 reveal，悬停等微交互仍走 slow；两个时长都从令牌取，不写毫秒。 */
const REVEAL_DURATION = motionVars("reveal")["--motion-duration"]

/** 周期进度只按服务端给的开工天数 / 起止日期折算，没有结束日期就不显示。 */
export function projectPeriodPercent(project: CompanyOverviewProject): number | null {
  if (project.endDate === null) return null
  const start = Date.parse(`${project.startDate}T00:00:00Z`)
  const end = Date.parse(`${project.endDate}T00:00:00Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  const totalDays = (end - start) / DAY_MS
  if (totalDays <= 0) return project.daysSinceStart > 0 ? 100 : 0
  const percent = Math.round((project.daysSinceStart / totalDays) * 100)
  return Math.min(100, Math.max(0, percent))
}

const initialOf = (name: string): string => Array.from(name.trim())[0] ?? "?"

function PendingMetrics({
  metrics,
  reducedMotion,
}: {
  metrics: OverviewMetricKey[]
  reducedMotion: boolean
}) {
  if (metrics.length === 0) return null

  return (
    <div
      data-slot="overview-pending"
      className="relative overflow-hidden rounded-lg border border-dashed border-ink-300 p-3 dark:border-white/15"
    >
      <p className="flex items-center gap-1.5 text-[13px] font-semibold">
        <Layers aria-hidden="true" className="size-3.5 text-brand-600 dark:text-brand-400" />
        {metrics.length} 项指标待接入
      </p>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        对应模块产生数据后自动汇总
      </p>
      <div aria-hidden="true" className="mt-2 flex flex-col gap-1.5">
        {[88, 70, 52].map((width) => (
          <span
            key={width}
            className={cn("block h-2 rounded", reducedMotion ? "bg-muted" : "overview-shimmer")}
            style={{ width: `${width}%` }}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {metrics.map((metric) => {
          const definition = METRIC_DEFINITIONS[metric]
          return (
            <span
              key={metric}
              data-slot="pending-metric"
              data-metric={metric}
              title={definition.hint}
              className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
            >
              {definition.label}
            </span>
          )
        })}
      </div>
    </div>
  )
}

export function OverviewProjectCard({
  project,
  pathname,
  reducedMotion,
  index,
}: OverviewProjectCardProps) {
  const statusLabel = OVERVIEW_PROJECT_STATUS_LABELS[project.status]
  const inProgress = project.status === "in_progress"
  const chief = project.chiefSupervisor
  const periodPercent = projectPeriodPercent(project)

  return (
    <SpotlightCard
      data-slot="overview-project"
      spotlightColor="rgba(229, 103, 26, 0.16)"
      spotlightSize={280}
      disabled={reducedMotion}
      className={cn(
        "overview-card group/card flex flex-col gap-3.5 rounded-xl bg-card p-4 text-card-foreground ring-1 ring-foreground/10 shadow-sm dark:bg-ink-900/55 dark:ring-white/10 dark:backdrop-blur-md",
        reducedMotion ? "" : "overview-enter",
      )}
      style={
        {
          ...motionVars("slow"),
          "--overview-reveal": REVEAL_DURATION,
          animationDelay: `${index * MOTION_STAGGER_MS}ms`,
        } as CSSProperties
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold leading-snug tracking-[-0.01em]">
            <a
              href={`/projects/${project.id}/home`}
              data-slot="overview-project-link"
              className="transition-colors hover:text-primary focus-visible:underline focus-visible:outline-none"
              onClick={(event) => {
                if (!shouldUseInAppNavigation(event)) return
                event.preventDefault()
                void navigateToProjectHome(project.id, pathname)
              }}
            >
              {project.name}
            </a>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground tnum">{project.code}</p>
        </div>
        <StatusTag
          status={statusLabel}
          className={cn(inProgress && !reducedMotion ? "overview-status-pulse" : undefined)}
        />
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
        <div className="col-span-2">
          <dt className="text-muted-foreground">项目周期</dt>
          <dd className="mt-0.5 text-[13px] tnum">
            {project.startDate} 至 {project.endDate ?? "未定"}
          </dd>
          {periodPercent === null ? null : (
            <span
              aria-hidden="true"
              className="mt-1.5 block h-1 overflow-hidden rounded bg-ink-200 dark:bg-white/10"
            >
              <span
                data-slot="overview-period-fill"
                className={cn(
                  "block h-full rounded bg-gradient-to-r from-brand-400 to-brand-600",
                  reducedMotion ? "" : "overview-grow",
                )}
                style={
                  {
                    width: `${periodPercent}%`,
                    "--overview-width": `${periodPercent}%`,
                    ...motionVars("reveal"),
                  } as CSSProperties
                }
              />
            </span>
          )}
        </div>
        <div>
          <dt className="text-muted-foreground">开工天数</dt>
          <dd className="mt-0.5 text-[13px] tnum">
            {project.daysSinceStart > 0 ? `已开工 ${project.daysSinceStart} 天` : "尚未开工"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">现场人员 / 参建单位</dt>
          <dd className="mt-0.5 text-[13px] tnum">
            <span>{project.memberCount} 人</span>
            <span aria-hidden="true"> · </span>
            <span>{project.partyCount} 家</span>
          </dd>
        </div>
      </dl>

      <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
        <div className="flex min-w-0 items-center gap-2">
          {chief === null ? null : (
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[11px] font-semibold text-white"
            >
              {initialOf(chief.displayName)}
            </span>
          )}
          <div className="min-w-0">
            <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <Users aria-hidden="true" className="size-3" />
              总监
            </p>
            <p className="truncate text-[13px] font-medium">{chief?.displayName ?? "未指定"}</p>
          </div>
        </div>

        <div data-slot="overview-positions" className="flex flex-col items-end gap-1">
          <span className="text-[11px] text-muted-foreground">现场岗位</span>
          {project.positions.length === 0 ? (
            <span className="text-xs text-muted-foreground">暂无在职岗位</span>
          ) : (
            <ul aria-label={`${project.name}现场岗位`} className="flex -space-x-1.5">
              {project.positions.map((position) => {
                const positionLabel = POSITION_LABELS[position.position] ?? position.position
                return (
                  <li
                    key={`${position.position}-${position.displayName}`}
                    data-tip={`${positionLabel} · ${position.displayName}`}
                    className="group/pos relative flex size-6 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-foreground ring-2 ring-card dark:bg-ink-800 dark:ring-ink-900"
                  >
                    <span aria-hidden="true">{initialOf(position.displayName)}</span>
                    <span className="sr-only">{positionLabel}</span>
                    <span className="sr-only">{position.displayName}</span>
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-ink-900 px-2 py-1 text-[11px] font-normal text-ink-50 shadow-lg group-hover/pos:block"
                    >
                      {positionLabel} · {position.displayName}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>

      <PendingMetrics metrics={project.pendingMetrics} reducedMotion={reducedMotion} />
    </SpotlightCard>
  )
}