import { useEffect, useState, type ReactNode } from "react"
import {
  BarChart, Button, DonutChart, Empty, Grid, IconChevronRight, Panel, Progress,
  Loader, Segmented, Stack, formatNumber,
} from "@lanyun/ui"

import { localDateInUtc8, recordStatusLabel } from "@/components/daily-records/catalog"
import type { ProjectEventFilter } from "@/components/events/types"
import { navigateTo } from "@/components/shell/shell-state"
import type { ProjectHomeApi, ProjectHomeData, RecordAnalysisData, RecordOverview } from "./types"

const periods = [
  { value: "7", label: "近7天" },
  { value: "30", label: "近30天" },
]

function shiftDate(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10)
}

function monthDay(date: string) {
  return date.slice(5).replace("-", "/")
}

function recordTrend(overview: RecordOverview, from: string, days: number, compact: boolean) {
  // 近 30 天按连续的 5 个自然日合计，零记录日期也保留在时间轴上。
  const step = days === 30 ? 5 : 1
  const bars = []
  for (let offset = 0; offset < days; offset += step) {
    const start = shiftDate(from, offset)
    const end = shiftDate(start, step - 1)
    let value = 0
    for (let index = 0; index < step; index++) {
      value += overview.byDate[shiftDate(start, index)] ?? 0
    }
    const label = compact ? end.slice(8) : monthDay(end)
    const display = step === 1 ? `${formatNumber(value)} 份` : `5 天共 ${formatNumber(value)} 份`
    bars.push({ label, value, display })
  }
  return bars
}

// 一次读取最近 30 天。首页趋势和明细卡共用同一批数据，切换周期无需重复请求。
export function useHomeRecords(projectId: string, load: ProjectHomeApi["getRecordAnalysis"], version: number) {
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ projectId: string; data: RecordAnalysisData | null }>()
  useEffect(() => {
    if (!load) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    queueMicrotask(async () => {
      if (controller.signal.aborted) return
      const response = await load(projectId, controller.signal)
      if (!controller.signal.aborted) setResult({ projectId, data: response.ok ? response.data : null })
    })
    return () => controller.abort()
  }, [projectId, load, version, retry])
  return {
    data: load && result?.projectId === projectId ? result.data : undefined,
    retry: () => {
      setResult(undefined)
      setRetry((value) => value + 1)
    },
  }
}

function summarize(data: RecordAnalysisData, from: string): RecordOverview {
  const byDate: Record<string, number> = {}
  const byStatus = { approved: 0, submitted: 0, returned: 0 }
  for (const day of data.days) {
    if (day.day < from) continue
    byDate[day.day] = day.approved + day.submitted + day.returned
    byStatus.approved += day.approved
    byStatus.submitted += day.submitted
    byStatus.returned += day.returned
  }
  return { byDate, byStatus, total: byStatus.approved + byStatus.submitted + byStatus.returned }
}

interface RecordAnalysisProps {
  data: RecordAnalysisData | null | undefined
  retry: () => void
  action: ReactNode
  width: number
}

