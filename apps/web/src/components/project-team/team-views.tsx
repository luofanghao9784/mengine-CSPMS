import { Avatar, Button, IconButton, Panel, SearchField, Segmented, Tag } from "@lanyun/ui"
import { Building2, ChevronRight, CircleCheck, ClipboardList, Pencil, UserRoundPlus, Users } from "lucide-react"
import { useState } from "react"

import { OptionSelect } from "@/components/ui/select"
import { positionLabels, rangeLabel, type Entry, type Show, type Team } from "./team-api"

type ViewProps = { team: Team; show: Show }

function belongsTo(entry: Entry, id: string | null) {
  return id !== null && (entry.leadId === id || entry.assistantIds.includes(id))
}

function CoveragePanel({ team, show, filter, onFilter }: ViewProps & { filter: string; onFilter: (value: string) => void }) {
  const { requiredCount, vacantCount, reviewCount } = team.summary
  const items = [
    { value: "all", label: "全部" },
    ...(team.me ? [{ value: "mine", label: "与我有关" }] : []),
    { value: "vacant", label: "待分配", count: vacantCount },
    ...(reviewCount ? [{ value: "review", label: "待复核", count: reviewCount }] : []),
  ]
  const visible = (entry: Entry) => {
    if (filter === "mine") return belongsTo(entry, team.meId)
    if (filter === "vacant") return !entry.leadId
    if (filter === "review") return entry.needsReview
    return true
  }
  const byId = new Map(team.entries.map((entry) => [entry.id, entry]))
  const areas = team.areas.filter((area) => area.scopes.some((scope) => visible(byId.get(scope.id)!)))

  return (
    <Panel title="区域分工" className="team-coverage" flush
      meta={requiredCount > 0 && `已分配 ${requiredCount - vacantCount} / ${requiredCount} 项`}
      action={requiredCount > 0 && <Segmented label="筛选责任" size="sm" items={items} value={filter} onChange={onFilter} />}>
      {!requiredCount ? (
        <div className="team-empty">
          <ClipboardList size={32} />
          <strong>待设置分工</strong>
          <p>{team.canManage ? "先添加楼栋、标段或桩号，也可以用“全项目”统一安排专业。" : "本项目暂未划分责任范围，可先查看监理成员。"}</p>
          {team.canManage && <Button onClick={() => show({ kind: "area" })}>设置首个区域</Button>}
        </div>
      ) : !areas.length ? (
        <div className="team-empty">
          <CircleCheck size={26} />
          {filter === "mine" ? "暂无与我有关的分工" : filter === "review" ? "暂无需要复核的分工" : "所有责任范围均已指定主责"}
          <Button variant="plain" onClick={() => onFilter("all")}>查看全部</Button>
        </div>
      ) : (
        <div className="team-table-wrap">
          <table className="team-matrix" aria-label="区域专业分工表">
            <thead><tr>
              <th scope="col">责任区域</th>
              {team.specialties.map((item) => <th key={item} scope="col">{item}</th>)}
            </tr></thead>
            <tbody>{areas.map((area) => {
              const row = new Map(area.scopes.map((duty) => [duty.specialty, byId.get(duty.id)!]))
              return (
                <tr key={area.id}>
                  <th scope="row">
                    <div className="team-row">
                      <Building2 size={16} /><span>{area.name}</span>
                      {team.canManage && <IconButton size="sm" label={`编辑区域 ${area.name}`}
                        onClick={() => show({ kind: "area", area })}><Pencil size={14} /></IconButton>}
                    </div>
                  </th>
                  {team.specialties.map((specialty) => {
                    const entry = row.get(specialty)
                    if (!entry) return (
                      <td key={specialty} className="team-inactive">
                        <span className="team-mobile-label">{specialty}</span>不涉及
                      </td>
                    )
                    const owner = team.nameOf(entry.leadId)
                    const helpers = entry.assistantIds.map(team.nameOf).join("、")
                    return (
                      <td key={specialty}>
                        <button type="button" className="team-cell" data-gap={!entry.leadId || undefined}
                          disabled={!visible(entry)} onClick={() => show({ kind: "assign", entry })}
                          aria-label={`${entry.area} ${specialty} ${owner}${helpers ? " 协作 " + helpers : ""}${entry.needsReview ? " 待复核" : ""}`}>
                          <span className="team-mobile-label">{specialty}</span>
                          {entry.leadId ? <Avatar name={owner} size="sm" /> : <UserRoundPlus size={16} />}
                          <span>
                            <strong>{owner}</strong>
                            {helpers && <small>{helpers} 协作</small>}
                            {entry.needsReview && <Tag size="sm" tone="amber">待复核</Tag>}
                          </span>
                        </button>
                      </td>
                    )
                  })}
                </tr>
              )
            })}</tbody>
          </table>
        </div>
      )}
      <p className="team-note">
        {team.canManage ? "点击单元格安排主责与协作，点击区域旁的编辑按钮调整适用专业。" : "点击分工查看主责和协作人员。"}
        现场分工不改变正式岗位和系统权限。
      </p>
    </Panel>
  )
}

