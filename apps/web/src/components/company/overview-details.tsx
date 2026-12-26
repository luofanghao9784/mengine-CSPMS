import { ChevronRight } from "lucide-react"
import { List, ListHead, ListRow, SearchField, Toolbar } from "@lanyun/ui"
import { Fragment, useEffect, useState } from "react"

import { navigateToProjectHome } from "@/app/project-navigation"
import { Pagination } from "@/components/business/pagination"
import { Button } from "@/components/ui/button"
import { DateInput } from "@/components/ui/input"
import {
  OVERVIEW_PROJECT_STATUS_LABELS,
  listCompanyStaffPerformance,
  type CompanyOverviewProject,
  type CompanyOverviewQuery,
  type StaffPerformance,
} from "@/lib/api/company-overview"
import { POSITION_LABELS, shouldUseInAppNavigation } from "./overview-project-card"
import { formatSupervisionFeeProgress, parseSupervisionFeeProgressInput } from "./supervision-fee-progress"

function ProjectLink({ id, name }: { id: string; name: string }) {
  return (
    <a href={`/projects/${id}/home`} className="inline-flex min-w-0 max-w-full items-center gap-1 text-foreground hover:text-primary" title={name}
      onClick={(event) => {
        if (!shouldUseInAppNavigation(event)) return
        event.preventDefault()
        void navigateToProjectHome(id, window.location.pathname)
      }}>
      <span className="line-clamp-2">{name}</span>
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </a>
  )
}

function amount(value: string | null) {
  if (value === null) return "未填"
  return parseSupervisionFeeProgressInput(value).ok ? formatSupervisionFeeProgress(value) : "未计入"
}

