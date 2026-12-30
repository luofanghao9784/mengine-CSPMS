import { Button, Tag } from "@lanyun/ui"
import { ChevronRight, Copy } from "lucide-react"
import { useState } from "react"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { OptionSelect } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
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
      <DialogContent kind="form" showCloseButton>
        <DialogHeader>
          <DialogTitle>{person.label}</DialogTitle>
          <DialogDescription>{positionLabels[person.position]}</DialogDescription>
        </DialogHeader>
        <div className="team-form team-fields">
          {team.canManage && person.position !== "chief_supervisor" && (
            <div className="team-row">
              <Button variant="outline" onClick={() => show({ kind: "staff", person })}>调整岗位</Button>
              <Button variant="danger-text" onClick={() => show({ kind: "staff", person, removing: true })}>移出项目</Button>
            </div>
          )}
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
          {team.canManage && gap && (
            <div className="team-fields">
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
      <DialogContent kind="form">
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
              <span>{id === entry.leadId ? "主责" : "协作"}　{person.label}<small>{positionLabels[person.position]}</small></span>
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

export function StaffingRequest({ team, close }: Pick<DetailProps, "team" | "close">) {
  const [position, setPosition] = useState("")
  const [count, setCount] = useState("")
  const [arrival, setArrival] = useState("")
  const [draft, setDraft] = useState<string | null>(null)
  const [status, setStatus] = useState("")
  const [copied, setCopied] = useState(false)
  const dirty = !copied && (!!position || !!count || !!arrival || draft !== null)
  const { requestClose, discardDialog } = useFormDismiss({ open: true, dirty, onClose: close })

  function generate() {
    if (!position.trim() || !/^[1-9]\d{0,3}$/u.test(count) || !arrival.trim()) {
      return setStatus("请补全岗位、人数和到岗时间，人数应为正整数")
    }
    const lines = team.vacancies.map((item, index) => `${index + 1}. ${rangeLabel(item)}（缺主责）`)
    setDraft([
      `${team.project.name} · 用人需求`,
      `现有 ${team.vacancies.length} 项分工待指定主责`,
      ...lines,
      `申请增派 ${position.trim()} ${count} 人，期望 ${arrival.trim()} 到岗。`,
    ].join("\n"))
    setStatus("")
    setCopied(false)
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setStatus("摘要已复制")
      setCopied(true)
    } catch {
      setStatus("自动复制失败，请选中摘要手动复制")
      const field = document.getElementById("team-request")
      if (field instanceof HTMLTextAreaElement) field.select()
    }
  }
  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent kind="form">
          <DialogHeader>
            <DialogTitle>用人需求</DialogTitle>
            <DialogDescription>{team.vacancies.length} 项待分配主责</DialogDescription>
          </DialogHeader>
          <div className="team-form team-fields">
            {draft === null ? <>
              <div className="team-change">{team.vacancies.map((entry) => <p key={entry.id}>{rangeLabel(entry)}</p>)}</div>
              <label>所需岗位<Input value={position} maxLength={60} placeholder="如 专业监理工程师"
                onChange={(event) => setPosition(event.target.value)} /></label>
              <label>所需人数<Input value={count} inputMode="numeric" maxLength={4}
                onChange={(event) => setCount(event.target.value)} /></label>
              <label>到岗时间<Input value={arrival} maxLength={60} placeholder="如 下周一上午"
                onChange={(event) => setArrival(event.target.value)} /></label>
            </> : (
              <label>需求摘要<Textarea id="team-request" rows={9} value={draft}
                onChange={(event) => { setDraft(event.target.value); setStatus(""); setCopied(false) }} /></label>
            )}
            {status && <p role="status">{status}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={requestClose}>关闭</Button>
            {draft === null ? <Button variant="primary" onClick={generate}>生成摘要</Button>
              : <Button variant="primary" icon={<Copy size={14} />} disabled={!draft.trim()} onClick={() => void copy(draft)}>复制摘要</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  )
}
