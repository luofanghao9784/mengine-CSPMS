import { Loader } from "@lanyun/ui"
import { type CSSProperties } from "react"
import {
  ClipboardCheck,
  FolderKanban,
  HardHat,
  type LucideIcon,
} from "lucide-react"
import { cn } from "cn"

import {
  CountUp,
  DotGrid,
  MOTION_STAGGER_MS,
  SpotlightCard,
  motionVars,
} from "@/components/motion"
import type {
  CompanyOverview,
  CompanyOverviewTrend,
  OverviewProjectStatus,
} from "@/lib/api/company-overview"

export type OverviewHeroProps = {
  counts: CompanyOverview["counts"] | null
  trend: CompanyOverviewTrend | null
  loading: boolean
  reducedMotion: boolean
  /** null 表示「未结束项目合计」（全部状态）。 */
  activeStatus: OverviewProjectStatus | null
  onStatusChange: (status: OverviewProjectStatus | null) => void
}

type OverviewCountKey = keyof CompanyOverview["counts"]

const COUNT_CARDS: ReadonlyArray<{
  key: OverviewCountKey
  label: string
  icon: LucideIcon
  status: OverviewProjectStatus | null
}> = [
  { key: "total", label: "未结束项目合计", icon: FolderKanban, status: null },
  { key: "inProgress", label: "进行中", icon: HardHat, status: "in_progress" },
  { key: "closing", label: "结束申请中", icon: ClipboardCheck, status: "closing" },
]

/** 趋势增量显示：正数带「+」，负数用真正的减号「−」，0 显示「+0」。 */
export function formatTrendDelta(value: number): string {
  if (value > 0) return `+${value}`
  if (value < 0) return `−${Math.abs(value)}`
  return "+0"
}

/** 纯 SVG 迷你趋势线；少于两个点时返回 null，不画假线。 */
export function buildSparkline(
  values: readonly number[],
  width = 240,
  height = 34,
  pad = 2,
): { line: string; area: string } | null {
  if (values.length < 2) return null
  const max = Math.max(...values, 1)
  const min = Math.min(...values)
  const span = max - min || 1
  const points = values.map((value, index) => {
    const x = pad + (index * (width - pad * 2)) / (values.length - 1)
    const y = height - pad - ((value - min) / span) * (height - pad * 2)
    return [x, y] as const
  })
  const line = points
    .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(" ")
  return {
    line,
    area: `${line} L${width - pad} ${height} L${pad} ${height} Z`,
  }
}

export function OverviewHero({
  counts,
  trend,
  loading,
  reducedMotion,
  activeStatus,
  onStatusChange,
}: OverviewHeroProps) {
  return (
    <section
      data-slot="overview-hero"
      className="relative isolate mb-3 overflow-hidden rounded-xl"
    >
      <div
        aria-hidden="true"
        data-slot="overview-hero-backdrop"
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden opacity-5 dark:hidden"
      >
        <div
          aria-hidden="true"
          data-slot="overview-hero-dotgrid-mask"
          className="pointer-events-none absolute inset-0 overflow-hidden [mask-image:radial-gradient(ellipse_75%_75%_at_35%_50%,black,transparent)]"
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
          className="pointer-events-none absolute -bottom-[380px] -left-24 size-[560px] rounded-full bg-brand-600/25 blur-[120px]"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-[420px] -right-40 size-[520px] rounded-full bg-brand-600/15 blur-[120px]"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-brand-500/70 to-transparent"
        />
      </div>

      <h2 className="sr-only">项目总览</h2>

      <section
        data-slot="overview-counts"
        aria-label="项目状态计数"
        className="grid gap-3"
      >
        {COUNT_CARDS.map((card, index) => {
          const value = counts?.[card.key]

          if (loading || value === undefined) {
            return (
              <div key={card.key} className="overview-stat min-h-28 rounded-xl px-3 py-2" aria-busy={loading}>
                <span className="ly-body text-foreground">{card.label}</span>
                <div className="grid min-h-16 place-items-center">
                  {loading ? <Loader /> : "—"}
                </div>
              </div>
            )
          }

          const Icon = card.icon
          const delta = trend?.delta[card.key]
          const sparkline = trend === null || trend === undefined ? null : buildSparkline(trend.points.map((point) => point[card.key]))
          const active = activeStatus === card.status

          return (
            <SpotlightCard
              key={card.key}
              data-slot="overview-count"
              data-count-key={card.key}
              spotlightColor="var(--ly-blue-soft)"
              spotlightSize={320}
              disabled={reducedMotion}
              className="relative rounded-xl"
            >
              <button
                type="button"
                data-slot="overview-count-button"
                data-count-key={card.key}
                data-active={active ? "true" : "false"}
                aria-pressed={active}
                onClick={() => onStatusChange(active ? null : card.status)}
                className={cn(
                  "overview-stat flex w-full cursor-pointer flex-col rounded-xl px-3 py-2 text-left",
                  reducedMotion ? "" : "overview-enter",
                )}
                style={
                  {
                    ...motionVars("slow"),
                    animationDelay: `${Math.min(index, 2) * MOTION_STAGGER_MS}ms`,
                  } as CSSProperties
                }
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="ly-body text-foreground">{card.label}</span>
                  <span className="overview-stat-icon flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Icon aria-hidden="true" className="size-4" />
                  </span>
                </div>

                <div className="mt-1 flex flex-wrap items-end justify-between gap-1">
                  <p className="ly-display font-semibold leading-none tracking-[-0.03em] tnum">
                    <CountUp
                      to={value}
                      duration="slow"
                      data-slot="overview-count-value"
                    />
                    <small className="ml-1 ly-footnote font-normal text-muted-foreground">个</small>
                  </p>
                  {delta === undefined ? null : (
                    <span
                      data-slot="overview-delta"
                      data-count-key={card.key}
                      className="ly-caption text-muted-foreground"
                    >
                      近 3 月{" "}
                      <b className="font-medium text-primary">{formatTrendDelta(delta)}</b>
                    </span>
                  )}
                </div>

                {sparkline === null ? null : (
                  <svg
                    data-slot="overview-sparkline"
                    data-count-key={card.key}
                    aria-hidden="true"
                    className="mt-1 block h-4 w-full"
                    viewBox="0 0 240 34"
                    preserveAspectRatio="none"
                  >
                    <defs>
                      <linearGradient
                        id={`overview-area-gradient-${card.key}`}
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop offset="0%" stopColor="var(--ly-blue)" stopOpacity="0.35" />
                        <stop offset="100%" stopColor="var(--ly-blue)" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <path
                      data-slot="overview-sparkline-area"
                      className={reducedMotion ? "" : "overview-area-fade"}
                      d={sparkline.area}
                      fill={`url(#overview-area-gradient-${card.key})`}
                      stroke="none"
                    />
                    <path
                      data-slot="overview-sparkline-line"
                      className={cn(
                        "fill-none stroke-brand-400 [stroke-width:1.6]",
                        reducedMotion ? "" : "overview-sparkline-draw",
                      )}
                      d={sparkline.line}
                    />
                  </svg>
                )}
              </button>
            </SpotlightCard>
          )
        })}
      </section>
    </section>
  )
}
