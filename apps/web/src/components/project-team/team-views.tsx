import { Avatar, Button, IconButton, Panel, SearchField, Segmented, Tag } from "@lanyun/ui"
import { ChevronRight, CircleCheck, ClipboardList, Pencil, UserRoundPlus, Users } from "lucide-react"
import { useState, type CSSProperties } from "react"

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
      action={requiredCount > 0 &&
        <Segmented label="筛选责任" size="sm" items={items} value={filter} onChange={onFilter} />}>
      {!requiredCount ? (
        <div className="team-empty">
          <ClipboardList size={32} />
          <strong>待设置分工</strong>
        </div>
      ) : !areas.length ? (
        <div className="team-empty">
          <CircleCheck size={26} />
          {filter === "mine" ? "暂无个人分工" : filter === "review" ? "暂无待复核分工" : "已全部分配"}
          <Button variant="plain" onClick={() => onFilter("all")}>查看全部</Button>
        </div>
      ) : (
        <div className="team-table-wrap">
          <table className="team-matrix" aria-label="区域专业分工表"
            style={{ "--team-columns": team.specialties.length } as CSSProperties} data-filtered={filter !== "all" || undefined}>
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
                      <span>{area.name}</span>
                      {team.canManage && <IconButton size="sm" label={`编辑区域 ${area.name}`}
                        onClick={() => show({ kind: "area", area })}><Pencil size={14} /></IconButton>}
                    </div>
                  </th>
                  {team.specialties.map((specialty) => {
                    const entry = row.get(specialty)
                    if (!entry) return (
                      <td key={specialty} className="team-inactive" title="不涉及">
                        <span className="team-mobile-label">{specialty}</span><span className="sr-only">不涉及</span><span aria-hidden="true">—</span>
                      </td>
                    )
                    const owner = team.nameOf(entry.leadId)
                    const names = entry.assistantIds.map(team.nameOf)
                    const helpers = names.join("、")
                    const count = names.length
                    const tooltip = helpers ? [`主责 ${owner}`, ...names.map((name) => `协作 ${name}`)].join("\n") : owner
                    return (
                      <td key={specialty}>
                        <button type="button" className="team-cell" data-gap={!entry.leadId || undefined}
                          disabled={!visible(entry)} onClick={() => show({ kind: "assign", entry })}
                          aria-label={`${entry.area} ${specialty} ${owner}${helpers ? " 协作 " + helpers : ""}${entry.needsReview ? " 待复核" : ""}`}>
                          <span className="team-mobile-label">{specialty}</span>
                          <span className="team-duty" title={tooltip}>
                            <strong>{!entry.leadId && <UserRoundPlus size={15} />}{owner}</strong>
                            {helpers && <small>协作 {count > 1 ? `${count} 人` : helpers}</small>}
                            {entry.needsReview && <Tag size="sm" tone="amber">待复核</Tag>}
                          </span>
                          {team.canManage && entry.leadId
                            ? <Pencil className="team-cell-action" size={14} />
                            : !team.canManage && <ChevronRight className="team-cell-action" size={15} />}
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
    </Panel>
  )
}

function Pending({ team, show, entries, review = false }: ViewProps & { entries: Entry[]; review?: boolean }) {
  const title = review ? "待复核" : "待分配"
  return (
    <Panel title={title} meta={`${entries.length} 项`}>
      <div className="team-pending" role="region" aria-label={title}>
        {entries.map((entry) => (
          <button className="team-line" key={entry.id} type="button" onClick={() => show({ kind: "assign", entry })}>
            <span>
              <strong>{rangeLabel(entry)}</strong>
              {review ? <small>主责　{team.nameOf(entry.leadId)}</small> : entry.assistantIds.length > 0 &&
                <small title={entry.assistantIds.map(team.nameOf).join("\n")}>
                  协作　{entry.assistantIds.length > 1 ? `${entry.assistantIds.length} 人` : team.nameOf(entry.assistantIds[0]!)}
                </small>}
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </Panel>
  )
}

export function Assignments({ team, show, filter, onFilter }: ViewProps & { filter: string; onFilter: (value: string) => void }) {
  const mine = team.me ? [...team.me.leads, ...team.me.assists] : []
  const hasSidebar = filter === "all" && team.review.length + team.vacancies.length + mine.length > 0
  return (
    <div className="team-layout" data-wide={team.specialties.length > 4 || undefined}>
      <CoveragePanel team={team} show={show} filter={filter} onFilter={onFilter} />
      {hasSidebar && <aside className="team-side">
        {team.review.length > 0 && <Pending team={team} show={show} entries={team.review} review />}
        {team.vacancies.length > 0 && <Pending team={team} show={show} entries={team.vacancies} />}
        {mine.length > 0 && <Panel title="我的分工" meta={`${mine.length} 项`}>
          <div className="team-pending" role="region" aria-label="我的分工">
            {mine.map((entry) => {
              const lead = entry.leadId === team.meId
              const role = lead ? "主责" : "协作"
              return (
                <button className="team-line" key={entry.id} type="button" aria-label={`${role} ${rangeLabel(entry)}`}
                  onClick={() => show({ kind: "assign", entry })}>
                  <span className="team-row">
                    <Tag size="sm" tone={lead ? "blue" : "green"}>{role}</Tag>
                    <span>{rangeLabel(entry)}</span>
                  </span>
                  <ChevronRight size={15} />
                </button>
              )
            })}
          </div>
        </Panel>}
      </aside>}
    </div>
  )
}

function Ranges({ label, entries }: { label: string; entries: Entry[] }) {
  const names = entries.map(rangeLabel)
  return (
    <span className="team-range" title={names.join("\n")}>
      <span className="team-mobile-label">{label}</span>
      <span>
        {names.length ? names.slice(0, 2).map((name) => <span key={name}>{name}</span>) : "—"}
        {names.length > 2 && <small>另 {names.length - 2} 项</small>}
      </span>
    </span>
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
          <span>姓名</span><span>岗位</span><span>主责范围</span><span>协作范围</span><span>状态</span>
        </div>
        {people.map((person) => (
          <button key={person.id} className="team-roster" type="button" aria-label={`查看成员 ${person.label}`}
            onClick={() => show({ kind: "member", person })}>
            <span className="team-row"><Avatar name={person.name} /><strong>{person.label}</strong></span>
            <span>{positionLabels[person.position]}</span>
            <Ranges label="主责" entries={person.leads} />
            <Ranges label="协作" entries={person.assists} />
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
    </Panel>
  )
}