function Pending({ team, show, entries, review = false }: ViewProps & { entries: Entry[]; review?: boolean }) {
  return (
    <Panel title={review ? "岗位变动" : "待分配"} meta={`${entries.length} 项`}
      action={!review && team.canManage && entries.length > 0 &&
        <Button variant="plain" onClick={() => show({ kind: "request" })}>用人需求</Button>}>
      {review && <p className="team-muted">公司调整了人员岗位，请复核下列分工。</p>}
      {entries.length ? <div className="team-pending">
        {entries.map((entry) => (
          <button className="team-line" key={entry.id} type="button" onClick={() => show({ kind: "assign", entry })}>
            <span>
              <strong>{rangeLabel(entry)}</strong>
              <small>{review ? `主责 · ${team.nameOf(entry.leadId)}` : entry.assistantIds.length
                ? `${entry.assistantIds.map(team.nameOf).join("、")} 协作` : "尚无主责人"}</small>
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div> : <p className="team-muted">{team.entries.length ? "所有责任范围均已指定主责" : "设置区域和专业后显示空缺"}</p>}
    </Panel>
  )
}

export function Assignments({ team, show, filter, onFilter }: ViewProps & { filter: string; onFilter: (value: string) => void }) {
  return (
    <div className="team-layout">
      <CoveragePanel team={team} show={show} filter={filter} onFilter={onFilter} />
      <aside className="team-side">
        {team.review.length > 0 && <Pending team={team} show={show} entries={team.review} review />}
        <Pending team={team} show={show} entries={team.vacancies} />
        {team.me && <Panel title="我的分工" action={<Button variant="plain"
          onClick={() => show({ kind: "member", person: team.me! })}>查看范围</Button>}>
          <div className="team-row">
            <Avatar name={team.me.name} />
            <span><strong>{team.me.label}</strong><small>{positionLabels[team.me.position]}</small></span>
          </div>
          <p className="mt-3">主责 {team.me.leads.length} 项　协作 {team.me.assists.length} 项</p>
        </Panel>}
      </aside>
    </div>
  )
}

export function Roster({ team, show }: ViewProps) {
  const [position, setPosition] = useState("all")
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const people = team.people.filter((person) => {
    if (position !== "all" && person.position !== position) return false
    return [person.label, positionLabels[person.position], ...person.leads.map(rangeLabel),
      ...person.assists.map(rangeLabel)].some((value) => value.toLowerCase().includes(query))
  })
  return (
    <Panel title="在册监理" meta={`${people.length} 人`} flush
      action={<div className="team-filters">
        <SearchField aria-label="搜索监理成员" placeholder="搜姓名、区域、专业" value={search}
          onChange={(event) => setSearch(event.target.value)} />
        <OptionSelect aria-label="按正式岗位筛选" value={position} onValueChange={setPosition} options={[
          { value: "all", label: "全部岗位" },
          ...Object.entries(positionLabels).map(([value, label]) => ({ value, label })),
        ]} />
      </div>}>
      {people.length ? <>
        <div className="team-roster team-roster-header" aria-hidden="true">
          <span>姓名</span><span>公司任命岗位</span><span>主责范围</span><span>协作范围</span><span>分工状态</span>
        </div>
        {people.map((person) => (
          <button key={person.id} className="team-roster" type="button" aria-label={`查看成员 ${person.label}`}
            onClick={() => show({ kind: "member", person })}>
            <span className="team-row"><Avatar name={person.name} /><strong>{person.label}</strong></span>
            <span>{positionLabels[person.position]}</span>
            <span className="team-range"><span>主责</span>{person.leads.map(rangeLabel).join("、") || "—"}</span>
            <span className="team-range"><span>协作</span>{person.assists.map(rangeLabel).join("、") || "—"}</span>
            <span>{person.position === "chief_supervisor" ? <Tag tone="blue">项目统筹</Tag> :
              person.leads.length + person.assists.length > 0 ? <Tag tone="green">已分工</Tag> : <Tag tone="amber">待分工</Tag>}</span>
            <ChevronRight size={16} />
          </button>
        ))}
      </> : (
        <div className="team-empty">
          <Users size={26} />
          {team.people.length ? "没有匹配的在册成员" : "暂无在册监理，请联系公司派驻人员"}
          {team.people.length > 0 && <Button variant="plain" onClick={() => {
            setPosition("all")
            setSearch("")
          }}>清空筛选</Button>}
        </div>
      )}
      <p className="team-note">名单和岗位随公司派驻同步。总监统筹全项目，可另行承担具体范围。</p>
    </Panel>
  )
}
