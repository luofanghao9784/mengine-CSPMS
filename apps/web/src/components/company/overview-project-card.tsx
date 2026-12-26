import { buttonVariants } from "@/components/ui/button"
import { Progress, formatNumber } from "@lanyun/ui"
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"
import {
  Banknote,
  Bell,
  HardHat,
  MapPin,
  NotebookPen,
  ShieldCheck,
  Siren,
  Wallet,
} from "lucide-react"
import { cn } from "cn"

import { StatusTag } from "@/components/business/status-tag"
import { MOTION_STAGGER_MS, SpotlightCard, motionVars } from "@/components/motion"
import { Input } from "@/components/ui/input"
import {
  OVERVIEW_PROJECT_STATUS_LABELS,
  type CompanyOverviewProject,
} from "@/lib/api/company-overview"
import { updateContractAmount, type UpdateSupervisionFeeProgress } from "@/lib/api/company-projects"

import { navigateToProjectHome } from "@/app/project-navigation"

import { buildSparkline } from "./overview-hero"
import {
  formatSupervisionFeeProgress,
  parseSupervisionFeeProgressInput,
  supervisionFeeProgressEquals,
  supervisionFeeProgressInputValue,
} from "./supervision-fee-progress"

export const POSITION_LABELS: Record<string, string> = {
  chief_supervisor: "总监",
  prof_supervisor: "专业监理",
  safety_supervisor: "安全监理",
  inspector: "监理员",
  external: "外部",
}

export type OverviewProjectCardProps = {
  project: CompanyOverviewProject
  pathname: string
  reducedMotion: boolean
  /** 网格中的位置，用于错开入场时间 */
  index: number
  /** 持有 `company.project.manage` 的管理员才显示「点击修改」。 */
  canManage: boolean
  updateSupervisionFeeProgress: UpdateSupervisionFeeProgress
  onAmountSaved?: () => void
}