export function ProjectComparison({ projects }: { projects: CompanyOverviewProject[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <List className="cspms-data" label="项目对比" columns="1.5fr 1fr repeat(5, 84px) 156px 156px" minWidth={1136} stickyFirst>
        <ListHead columns={["项目 / 状态", "总监", "待办事件", "在施危大", "在场施工人员", "监理日志", "安全日志", "监理合同金额（元）", "监理费进度款（元）"].map((label, index) => ({ key: label, label, align: index > 1 ? "end" : "start" }))} />
          {projects.map((project) => (
            <ListRow key={project.id}>
              <div role="rowheader">
                <ProjectLink id={project.id} name={project.name} />
                <span className="mt-1 block ly-footnote font-normal text-muted-foreground">
                  {OVERVIEW_PROJECT_STATUS_LABELS[project.status]}
                </span>
              </div>
              <div role="cell">{project.chiefSupervisor?.displayName ?? "未指定"}</div>
              <div role="cell" className="ly-num ly-r">{project.events.pending}</div>
              <div role="cell" className="ly-num ly-r">{project.hazards.active}</div>
              <div role="cell" className="ly-num ly-r text-right">{project.workers.count}</div>
              <div role="cell" className="ly-num ly-r text-right">{project.supervisionLog}</div>
              <div role="cell" className="ly-num ly-r text-right">{project.safetyLog}</div>
              <div role="cell" className="ly-num ly-r">{amount(project.contractAmount)}</div>
              <div role="cell" className="ly-num ly-r">{amount(project.supervisionFeeProgress)}</div>
            </ListRow>
          ))}
        </List>
    </div>
  )
}

const metrics = [
  ["daily", "每日记录"], ["submitted", "其中待审批"], ["returned", "其中已退回"],
  ["weekly", "周报"], ["monthly", "月报"], ["periodic", "期报"],
] as const

export function StaffDetails({ q, status, attention, refreshKey }: Pick<CompanyOverviewQuery, "q" | "status" | "attention"> & {
  refreshKey: number
}) {
  const [member, setMember] = useState("")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [query, setQuery] = useState({ page: 1, pageSize: 10, member: "", from: "", to: "" })
  const [data, setData] = useState<StaffPerformance | null>(null)
  const [error, setError] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)

  useEffect(() => {
    setData(null)
    setExpanded(null)
  }, [query, q, status, attention])

  useEffect(() => {
    let active = true
    setError(false)
    void listCompanyStaffPerformance({ ...query, q, status, attention }).then((result) => {
      if (!active) return
      if (result.ok) setData(result.data)
      else {
        setData(null)
        setError(true)
      }
    })
    return () => { active = false }
  }, [query, q, status, attention, refreshKey])

  return (
    <section aria-label="人员履职" className="min-w-0 rounded-xl border bg-card">
      <form onSubmit={(event) => {
        event.preventDefault()
        setQuery({ ...query, member: member.trim(), from, to, page: 1 })
      }}>
        <Toolbar className="page-toolbar">
        <SearchField aria-label="员工姓名" className="w-44" placeholder="全部在岗员工" maxLength={120} value={member}
            onChange={(event) => setMember(event.target.value)} />
        <label className="grid gap-1 ly-footnote">开始日期
          <DateInput value={from} max={to} onValueChange={setFrom} />
        </label>
        <label className="grid gap-1 ly-footnote">结束日期
          <DateInput value={to} min={from} onValueChange={setTo} />
        </label>
        <Button type="submit">查询履职</Button>
        <Button type="button" variant="secondary" onClick={() => {
          setMember("")
          setFrom("")
          setTo("")
          setQuery({ ...query, page: 1, member: "", from: "", to: "" })
        }}>重置</Button>
        </Toolbar>
      </form>
      <p className="px-4 pb-3 ly-footnote leading-relaxed text-muted-foreground">
        按当前项目在岗员工和创建人统计，不含草稿。每日记录按记录日期，周报、月报和期报按报告期与所选日期有交集统计。重提只计一次。
      </p>
      {error ? (
        <p role="alert" className="p-4 ly-body">履职数据加载失败
          <Button variant="outline" onClick={() => setQuery({ ...query })}>重试</Button>
        </p>
      ) : !data || data.total === 0 ? (
        <p className="p-4 ly-body text-muted-foreground">{data ? "没有匹配的在岗员工" : "正在查询履职数据…"}</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <List className="cspms-data" label="员工履职明细" columns={`200px repeat(${metrics.length}, 1fr)`} minWidth={236 + metrics.length * 104} stickyFirst>
              <ListHead columns={[{ key: "employee", label: "员工 / 项目" }, ...metrics.map(([key, label]) => ({ key, label, align: "end" as const }))]} />
                {data.items.map((person) => (
                  <Fragment key={person.memberId}>
                    <ListRow>
                      <div role="rowheader">
                        <div className="font-medium">{person.displayName}</div>
                        <Button type="button" variant="outline" size="xs" className="mt-1 w-fit"
                          aria-label={`${person.displayName} ${expanded === person.memberId ? "收起" : "展开"} ${person.projects.length} 个项目`}
                          aria-expanded={expanded === person.memberId}
                          onClick={() => setExpanded(expanded === person.memberId ? null : person.memberId)}>
                          {expanded === person.memberId ? "收起" : "展开"} {person.projects.length} 个项目
                        </Button>
                      </div>
                      {metrics.map(([key]) => (
                        <div role="cell" className="ly-num ly-r text-right" key={key}>{person.projects.reduce((sum, item) => sum + item[key], 0)}</div>
                      ))}
                    </ListRow>
                    {expanded === person.memberId && person.projects.map((item) => (
                      <ListRow key={item.projectId} className="bg-muted/40">
                        <div role="rowheader">
                          <ProjectLink id={item.projectId} name={item.name} />
                          <span className="mt-1 block ly-footnote font-normal text-muted-foreground">
                            {POSITION_LABELS[item.position] ?? item.position}
                          </span>
                        </div>
                        {metrics.map(([key]) => <div role="cell" className="ly-num ly-r text-right" key={key}>{item[key]}</div>)}
                      </ListRow>
                    ))}
                  </Fragment>
                ))}
              </List>
          </div>
          <Pagination className="p-3" page={query.page} total={data.total} pageSize={query.pageSize}
            onPageChange={(page) => setQuery({ ...query, page })} />
        </>
      )}
    </section>
  )
}
