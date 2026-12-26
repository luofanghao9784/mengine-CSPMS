import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { Badge, Button, Grid, Panel, Stack, Tag, TodoList, type TodoItem } from "@lanyun/ui"
import { navigateTo } from "@/components/shell/shell-state"
import { AlarmClock, Bell, ListFilter } from "lucide-react"

import { ActionMenu } from "@/components/business/action-menu"
import { findRecordSubType } from "@/components/daily-records/catalog"
import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "@/components/ui/popover"
import { apiRequest } from "@/lib/api/client"

interface ProjectTasks {
  projectStatus: string
  records: {
    kind: keyof typeof recordLinks | "returnedDaily"
    total: number
    groupCode: string | null
    subType: string | null
  }[]
  events?: {
    open: number
    overdue: number
    review: number
    waiting: number
    reviewOverdue: number
    waitingOverdue: number
    dispatch: number
    directOverdue: number
  }
  contractor?: { total: number; overdue: number }
}

interface TaskLink {
  label: string
  total: number
  href: string
  overdue?: number
}

const recordLinks = {
  daily: ["每日记录待审批", "approvals?tab=daily"],
  weekly: ["周报待审批", "approvals?tab=weekly"],
  monthly: ["月报待审批", "approvals?tab=monthly"],
  notice: ["通知单及联系单待审批", "approvals?tab=notice"],
  periodic: ["期报待审批", "approvals?tab=periodic"],
  ledger: ["台账更正待审批", "approvals?tab=ledger"],
  returnedPeriodic: ["我的期报被退回", "records/periodic?view=mineReturned"],
  returnedWeekly: ["我的周报被退回", "records/weekly?view=mineReturned"],
  returnedMonthly: ["我的月报被退回", "records/monthly?view=mineReturned"],
} as const

function taskLinks(projectId: string, tasks: ProjectTasks) {
  const base = `/projects/${encodeURIComponent(projectId)}/`
  const actions: TaskLink[] = []
  const monitoring: TaskLink[] = []
  const tracking: TaskLink[] = []
  for (const item of tasks.records) {
    if (item.kind === "returnedDaily") {
      const group = item.groupCode
      const subType = item.subType
      if (!group || !subType) continue
      const name = findRecordSubType(group, subType)?.label ?? "每日记录"
      const query = new URLSearchParams({ group, subType, view: "mineReturned" })
      actions.push({ label: `我的${name}被退回`, total: item.total, href: base + "records?" + query })
    } else {
      const [label, path] = recordLinks[item.kind]
      actions.push({ label, total: item.total, href: base + path })
    }
  }
  const events = tasks.events
  if (events?.open) {
    // 每个未闭环事件只属于一个阶段。逾期是阶段上的状态，不另计待办。
    const monitor = events.open - events.waiting - events.review - events.dispatch
    if (events.review > 0) {
      monitoring.push({ label: "待监理复查", total: events.review, href: base + "events?filter=review", overdue: events.reviewOverdue })
    }
    if (events.dispatch > 0) {
      monitoring.push({ label: "待下发整改", total: events.dispatch, href: base + "events?filter=dispatch" })
    }
    if (monitor > 0) {
      monitoring.push({ label: "待监理处理", total: monitor, href: base + "events?filter=monitor", overdue: events.directOverdue })
    }
    if (events.waiting > 0) {
      tracking.push({ label: "待施工回复", total: events.waiting, href: base + "events?filter=waiting", overdue: events.waitingOverdue })
    }
  }
  if (tasks.contractor?.total) {
    actions.push({
      label: "本单位待回复整改",
      total: tasks.contractor.total,
      href: base + "home?replies=waiting#replies",
      overdue: tasks.contractor.overdue,
    })
  }
  return { actions, monitoring, tracking }
}

interface TaskState {
  version: number
  actions: TaskLink[]
  monitoring: TaskLink[]
  tracking: TaskLink[]
  events?: ProjectTasks["events"]
  projectId: string
  overdue: number
  total: number
  state: "loading" | "ready" | "error"
  refresh: () => void
  refreshAfterChange: () => void
}

const TaskContext = createContext<TaskState | null>(null)

// 首页看板和待办共用可见性、跨标签通知和手动刷新信号。
export function useProjectTaskVersion() {
  return useContext(TaskContext)?.version
}

export function useProjectEventCounts() {
  return useContext(TaskContext)?.events
}

export function useOpenEventAction(projectId: string) {
  const open = useProjectEventCounts()?.open
  if (!open) return undefined
  return {
    label: `查看未闭环事件（${open}）`,
    run: () => navigateTo(`/projects/${encodeURIComponent(projectId)}/events?filter=open`),
  }
}