export function shouldUseInAppNavigation(event: MouseEvent<HTMLAnchorElement>): boolean {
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

/**
 * 周期进度只按服务端给的开工天数 / 起止日期折算。
 * 没有结束日期时返回 null：卡片只画底轨，不猜工期。
 */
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

/** 比例字段转数字；非法值按无数据处理。 */
function ratioNumber(value: string | null): number | null {
  if (value === null) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

/**
 * 建设进度 / 投资进度圆环：64px、线宽 7、橙到深橙渐变、圆头；无数据只留底轨。
 * 百分比放在圈的正中，底轨用比卡片背景更深的灰，浅色与深色都可辨认。
 */
function ProgressRing({
  kind,
  label,
  value,
}: {
  kind: "construction" | "investment"
  label: string
  value: string | null
}) {
  const numeric = ratioNumber(value)
  const clamped = numeric === null ? 0 : Math.min(100, Math.max(0, numeric))
  const size = 64
  const strokeWidth = 7
  const radius = (size - strokeWidth) / 2
  const center = size / 2
  const circumference = 2 * Math.PI * radius
  const gradientId = `overview-ring-gradient-${kind}`

  return (
    <div
      data-slot="overview-progress"
      data-progress-kind={kind}
      data-has-value={numeric === null ? "false" : "true"}
      className="flex items-center gap-2 rounded-lg bg-muted p-2 dark:bg-white/[0.04]"
    >
      <div
        data-slot="overview-progress-ring"
        className="relative size-16 shrink-0"
      >
        <svg
          aria-hidden="true"
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="block size-16"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--ly-blue-bright)" />
              <stop offset="1" stopColor="var(--ly-blue-action)" />
            </linearGradient>
          </defs>
          <circle
            data-slot="overview-progress-track"
            className="stroke-ink-200 dark:stroke-white/[0.16]"
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            strokeWidth={strokeWidth}
          />
          {numeric === null ? null : (
            <circle
              data-slot="overview-progress-value"
              data-progress-kind={kind}
              stroke={`url(#${gradientId})`}
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={(circumference * (1 - clamped / 100))}
              transform={`rotate(-90 ${center} ${center})`}
            />
          )}
        </svg>
        <span
          data-slot="overview-progress-center"
          data-has-value={numeric === null ? "false" : "true"}
          className={cn(
            "overview-progress-center absolute inset-0 flex items-center justify-center",
            numeric === null
              ? "ly-footnote font-medium text-muted-foreground"
              : "text-ink-900 dark:text-white",
          )}
        >
          {numeric === null ? (
            <span>未填</span>
          ) : (
            <>
              <b className="ly-large-title leading-none font-semibold tracking-[-0.02em]">
                {Math.round(clamped)}
              </b>
              <small className="ml-px ly-caption leading-none font-medium">%</small>
            </>
          )}
        </span>
      </div>
      <div className="min-w-0">
        <b className="block ly-body leading-[1.4] font-medium tnum">{label}</b>
        <span className="ly-caption leading-[1.4] text-muted-foreground">
          {numeric === null ? "暂无进度数据" : "已完成比例"}
        </span>
      </div>
    </div>
  )
}

function MetricChip({
  tone,
  children,
}: {
  tone: "bad" | "ok" | "neutral"
  children: ReactNode
}) {
  return (
    <span
      className={cn(
        "ml-1 rounded-full px-1 py-px ly-caption font-medium",
        tone === "bad" && "bg-tone-rose-bg text-tone-rose-fg",
        tone === "ok" && "bg-tone-emerald-bg text-tone-emerald-fg",
        tone === "neutral" && "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  )
}

function LogMetric({
  metric,
  project,
}: {
  metric: "supervisionLog" | "safetyLog"
  project: CompanyOverviewProject
}) {
  const Icon = metric === "supervisionLog" ? NotebookPen : ShieldCheck
  const label = metric === "supervisionLog" ? "监理日志" : "安全日志"
  const count = project[metric]
  const days = project.daysSinceStart
  return (
    <div data-slot="overview-metric" data-metric={metric} className="rounded-lg border border-border px-2 py-2">
      <span className="flex items-center gap-1 ly-footnote text-muted-foreground">
        <Icon aria-hidden="true" className="size-[13px]" />
        {label}
      </span>
      <div className="mt-1 ly-body-strong font-semibold tnum">{count}/{days}天</div>
      <div aria-hidden="true" className="mt-1">
        <Progress value={days ? Math.min(100, count / days * 100) : 0} />
      </div>
    </div>
  )
}

function mutationErrorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后重试"
}

/**
 * 监理合同金额和进度款：真实值按千分位显示，管理员可在卡片内「点击修改」。
 * 显示与保存都用十进制字符串；输入非法时只给行内提示，不发请求。
 */
function ProjectAmountMetric({
  project, canManage, updateSupervisionFeeProgress, onAmountSaved, contract = false,
}: Pick<OverviewProjectCardProps, "project" | "canManage" | "updateSupervisionFeeProgress" | "onAmountSaved"> & {
  contract?: boolean
}) {
  const label = contract ? "监理合同金额" : "监理费进度款"
  const Icon = contract ? Banknote : Wallet
  const saved = contract ? project.contractAmount : project.supervisionFeeProgress
  const [value, setValue] = useState(saved)
  const validAmount = value === null || parseSupervisionFeeProgressInput(value).ok
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const skipBlurRef = useRef(false)

  useEffect(() => {
    setValue(saved)
  }, [saved])

  const beginEdit = () => {
    if (!canManage || savingRef.current) return
    skipBlurRef.current = false
    setDraft(value === null || !validAmount ? value ?? "" : supervisionFeeProgressInputValue(value))
    setError(undefined)
    setEditing(true)
  }

  // 关闭输入框会让已聚焦的 input 卸载并触发 blur；先标记跳过，避免同一次操作再发一次请求。
  const stopEditing = () => {
    skipBlurRef.current = true
    setEditing(false)
  }

  const cancelEdit = () => {
    stopEditing()
    setDraft("")
    setError(undefined)
  }

  const commit = async () => {
    // 同步防重入：Enter、失焦与重复回车可能在同一个更新周期内触发。
    if (savingRef.current) return
    const parsed = parseSupervisionFeeProgressInput(draft)
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }
    const clearing = draft === "" && contract
    const unchanged = value === null ? draft === "" : !clearing && validAmount && supervisionFeeProgressEquals(parsed.value, value)
    if (unchanged || value === draft) {
      stopEditing()
      setDraft("")
      setError(undefined)
      return
    }
    const previous = value
    // 已填写的进度款沿用原有清空归零规则，合同金额可清空为未填。
    const payload = parsed.value === "0" ? "0.00" : parsed.value
    savingRef.current = true
    setSaving(true)
    setError(undefined)
    try {
      const result = contract
        ? await updateContractAmount(project.id, clearing ? null : payload)
        : await updateSupervisionFeeProgress(project.id, { supervisionFeeProgress: payload })
      if (!result.ok) {
        setValue(previous)
        setError(mutationErrorMessage(result.error))
        stopEditing()
        return
      }
      setValue("contractAmount" in result.data ? result.data.contractAmount : result.data.supervisionFeeProgress)
      onAmountSaved?.()
      stopEditing()
      setDraft("")
      setError(undefined)
    } catch (caught: unknown) {
      setValue(previous)
      setError(
        caught instanceof Error && caught.message.length > 0
          ? caught.message
          : "操作失败，请稍后重试",
      )
      stopEditing()
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <div
      data-slot="overview-metric"
      data-metric={contract ? "contractAmount" : "feeProgress"}
      role={canManage && !editing ? "button" : undefined}
      tabIndex={canManage && !editing ? 0 : undefined}
      aria-label={canManage && !editing ? `修改${label}` : undefined}
      className={cn(
        "rounded-lg border border-border px-2 py-2 transition-colors hover:border-brand-500/40 hover:bg-brand-50 dark:hover:bg-accent",
        canManage && !editing ? "cursor-pointer" : undefined,
      )}
      onClick={() => {
        if (!editing) beginEdit()
      }}
      onKeyDown={(event) => {
        if (!editing && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault()
          beginEdit()
        }
      }}
    >
      <span className="flex flex-wrap items-center gap-1 ly-footnote leading-[1.5] text-muted-foreground">
        <span className="flex items-center gap-1">
          <Icon aria-hidden="true" className="size-[13px] shrink-0" />
          {label}
        </span>
        {canManage && !editing ? (
          <span className={buttonVariants({ variant: "outline", size: "xs", className: "ml-auto text-foreground" })}>
            {contract ? "修改合同" : "点击修改"}
          </span>
        ) : null}
      </span>
      {editing ? (
        <div className="mt-1">
          <Input
            aria-label={label}
            aria-invalid={error !== undefined}
            autoFocus
            inputMode="decimal"
            value={draft}
            disabled={saving}
            className="h-7 border-brand-500 px-1 ly-body font-semibold tracking-[-0.01em] tnum dark:bg-ink-900/40"
            onChange={(event) => {
              setDraft(event.target.value)
              if (error !== undefined) setError(undefined)
            }}
            onBlur={() => {
              if (skipBlurRef.current) {
                skipBlurRef.current = false
                return
              }
              void commit()
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                void commit()
              } else if (event.key === "Escape") {
                event.preventDefault()
                cancelEdit()
              }
            }}
          />
        </div>
      ) : (
        <div className="mt-1 flex items-center ly-headline font-semibold tracking-[-0.01em] tnum">
          <span data-slot={contract ? "overview-contract-value" : "overview-fee-progress-value"} className="break-all">
            {value === null ? "未填" : validAmount ? formatSupervisionFeeProgress(value) : `${value}（未计入）`}
          </span>
        </div>
      )}
      {error === undefined ? null : (
        <p role="alert" className="mt-1 ly-caption leading-[1.4] text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export function OverviewProjectCard({
  project,
  pathname,
  reducedMotion,
  index,
  canManage,
  updateSupervisionFeeProgress,
  onAmountSaved,
}: OverviewProjectCardProps) {
  const statusLabel = OVERVIEW_PROJECT_STATUS_LABELS[project.status]
  const inProgress = project.status === "in_progress"
  const chief = project.chiefSupervisor
  const periodPercent = projectPeriodPercent(project)
  const nonChiefPositions = project.positions.slice(0, 8).filter(
    (position) => position.position !== "chief_supervisor",
  )
  const workerSparkline = buildSparkline(project.workers.trend, 84, 22)

  return (
    <SpotlightCard
      data-slot="overview-project"
      spotlightColor="var(--ly-blue-soft)"
      spotlightSize={280}
      disabled={reducedMotion}
      className={cn(
        "overview-card group/card flex flex-col rounded-xl bg-card p-4 text-card-foreground",
        reducedMotion ? "" : "overview-enter",
      )}
      style={
        {
          ...motionVars("slow"),
          animationDelay: `${Math.min(index, 2) * MOTION_STAGGER_MS}ms`,
        } as CSSProperties
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="ly-headline font-semibold [overflow-wrap:anywhere]">
            <a
              href={`/projects/${project.id}/home`}
              data-slot="overview-project-link"
              className="text-foreground hover:text-primary hover:underline focus-visible:underline"
              onClick={(event) => {
                if (!shouldUseInAppNavigation(event)) return
                event.preventDefault()
                void navigateToProjectHome(project.id, pathname)
              }}
            >
              {project.name}
            </a>
          </h3>
        </div>
        <StatusTag
          status={statusLabel}
          className={cn(
            "h-6 rounded-full px-2 ring-0",
            inProgress && !reducedMotion ? "overview-status-pulse" : undefined,
          )}
        />
      </div>

      <div className="mt-3 mb-3 grid grid-cols-2 gap-2">
        <ProgressRing kind="construction" label="建设进度" value={project.constructionProgress} />
        <ProgressRing kind="investment" label="投资进度" value={project.investmentProgress} />
      </div>

      <dl className="overview-facts grid gap-3 ly-footnote">
        <div className="col-span-full">
          <dt className="text-muted-foreground">项目周期</dt>
          <dd className="mt-px ly-body font-medium tnum">
            {project.startDate} 至 {project.endDate ?? "未定"}
          </dd>
          <span
            data-slot="overview-period-track"
            aria-hidden="true"
            className="mt-1 block h-1 overflow-hidden rounded bg-ink-200 dark:bg-white/[0.08]"
          >
            {periodPercent === null ? null : (
              <span
                data-slot="overview-period-fill"
                className={cn(
                  "block h-full rounded bg-gradient-to-r from-brand-400 to-brand-600",
                  reducedMotion ? "" : "overview-grow",
                )}
                style={
                  {
                    width: `${periodPercent}%`,
                    ...motionVars("slow"),
                  } as CSSProperties
                }
              />
            )}
          </span>
        </div>
        <div>
          <dt className="text-muted-foreground">开工天数</dt>
          <dd className="mt-px ly-body font-medium tnum">
            {project.daysSinceStart > 0 ? `已开工 ${project.daysSinceStart} 天` : "0 天"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">现场人员</dt>
          <dd className="mt-px ly-body font-medium tnum">{project.memberCount} 人</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">参建单位</dt>
          <dd className="mt-px ly-body font-medium tnum">{project.partyCount} 家</dd>
        </div>
      </dl>

      <div className="my-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div className="flex min-w-0 items-center gap-2">
          {chief === null ? null : (
            <span
              aria-hidden="true"
              className="flex size-[30px] shrink-0 items-center justify-center rounded-full bg-brand-600 ly-footnote font-semibold text-white"
            >
              {initialOf(chief.displayName)}
            </span>
          )}
          <div className="min-w-0">
            <p className="block ly-caption leading-[1.2] text-muted-foreground">总监</p>
            {/* 设计稿的姓名是行内 <b>，行盒被 14px 父级 strut 撑到 21px（14×1.5），这里显式对齐。 */}
            <p className="ly-body leading-[21px] font-medium [overflow-wrap:anywhere]">{chief?.displayName ?? "未指定"}</p>
          </div>
        </div>

        {nonChiefPositions.length === 0 ? null : (
          <ul
            aria-label={`${project.name}现场岗位`}
            data-slot="overview-positions"
            className="flex -space-x-1.5"
          >
            {nonChiefPositions.map((position) => {
              const positionLabel = POSITION_LABELS[position.position] ?? position.position
              return (
                <li
                  key={`${position.position}-${position.displayName}`}
                  data-tip={`${positionLabel} · ${position.displayName}`}
                  className="group/pos relative flex size-[26px] items-center justify-center rounded-full bg-ink-100 ly-caption font-medium text-ink-700 ring-2 ring-card transition-transform hover:z-10 hover:-translate-y-[3px] dark:bg-ink-800 dark:text-ink-200 dark:ring-ink-900"
                >
                  <span aria-hidden="true">{initialOf(position.displayName)}</span>
                  <span className="sr-only">{positionLabel}</span>
                  <span className="sr-only">{position.displayName}</span>
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute bottom-[130%] left-1/2 z-10 hidden -translate-x-1/2 rounded-md bg-ink-900 px-2 py-1 ly-footnote font-normal whitespace-nowrap text-white shadow-lg group-hover/pos:block"
                  >
                    {positionLabel} · {position.displayName}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div
          data-slot="overview-metric"
          data-metric="siteLocation"
          className="col-span-2 flex items-center justify-between gap-2 rounded-lg border border-border px-2 py-2 transition-colors hover:border-brand-500/40 hover:bg-brand-50 dark:hover:bg-accent"
        >
          <span className="flex items-center gap-1 ly-footnote leading-[1.5] whitespace-nowrap text-muted-foreground">
            <MapPin aria-hidden="true" className="size-[13px] shrink-0" />
            建设地点
          </span>
          <span
            className="min-w-0 text-right ly-body font-medium [overflow-wrap:anywhere]"
            data-hint={project.siteLocation ?? undefined}
          >
            {project.siteLocation ?? "未填"}
          </span>
        </div>

        {project.positions.some(person => person.recordCount !== undefined) && (
          <details className="col-span-2 rounded-lg border border-border px-2 py-2 ly-footnote">
            <summary className="cursor-pointer font-medium">现场人员填写明细（{project.positions.length} 人）</summary>
            <ul className="mt-2 max-h-56 space-y-2 overflow-y-auto">
              {project.positions.map((person, index) => (
                <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span>{POSITION_LABELS[person.position] ?? person.position} · {person.displayName}</span>
                  <span className="tnum text-muted-foreground">
                    填写 {person.recordCount} 条 · {person.recordDays} 天
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-muted-foreground">按记录日期去重。项目总数还包含已离场人员的记录。</p>
          </details>
        )}
        <LogMetric metric="supervisionLog" project={project} />
        <LogMetric metric="safetyLog" project={project} />

        <div
          data-slot="overview-metric"
          data-metric="recordTotal"
          className="col-span-2 flex items-center justify-between rounded-lg border border-border px-2 py-2 ly-footnote text-muted-foreground"
          title="按项目统计每日记录，包含已离场人员，不含暂存和作废记录"
        >
          <span>填写记录总条数</span>
          <span className="tnum font-medium text-foreground">{formatNumber(project.recordTotal)}</span>
        </div>

        <div
          data-slot="overview-metric"
          data-metric="hazards"
          className="rounded-lg border border-border px-2 py-2 transition-colors hover:border-brand-500/40 hover:bg-brand-50 dark:hover:bg-accent"
        >
          <span className="flex items-center gap-1 ly-footnote leading-[1.5] whitespace-nowrap text-muted-foreground">
            <Siren aria-hidden="true" className="size-[13px] shrink-0" />
            危大工程
          </span>
          <div className="mt-1 flex items-center ly-headline font-semibold tracking-[-0.01em] tnum">
            {project.hazards.total}
            <small className="ml-1 ly-caption font-normal text-muted-foreground">项</small>
            {project.hazards.active > 0 ? (
              <MetricChip tone="bad">{project.hazards.active} 在施</MetricChip>
            ) : (
              <MetricChip tone="ok">无在施</MetricChip>
            )}
          </div>
        </div>

        <div
          data-slot="overview-metric"
          data-metric="events"
          className="rounded-lg border border-border px-2 py-2 transition-colors hover:border-brand-500/40 hover:bg-brand-50 dark:hover:bg-accent"
        >
          <span className="flex items-center gap-1 ly-footnote leading-[1.5] whitespace-nowrap text-muted-foreground">
            <Bell aria-hidden="true" className="size-[13px] shrink-0" />
            事件处理
          </span>
          <div className="mt-1 flex items-center ly-headline font-semibold tracking-[-0.01em] tnum">
            {project.events.handled}
            <small className="ml-1 ly-caption font-normal text-muted-foreground">已处理</small>
            {project.events.pending > 0 ? (
              <MetricChip tone="bad">{project.events.pending} 待办</MetricChip>
            ) : null}
          </div>
        </div>

        <ProjectAmountMetric
          contract
          project={project}
          canManage={canManage}
          updateSupervisionFeeProgress={updateSupervisionFeeProgress}
          onAmountSaved={onAmountSaved}
        />
        <ProjectAmountMetric
          project={project}
          canManage={canManage}
          updateSupervisionFeeProgress={updateSupervisionFeeProgress}
          onAmountSaved={onAmountSaved}
        />

        <div
          data-slot="overview-metric"
          data-metric="workers"
          className="col-span-2 flex items-center justify-between gap-2 rounded-lg border border-border px-2 py-2 transition-colors hover:border-brand-500/40 hover:bg-brand-50 dark:hover:bg-accent"
        >
          <span className="flex items-center gap-1 ly-footnote leading-[1.5] whitespace-nowrap text-muted-foreground">
            <HardHat aria-hidden="true" className="size-[13px] shrink-0" />
            施工人数
            <em className="ly-caption not-italic opacity-80">近 12 周</em>
          </span>
          {workerSparkline === null ? null : (
            <svg
              data-slot="overview-worker-sparkline"
              aria-hidden="true"
              width="84"
              height="22"
              viewBox="0 0 84 22"
              className="shrink-0"
            >
              <path
                className={cn(
                  "fill-none stroke-brand-500 [stroke-width:1.5]",
                  reducedMotion ? "" : "overview-sparkline-draw",
                )}
                d={workerSparkline.line}
              />
            </svg>
          )}
          <span className="ly-headline font-semibold tracking-[-0.01em] whitespace-nowrap tnum">
            {project.workers.count}
            <small className="ml-1 ly-caption font-normal text-muted-foreground">人</small>
          </span>
        </div>
      </div>
    </SpotlightCard>
  )
}