export function RecordAnalysis({ data, retry, action, width }: RecordAnalysisProps) {
  const compact = width < 350
  const showRing = width >= 680
  const [days, setDays] = useState(7)
  const today = data?.today ?? localDateInUtc8()
  const from = shiftDate(today, 1 - days)
  const overview = data ? summarize(data, from) : data
  const bars = overview ? recordTrend(overview, from, days, compact) : []
  const peak = Math.max(0, ...bars.map((bar) => bar.value))
  const states = [
    { label: recordStatusLabel("approved"), value: overview?.byStatus.approved ?? 0, tone: "green" as const },
    { label: recordStatusLabel("submitted"), value: overview?.byStatus.submitted ?? 0, tone: "blue" as const },
    { label: recordStatusLabel("returned"), value: overview?.byStatus.returned ?? 0, tone: "amber" as const },
  ]
  const distribution = states.map(({ label, value }) => `${label} ${formatNumber(value)} 份`).join("，")

  const period = (
    <Segmented size="sm" label="统计周期" items={periods} value={String(days)}
      onChange={(value) => setDays(Number(value))} />
  )
  return (
    <Panel title="每日记录分析" className="h-full" action={
      <Stack direction="row" gap="sm">
        {width >= 316 && period}
        {action}
      </Stack>
    }>
      {width < 316 && <Stack direction="row" justify="end" className="mb-2">{period}</Stack>}
      {overview === null ? (
        <Stack direction="row" gap="sm">
          <span role="alert" className="ly-footnote">记录统计加载失败</span>
          <Button size="sm" variant="outline" onClick={retry}>重试</Button>
        </Stack>
      ) : !overview ? (
        <div className="grid h-full min-h-15 place-items-center">
          <Loader />
        </div>
      ) : overview.total === 0 ? (
        <Empty size="sm" title={`近 ${days} 天暂无已填报记录`} />
      ) : (
        <Grid columns={showRing ? 2 : 1} gap="md" className="items-center">
          <Stack gap="lg">
            <Stack direction="row" gap="sm" wrap className="ly-footnote text-muted-foreground">
              <span>今日 <strong className="ly-headline ly-num">{formatNumber(overview.byDate[today] ?? 0)}</strong> 份</span>
              <span>{formatNumber(Object.keys(overview.byDate).length)} 天有记录</span>
              {!showRing && <span>共 {formatNumber(overview.total)} 份</span>}
              {(days === 30 || compact) && <span>{monthDay(from)} – {monthDay(today)}</span>}
              {days === 30 && <span>每 5 天合计</span>}
            </Stack>
            {/* 末列提示居中展开，月视图还需容纳 5 天合计的文字。 */}
            <div className={days === 30 ? "pr-16" : "pr-10"}>
              <BarChart
                data={bars}
                height={showRing ? 104 : 82}
                max={Math.max(2, Math.ceil(peak / 2) * 2)}
                label={`${from} 至 ${today}，${bars.map(({ label, display }) => `${label} ${display}`).join("，")}`}
              />
            </div>
          </Stack>
          {showRing ? (
            <DonutChart label={distribution} data={states} size={122}
              total={formatNumber(overview.total)} totalLabel="已填报（份）" />
          ) : (
            <Progress ariaLabel={distribution} segments={states} legend />
          )}
        </Grid>
      )}
    </Panel>
  )
}

interface EventAnalysisProps {
  counts: NonNullable<ProjectHomeData["rectificationCounts"]>
  projectPath: string
  compact: boolean
}

export function EventAnalysis({ counts, projectPath, compact }: EventAnalysisProps) {
  const { open, overdue, dispatch, waiting, review } = counts
  // 逾期是事件的附加状态，不能作为第五个阶段重复累计。
  const stages = [
    { label: "待监理处理", filter: "monitor", value: open - dispatch - waiting - review, tone: "blue" },
    { label: "待下发整改", filter: "dispatch", value: dispatch, tone: "purple" },
    { label: "待施工回复", filter: "waiting", value: waiting, tone: "amber" },
    { label: "待监理复查", filter: "review", value: review, tone: "green" },
  ] as const
  const view = (filter: ProjectEventFilter) => navigateTo(`${projectPath}/events?filter=${filter}`)

  return (
    <Panel className="flex-1" title="未闭环事件" meta={`${formatNumber(open)} 项`} action={
      <Button variant="plain" size="sm" onClick={() => view("open")}>查看全部 <IconChevronRight /></Button>
    }>
      {open === 0 ? (
        <Empty size="sm" title="当前没有未闭环事件" />
      ) : (
        <Stack gap="sm" className="h-full" justify="between">
          <Stack direction="row" justify="between">
            <span className="ly-footnote text-muted-foreground">处理阶段</span>
            <Button variant="plain" size="sm" onClick={() => view("overdue")}>
              <span className={overdue ? "text-destructive" : "text-muted-foreground"}>其中逾期 {formatNumber(overdue)} 项</span>
              <IconChevronRight />
            </Button>
          </Stack>
          {stages.map(({ label, value, filter, tone }) => {
            const count = (
              <Button variant="plain" size="sm" aria-label={`${label} ${value} 项`} onClick={() => view(filter)}>
                {formatNumber(value)} <IconChevronRight />
              </Button>
            )
            const progress = { ariaLabel: label, tone, value: value / open * 100 }
            return compact ? (
              <Progress key={filter} {...progress} label={label} valueText={count} />
            ) : (
              <Stack direction="row" gap="sm" key={filter}>
                <span className="ly-footnote whitespace-nowrap">{label}</span>
                <div className="flex-1"><Progress {...progress} /></div>
                {count}
              </Stack>
            )
          })}
        </Stack>
      )}
    </Panel>
  )
}