export function useProjectTaskRefresh() {
  return useContext(TaskContext)?.refreshAfterChange
}

export function ProjectTasksProvider({ projectId, enabled, children }: {
  projectId: string
  enabled: boolean
  children: (projectStatus?: string) => ReactNode
}) {
  const [version, setVersion] = useState(0)
  const [lastTasks, setLastTasks] = useState<ProjectTasks | null>(null)
  const [error, setError] = useState(false)
  const refresh = useCallback(() => setVersion((current) => current + 1), [])
  const channel = useRef<BroadcastChannel | null>(null)
  const refreshAfterChange = useCallback(() => {
    refresh()
    channel.current?.postMessage("refresh")
  }, [refresh])

  // 只通知同一项目的其他标签页重新查询，数量和权限始终由服务端判定。
  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === "undefined") return
    const updates = new BroadcastChannel(`cspms:project-tasks:${projectId}`)
    channel.current = updates
    updates.onmessage = refresh
    return () => {
      channel.current = null
      updates.close()
    }
  }, [enabled, projectId, refresh])

  useEffect(() => {
    if (!enabled) return
    const updateVisible = () => {
      if (document.visibilityState === "visible") refresh()
    }
    const timer = window.setInterval(updateVisible, 60_000)
    document.addEventListener("visibilitychange", updateVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", updateVisible)
    }
  }, [enabled, refresh])

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void apiRequest<ProjectTasks>(`/projects/${encodeURIComponent(projectId)}/home/tasks`, {
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return
      setError(!result.ok)
      if (result.ok) setLastTasks(result.data)
    })
    return () => controller.abort()
  }, [enabled, projectId, version])

  if (!enabled) return children()

  // 刷新失败时隐藏过期待办，保留上次确认的项目状态，避免误解锁。
  const tasks = error ? null : lastTasks
  const { actions, monitoring, tracking } = tasks ? taskLinks(projectId, tasks) : { actions: [], monitoring: [], tracking: [] }
  const total = [...actions, ...monitoring, ...tracking].reduce((sum, item) => sum + item.total, 0)
  const overdue = tasks?.events?.overdue ?? tasks?.contractor?.overdue ?? 0
  const state = error ? "error" : tasks ? "ready" : "loading"
  return (
    <TaskContext.Provider value={{ projectId, version, actions, monitoring, tracking, total, events: tasks?.events, overdue, state, refresh, refreshAfterChange }}>
      {children(lastTasks?.projectStatus)}
    </TaskContext.Provider>
  )
}

function openTask(projectId: string, href: string, close?: () => void) {
  const base = `/projects/${encodeURIComponent(projectId)}/`
  close?.()
  const target = new URL(href, window.location.origin)
  const switchingApproval = target.pathname === base + "approvals" && target.search !== window.location.search
  if (target.hash === "#replies" || (target.pathname === window.location.pathname && target.pathname !== base + "events" && !switchingApproval)) {
    window.location.assign(href)
  } else {
    navigateTo(href)
  }
}

