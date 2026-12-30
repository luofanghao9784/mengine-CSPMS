import { Button, Tag } from "@lanyun/ui"
import { ChevronRight } from "lucide-react"
import { useState } from "react"

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { OptionSelect } from "@/components/ui/select"
import { positionLabels, rangeLabel, type Entry, type Person, type Show, type Team } from "./team-api"

interface DetailProps {
  team: Team
  close: () => void
  show: Show
}

export function MemberDetail({ team, person, close, show }: DetailProps & { person: Person }) {
  const [selected, setSelected] = useState(team.vacancies[0]?.id ?? "")
  const gap = team.vacancies.find((item) => item.id === selected)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent kind="form" className="team-dialog" showCloseButton>
        <DialogHeader>
          <DialogTitle>{person.label}</DialogTitle>
          <DialogDescription>{positionLabels[person.position]}</DialogDescription>
        </DialogHeader>
        <div className="team-form team-fields">
          {!person.leads.length && !person.assists.length && <p className="team-muted">暂无个人分工</p>}
          {([["主责", person.leads], ["协作", person.assists]] as const).map(([name, entries]) => entries.length > 0 && (
            <section key={name}>
              <strong>{name}范围 · {entries.length} 项</strong>
              {entries.map((entry) => (
                <button key={entry.id} type="button" className="team-line"
                  onClick={() => show({ kind: "assign", entry })}>
                  <span>{rangeLabel(entry)} {entry.needsReview && <Tag tone="amber">待复核</Tag>}</span><ChevronRight size={15} />
                </button>
              ))}
            </section>
          ))}
          {team.canManage && person.position !== "chief_supervisor" && (
            <div className="team-row">
              <Button variant="outline" onClick={() => show({ kind: "staff", person })}>调整岗位</Button>
              <Button variant="danger-text" onClick={() => show({ kind: "staff", person, removing: true })}>移出项目</Button>
            </div>
          )}
          {team.canManage && gap && (
            <div className="team-field">
              <label htmlFor="team-gap">选择待分配范围</label>
              <OptionSelect id="team-gap" aria-label="选择待分配范围" className="w-full"
                options={team.vacancies.map((entry) => ({ value: entry.id, label: rangeLabel(entry) }))}
                value={selected} onValueChange={setSelected} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>关闭</Button>
          {team.canManage && gap && <Button variant="primary" onClick={() => show({ kind: "assign", entry: gap, person })}>
            安排分工
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AssignmentDetail({ team, entry, close, show }: DetailProps & { entry: Entry }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent kind="form" className="team-dialog">
        <DialogHeader>
          <DialogTitle>{rangeLabel(entry)}</DialogTitle>
        </DialogHeader>
        <div className="team-form">
          {!entry.leadId && <p className="team-caution">主责待分配</p>}
          {[entry.leadId, ...entry.assistantIds].map((id) => {
            const person = team.people.find((member) => member.id === id)
            if (!person) return null
            return <button key={id} type="button" className="team-line"
              aria-label={`${id === entry.leadId ? "主责" : "协作"} ${person.label} ${positionLabels[person.position]}`}
              onClick={() => show({ kind: "member", person })}>
              <span className="team-row">
                <Tag tone={id === entry.leadId ? "blue" : "green"}>{id === entry.leadId ? "主责" : "协作"}</Tag>
                <span><strong>{person.label}</strong><small>{positionLabels[person.position]}</small></span>
              </span>
              <ChevronRight size={15} />
            </button>
          })}
          {entry.needsReview && <p className="team-muted mt-2">岗位变动，待总监复核</p>}
        </div>
        <DialogFooter><Button onClick={close}>关闭</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
