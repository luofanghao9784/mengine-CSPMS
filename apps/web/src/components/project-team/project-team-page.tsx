import { Button, IconButton, Loader, Segmented, Tag } from "@lanyun/ui"
import { ClipboardList, Layers, Plus, RefreshCw, Users } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { ApiError } from "@/lib/api/errors"
import { AreaEditor, AssignmentEditor } from "./edit-team"
import { describeTeam, teamApi, type TeamChange, type TeamData, type TeamDialog } from "./team-api"
import { Catalog, SpecialtyEditor, StaffEditor } from "./team-management"
import { AssignmentDetail, MemberDetail, StaffingRequest } from "./team-details"
import { Assignments, Roster } from "./team-views"
import "./project-team.css"

const tabs = [
  { value: "assignments", label: "责任分工", icon: <ClipboardList size={15} /> },
  { value: "members", label: "监理成员", icon: <Users size={15} /> },
  { value: "catalog", label: "区域与专业", icon: <Layers size={15} /> },
]
const notices = {
  assign: "分工已保存", area: "区域已保存", retire: "区域已删除", specialty: "专业已保存",
  removeSpecialty: "专业已删除", addMember: "监理已添加", position: "岗位已更新", removeMember: "已移出项目",
}
const initialFilter = () => {
  const filter = new URLSearchParams(window.location.search).get("filter")
  return filter === "mine" || filter === "vacant" ? filter : "all"
}

function validTeam(data: TeamData | undefined, id: string): data is TeamData {
  return data?.project?.id === id && !!data.version && Array.isArray(data.members) &&
    Array.isArray(data.areas) && !!data.summary
}

export function ProjectTeamPage({ projectId, api = teamApi }: { projectId: string; api?: typeof teamApi }) {
  const [data, setData] = useState<TeamData>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const [tab, setTab] = useState("assignments")
  const [filter, setFilter] = useState<string>(initialFilter)
  const [dialog, setDialog] = useState<TeamDialog>()
  const [error, setError] = useState("")
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const request = useRef<AbortController | null>(null)
  const team = useMemo(() => data?.project.id === projectId ? describeTeam(data) : null, [data, projectId])

  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setLoadError("")
    const result = await api.read(projectId, controller.signal)
    if (controller.signal.aborted) return
    setLoading(false)
    if (!result.ok || !validTeam(result.data, projectId)) {
      setData(undefined)
      setDialog(undefined)
      setLoadError(result.ok ? "团队信息不完整，请重新加载" : result.error.message)
      return
    }
    setData(result.data)
  }, [projectId, api])

  useEffect(() => {
    setDialog(undefined)
    setFilter(initialFilter())
    void load()
    return () => request.current?.abort()
  }, [load])

  useEffect(() => {
    if (dialog || busy) return
    const refresh = () => { if (document.visibilityState === "visible") void load() }
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [dialog, busy, load])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(""), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  if (!team) {
    return loadError ? (
      <div className="team-empty"><p role="alert">{loadError}</p>
        <Button variant="outline" onClick={() => void load()}>重新加载</Button>
      </div>
    ) : <div className="team-empty"><Loader /></div>
  }

  function show(next: TeamDialog) {
    request.current?.abort()
    setLoading(false)
    setError("")
    setNotice("")
    setConflict(false)
    setDialog(next)
  }
  function close() {
    setDialog(undefined)
    if (conflict) void load()
  }
  async function save(change: TeamChange) {
    if (!team?.canManage || busy || conflict) return
    setBusy(true)
    setError("")
    const result = await api.change(projectId, team.version, change)
    setBusy(false)
    if (!result.ok) {
      const status = result.error instanceof ApiError ? result.error.status : null
      if (status === 401 || status === 403 || status === 404) {
        setData(undefined)
        setDialog(undefined)
        setLoadError(result.error.message)
      } else {
        setError(result.error.message)
        setConflict(status === 409)
      }
      return
    }
    if (!validTeam(result.data, projectId)) {
      setError("未取得最新分工，请刷新团队核对结果")
      setConflict(true)
      return
    }
    setData(result.data)
    setDialog(undefined)
    if (change.action !== "assign") setFilter("all")
    setNotice(notices[change.action])
  }

  const details = { team, close, show }
  const editor = { team, close, save, busy, error, conflict, refresh: close }
  const displayFilter = (filter === "review" && !team.review.length) || (filter === "mine" && !team.me) ? "all" : filter
  return (
    <div className="project-team">
      <div className="team-toolbar">
        <Segmented role="tabs" label="项目团队栏目" items={tabs} value={tab} onChange={setTab} />
        <div className="team-overview">
          {team.snapshot ? <Tag>结束时快照 · 只读</Tag>
            : !team.canManage && <Tag>{team.project.status === "closed" ? "项目已结束 · 只读" : "仅查看"}</Tag>}
          {notice && <span role="status" className="team-success">{notice}</span>}
        </div>
        <div className="team-actions">
          <IconButton label="刷新团队" disabled={loading} onClick={() => void load()}><RefreshCw size={15} /></IconButton>
          {team.canManage && tab === "assignments" && (
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => show({ kind: "area" })}>新增区域</Button>
          )}
          {team.canManage && tab === "members" && team.vacancies.length > 0 &&
            <Button variant="plain" onClick={() => show({ kind: "request" })}>用人需求</Button>}
          {team.canManage && tab === "members" &&
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => show({ kind: "staff" })}>添加监理</Button>}
        </div>
      </div>
      {tab === "catalog" ? <Catalog team={team} show={show} /> : tab === "members" ? <Roster team={team} show={show} />
        : <Assignments team={team} show={show} filter={displayFilter} onFilter={setFilter} />}
      {dialog?.kind === "area" && team.canManage && <AreaEditor {...editor} area={dialog.area} deleting={dialog.deleting} />}
      {dialog?.kind === "specialty" && team.canManage && <SpecialtyEditor {...editor} item={dialog.item} deleting={dialog.deleting} />}
      {dialog?.kind === "staff" && team.canManage && <StaffEditor {...editor} person={dialog.person} removing={dialog.removing} />}
      {dialog?.kind === "member" && <MemberDetail {...details} person={dialog.person} />}
      {dialog?.kind === "assign" && (team.canManage
        ? <AssignmentEditor {...editor} entry={dialog.entry} person={dialog.person} />
        : <AssignmentDetail {...details} entry={dialog.entry} />)}
      {dialog?.kind === "request" && team.canManage && <StaffingRequest team={team} close={close} />}
    </div>
  )
}
