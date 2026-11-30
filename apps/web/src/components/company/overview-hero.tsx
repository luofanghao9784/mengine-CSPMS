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
import type { CompanyOverview } from "@/lib/api/company-overview"

export type OverviewHeroProps = {
  tenantName: string | null
  counts: CompanyOverview["counts"] | null
  loading: boolean
  reducedMotion: boolean
}

type OverviewCountKey = keyof CompanyOverview["counts"]

const COUNT_CARDS: ReadonlyArray<{ key: OverviewCountKey; label: string; icon: LucideIcon }> = [
  { key: "total", label: "三态项目合计", icon: FolderKanban },
  { key: "negotiating", label: "商议中", icon: Handshake },
  { key: "inProgress", label: "进行中", icon: HardHat },
  { key: "closing", label: "结束申请中", icon: ClipboardCheck },
]

/** 入场用 reveal，悬停等微交互仍走 slow；两个时长都从令牌取，不写毫秒。 */
const REVEAL_DURATION = motionVars("reveal")["--motion-duration"]

/** 占比取整；total 为 0 时按 0% 处理，不做除零以外的任何推断。 */
export function overviewRatioPercent(value: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((value / total) * 100)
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

export function OverviewHero({ tenantName, counts, loading, reducedMotion }: OverviewHeroProps) {
  return (
    <section
      data-slot="overview-hero"
      className="relative isolate overflow-hidden rounded-2xl bg-ink-950 px-5 pt-6 pb-5 text-white ring-1 ring-white/10 dark:overflow-visible dark:rounded-none dark:bg-transparent dark:px-1 dark:pt-3 dark:pb-2 dark:ring-0"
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
            gap={22}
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

      <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs">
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

      <p className="mt-1.5 max-w-2xl text-sm leading-7 text-ink-300">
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
        className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {COUNT_CARDS.map((card, index) => {
          const value = counts?.[card.key]

          if (loading || value === undefined) {
            return <StatSkeleton key={card.key} />
          }

          const Icon = card.icon
          const percent = overviewRatioPercent(value, counts?.total ?? 0)

          return (
            <SpotlightCard
              key={card.key}
              data-slot="overview-count"
              data-count-key={card.key}
              spotlightColor="rgba(229, 103, 26, 0.18)"
              spotlightSize={320}
              disabled={reducedMotion}
              className={cn(
                "overview-stat relative rounded-xl p-4 ring-1 ring-inset ring-white/10 backdrop-blur-sm hover:ring-brand-400/35",
                index === 0 ? "overview-stat-main" : "",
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
                  <small className="ml-1 text-xs font-normal text-ink-400">个</small>
                </p>
                <span className="text-[11px] text-ink-400">
                  占三态合计{" "}
                  <b className="font-medium text-brand-300 tnum">{percent}%</b>
                </span>
              </div>

              <span
                aria-hidden="true"
                className="mt-2 block h-1 overflow-hidden rounded bg-white/10"
              >
                <span
                  data-slot="overview-ratio-fill"
                  data-count-key={card.key}
                  className={cn(
                    "block h-full rounded bg-gradient-to-r from-brand-400 to-brand-600",
                    reducedMotion ? "" : "overview-grow",
                  )}
                  style={
                    {
                      width: `${percent}%`,
                      "--overview-width": `${percent}%`,
                      ...motionVars("reveal"),
                    } as CSSProperties
                  }
                />
              </span>
            </SpotlightCard>
          )
        })}
      </section>
    </section>
  )
}