function TaskList({ close, columns = 1 }: { close?: () => void; columns?: number }) {
  const data = useContext(TaskContext)
  if (!data) return null
  if (data.state === "loading") return <p role="status" className="ly-body text-muted-foreground">正在查询待办…</p>
  if (data.state === "error") {
    return <p role="alert" className="ly-body">待办加载失败 <Button size="sm" variant="outline" onClick={data.refresh}>重试</Button></p>
  }
  if (!data.total) return <TodoList items={[]} empty="暂无需要你处理的事项" />

  const { projectId } = data
  function taskRow(entry: TaskLink): TodoItem {
    const overdue = entry.overdue ?? 0
    return {
      title: <span title={entry.label}>{entry.label}</span>,
      count: entry.total,
      tone: overdue ? "red" : entry.href.includes("mineReturned") ? "amber" : "blue",
      due: overdue > 0 && <Tag tone="red" size="sm">{overdue === entry.total ? "已逾期" : `${overdue} 项逾期`}</Tag>,
      onClick: () => openTask(projectId, entry.href, close),
    }
  }

  // 首页把含逾期事项的分组前置，铃铛继续沿用原来的分类顺序。
  const groups = [
    { label: "总监审批", entries: data.actions.filter(item => item.href.includes("/approvals?")) },
    { label: "需要我处理", entries: data.actions.filter(item => !item.href.includes("/approvals?")) },
    { label: "监理跟进", entries: data.monitoring },
    { label: "施工单位整改", entries: data.tracking },
  ]
  if (!close) {
    const hasOverdue = (entries: TaskLink[]) => entries.some(item => (item.overdue ?? 0) > 0)
    groups.sort((a, b) => Number(hasOverdue(b.entries)) - Number(hasOverdue(a.entries)))
    const items = groups.flatMap(group => group.entries.map((entry): TodoItem => {
      const overdue = entry.overdue ?? 0
      const approval = entry.href.includes("/approvals?")
      const event = entry.href.includes("/events?")
      const action = approval ? "去审批" : event ? "查看事件" : "去处理"
      const count = `${entry.total} ${approval ? "条" : "项"}`
      return {
        title: entry.label,
        meta: overdue > 0 ? `${count} · ${overdue} 项逾期` : count,
        due: action,
        tone: overdue > 0 ? "red" : "blue",
        onClick: () => openTask(projectId, entry.href),
      }
    }))
    return (
      <div className="home-task-list">
        <Grid columns={Math.min(columns, items.length)} gap="xs">
          {items.map((item, index) => <TodoList key={index} items={[item]} />)}
        </Grid>
      </div>
    )
  }

  function taskGroup(label: string, entries: TaskLink[]) {
    if (!entries.length) return null
    const count = entries.reduce((sum, entry) => sum + entry.total, 0)
    return (
      <section key={label} aria-label={label}>
        <h4 className="mb-1 ly-footnote font-medium text-muted-foreground">
          {label}{entries.length > 1 && ` · ${count} 项`}
        </h4>
        <TodoList items={entries.map(taskRow)} />
      </section>
    )
  }

  return (
    <Stack gap="sm">
      <Grid columns="repeat(auto-fit, minmax(min(280px, 100%), 1fr))" gap="sm">
        {groups.map(({ label, entries }) => taskGroup(label, entries))}
      </Grid>
      {close && (data.events?.open || data.overdue) > 0 && (
        <Stack direction="row" gap="sm" wrap className="border-t pt-3">
          <TaskFilters data={data} close={close} />
        </Stack>
      )}
    </Stack>
  )
}

function TaskFilters({ data, close }: { data: TaskState; close?: () => void }) {
  const base = `/projects/${encodeURIComponent(data.projectId)}/`
  const overduePath = data.events ? "events?filter=overdue" : "home?replies=overdue#replies"
  const overdue = data.overdue > 0 && (
    <Button variant="outline" size="sm" icon={<AlarmClock aria-hidden="true" />}
      onClick={() => openTask(data.projectId, base + overduePath, close)}>
      只看逾期
    </Button>
  )
  const open = !!data.events?.open && (
    <Button variant="outline" size="sm" icon={<ListFilter aria-hidden="true" />}
      onClick={() => openTask(data.projectId, base + "events?filter=open", close)}>
      未闭环事件
    </Button>
  )
  // 铃铛本身已经是弹层，里面不再嵌套菜单。
  if (close) return <>{open}{overdue}</>
  return <ActionMenu label="待办筛选">{overdue}{open}</ActionMenu>
}

export function ProjectTaskBell() {
  const data = useContext(TaskContext)
  const [open, setOpen] = useState(false)
  if (!data) return null
  return (
    <Popover open={open} onOpenChange={(value) => {
      setOpen(value)
      if (value) data.refresh()
    }}>
      <PopoverTrigger
        aria-label={data.state === "ready" ? `项目待办 ${data.total} 项` : "项目待办"}
        render={<Button variant="outline" icon={<Bell aria-hidden="true" />} className="project-task-trigger mr-1" />}
      >
        {data.total > 0 && (
          <Badge tone={data.overdue ? "red" : "blue"}>{data.total > 99 ? "99+" : data.total}</Badge>
        )}
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverPositioner align="end" sideOffset={10}>
          <PopoverContent aria-label="项目待办" className="max-h-[min(70dvh,30rem)] w-[min(340px,90vw)] overflow-y-auto p-4">
            <h3 className="mb-2 ly-body-strong font-semibold">项目待办{data.state === "ready" && ` · ${data.total} 项`}</h3>
            <TaskList close={() => setOpen(false)} />
          </PopoverContent>
        </PopoverPositioner>
      </PopoverPortal>
    </Popover>
  )
}

export function useHasProjectTasks() {
  const data = useContext(TaskContext)
  return !!data && (data.state !== "ready" || data.total > 0)
}

export function ProjectTaskSummary({ columns }: { columns: number }) {
  const data = useContext(TaskContext)
  if (!data) return null
  return (
    <Panel
      className="h-full"
      title="项目待办"
      meta={data.state === "ready" ? `共 ${data.total} 项` : undefined}
      action={data.state === "ready" && <TaskFilters data={data} />}
    >
      <TaskList columns={columns} />
    </Panel>
  )
}
