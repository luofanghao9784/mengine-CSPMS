import { type CSSProperties } from "react"
import {
  ClipboardCheck,
  FolderKanban,
  Handshake,
  HardHat,
  type LucideIcon,
} from "lucide-react"
import { cn } from "cn"

import {
  BlurText,
  CountUp,
  DotGrid,
  MOTION_STAGGER_MS,
  ShinyText,
  SpotlightCard,
  motionVars,
} from "@/components/motion"
import type {
  CompanyOverview,
  CompanyOverviewTrend,
  OverviewProjectStatus,
} from "@/lib/api/company-overview"

export type OverviewHeroProps = {
  tenantName: string | null
  counts: CompanyOverview["counts"] | null
  trend: CompanyOverviewTrend | null
  loading: boolean
  reducedMotion: boolean
  /** null 表示「三态项目合计」（全部状态）。 */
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
  { key: "total", label: "三态项目合计", icon: FolderKanban, status: null },
  { key: "negotiating", label: "商议中", icon: Handshake, status: "negotiating" },
  { key: "inProgress", label: "进行中", icon: HardHat, status: "in_progress" },
  { key: "closing", label: "结束申请中", icon: ClipboardCheck, status: "closing" },
]

/** 入场用 reveal，悬停等微交互仍走 slow；两个时长都从令牌取，不写毫秒。 */
const REVEAL_DURATION = motionVars("reveal")["--motion-duration"]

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

function StatSkeleton() {
  return (
    <div
      data-slot="overview-count-skeleton"
      className="rounded-xl bg-white/5 p-4 ring-1 ring-inset ring-white/10 dark:bg-ink-900/55"
    >
      <div className="flex items-center justify-between">
        <span className="h-3 w-20 rounded bg-white/10" />
        <span className="size-7 rounded-lg bg-white/10" />
      </div>
      <span className="mt-3 block h-8 w-14 rounded bg-white/10" />
      <span className="mt-3 block h-1 w-full rounded bg-white/10" />
    </div>
  )
}

export function OverviewHero({
  tenantName,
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
      className="relative isolate mb-[18px] overflow-hidden rounded-[14.4px] bg-ink-950 px-7 pt-[26px] pb-6 text-white dark:overflow-visible dark:rounded-none dark:bg-transparent dark:px-1 dark:pt-2.5 dark:pb-1.5"
    >
      {/* 浅色模式下 Hero 自己就是一块登录页；深色模式交给页面背景，这里不再叠一层点阵。 */}
      <div
        aria-hidden="true"
        data-slot="overview-hero-backdrop"
        className="pointer-events-none absolute inset-0 -z-10 dark:hidden"
      >
        <div
          aria-hidden="true"
          data-slot="overview-hero-dotgrid-mask"
          className="pointer-events-none absolute inset-0 overflow-hidden [mask-image:radial-gradient(ellipse_75%_75%_at_35%_50%,black,transparent)]"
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

      <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[12px] leading-[1.5]">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-brand-500" />
        <ShinyText text="工程监理 · 公司项目总览" color="#9aa3b2" shineColor="#ffffff" />
      </span>

      <BlurText
        as="h2"
        text="项目总览"
        split="letters"
        revealOnView={false}
        duration="reveal"
        className="mt-3.5 block text-[34px] font-semibold leading-[1.15] tracking-[-0.025em] text-white dark:text-[40px]"
      />

      <p className="mt-1.5 max-w-2xl text-sm leading-[1.75] text-ink-300">
        {tenantName !== null ? (
          <>
            <span>{tenantName}</span>
            <span> · 只统计商议中、进行中与结束申请中的项目</span>
          </>
        ) : loading ? (
          <span>正在读取公司信息…</span>
        ) : (
          <span>只统计商议中、进行中与结束申请中的项目</span>
        )}
      </p>

      <section
        data-slot="overview-counts"
        aria-label="项目状态计数"
        className="mt-[22px] grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {COUNT_CARDS.map((card, index) => {
          const value = counts?.[card.key]

          if (loading || value === undefined) {
            return <StatSkeleton key={card.key} />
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
              spotlightColor="rgba(229, 103, 26, 0.18)"
              spotlightSize={320}
              disabled={reducedMotion}
              className="relative rounded-[11.2px]"
            >
              <button
                type="button"
                data-slot="overview-count-button"
                data-count-key={card.key}
                data-active={active ? "true" : "false"}
                aria-pressed={active}
                onClick={() => onStatusChange(card.status)}
                className={cn(
                  "overview-stat flex w-full cursor-pointer flex-col rounded-[11.2px] px-4 pt-[14px] pb-[10px] text-left shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)] backdrop-blur-[6px] hover:shadow-[inset_0_0_0_1px_rgba(249,138,83,0.35)]",
                  index === 0 && active ? "overview-stat-main" : "",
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
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[13px] text-ink-300">{card.label}</span>
                  <span className="flex size-7 items-center justify-center rounded-lg bg-brand-400/15 text-brand-400">
                    <Icon aria-hidden="true" className="size-4" />
                  </span>
                </div>

                <div className="mt-2 flex items-end justify-between gap-2">
                  <p className="text-[34px] font-semibold leading-none tracking-[-0.03em] tnum">
                    <CountUp
                      to={value}
                      startOnView={false}
                      duration="reveal"
                      data-slot="overview-count-value"
                    />
                    <small className="ml-1 text-[12px] font-normal text-ink-400">个</small>
                  </p>
                  {delta === undefined ? null : (
                    <span
                      data-slot="overview-delta"
                      data-count-key={card.key}
                      className="text-[11px] text-ink-400"
                    >
                      近 3 月{" "}
                      <b className="font-medium text-brand-300">{formatTrendDelta(delta)}</b>
                    </span>
                  )}
                </div>

                {sparkline === null ? null : (
                  <svg
                    data-slot="overview-sparkline"
                    data-count-key={card.key}
                    aria-hidden="true"
                    className="mt-1.5 block h-[34px] w-full"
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
                        <stop offset="0%" stopColor="#e5671a" stopOpacity="0.35" />
                        <stop offset="100%" stopColor="#e5671a" stopOpacity="0" />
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