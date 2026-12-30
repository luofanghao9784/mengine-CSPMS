import { Button, Checkbox, Tag } from "@lanyun/ui"
import { useState, type ReactNode } from "react"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { OptionSelect } from "@/components/ui/select"
import { positionLabels, rangeLabel, type Area, type Duty, type Entry, type Person, type Team, type TeamChange } from "./team-api"

export interface EditorProps {
  team: Team
  close: () => void
  save: (change: TeamChange) => void
  busy: boolean
  error: string
  conflict: boolean
  refresh: () => void
}

export function EditorFrame({ close, busy, error, conflict, refresh, dirty, title, children, actions }: EditorProps & {
  dirty: boolean; title: string; children: ReactNode; actions: ReactNode
}) {
  const { requestClose, discardDialog } = useFormDismiss({ open: true, busy, dirty: dirty && !conflict, onClose: close })
  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent kind="form" className="team-dialog">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div className="team-form">
            <fieldset disabled={busy || conflict} className="team-fields">{children}</fieldset>
            {error && <p role="alert" className="text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={requestClose}>取消</Button>
            {conflict ? <Button variant="primary" onClick={refresh}>刷新团队</Button> : actions}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  )
}

export function ImpactRow({ name, duty, team }: { name: string; duty: Duty; team: Team }) {
  return <div className="team-impact">
    <strong>{name}</strong>
    <ul className="team-people" aria-label={`${name}的分工`}>
      <li>主责 {team.nameOf(duty.leadId)}</li>
      {duty.assistantIds.map((id) => <li key={id}>协作 {team.nameOf(id)}</li>)}
    </ul>
  </div>
}

const presets = ["土建", "机电", "安全", "道路", "桥梁", "给排水", "暖通", "电气", "装饰", "园林"]
const normalize = (text: string) => text.normalize("NFKC").trim()
const key = (text: string) => normalize(text).replace(/\s/gu, "").toLowerCase()
export const toggle = (values: string[], value: string) =>
  values.includes(value) ? values.filter((item) => item !== value) : [...values, value]

export function AreaEditor({ area, deleting, ...props }: EditorProps & { area?: Area; deleting?: boolean }) {
  const { team, busy, save } = props
  const original = area?.scopes.map((item) => item.specialty) ?? []
  const [name, setName] = useState(area?.name ?? "")
  const [specialties, setSpecialties] = useState(original)
  const [custom, setCustom] = useState("")
  const [added, setAdded] = useState<string[]>([])
  const [warning, setWarning] = useState("")
  const [confirm, setConfirm] = useState<"retire" | "reduce" | null>(deleting ? "retire" : null)
  const options = [...new Set([...team.catalog.map((item) => item.name), ...presets, ...added])]
  const removed = area?.scopes.filter((item) => confirm === "retire" || !specialties.includes(item.specialty)) ?? []
  const dirty = name !== (area?.name ?? "") || original.length !== specialties.length ||
    original.some((item) => !specialties.includes(item)) || !!custom.trim() || added.length > 0
  function addCustom() {
    const value = normalize(custom)
    if (!value || value.length > 24) return setWarning("请输入 1 至 24 个字的专业名称")
    const matches = options.find((item) => key(item) === key(value))
    if (!matches) setAdded([...added, value])
    if (!specialties.includes(matches ?? value)) setSpecialties([...specialties, matches ?? value])
    setWarning("")
    setCustom("")
  }
  function submit() {
    if (busy) return
    if (area && confirm === "retire") return save({ action: "retire", areaId: area.id })
    if (!normalize(name)) return setWarning("请填写区域名称")
    if (custom.trim()) return setWarning("请先添加自定义专业或清空输入框")
    if (specialties.length > 32) return setWarning("每个区域最多选 32 个专业")
    if (removed.length && !confirm) return setConfirm("reduce")
    save({ action: "area", areaId: area?.id ?? null, name: normalize(name), specialties })
  }
  return (
    <EditorFrame {...props} dirty={dirty} title={confirm === "retire" ? "删除区域" : area ? "编辑区域" : "新增区域"}
      actions={confirm ? <>
        <Button disabled={busy} onClick={() => setConfirm(null)}>返回编辑</Button>
        <Button variant="danger" loading={busy} onClick={submit}>
          {confirm === "retire" ? "确认删除" : "确认取消范围"}
        </Button>
      </> : <>
        {area && <Button variant="danger-text" disabled={busy} onClick={() => setConfirm("retire")}>删除区域</Button>}
        <Button variant="primary" loading={busy} onClick={submit}>保存区域</Button>
      </>}>
      {confirm ? (
        <div className="team-fields">
          <p>{removed.length ? `将结束「${area?.name}」以下 ${removed.length} 个范围的分工，保留历史。` : `确认删除「${area?.name}」？`}</p>
          {removed.map((item) => <ImpactRow key={item.id} name={item.specialty} duty={item} team={team} />)}
        </div>
      ) : <>
        <div>
          <label htmlFor="team-area">区域名称</label>
          <div className="team-row mt-1">
            <Input id="team-area" value={name} maxLength={40} placeholder="如 2 号楼、地下车库、K0+000 至 K1+200"
              onChange={(event) => setName(event.target.value)} />
            <Button variant="plain" onClick={() => setName("全项目")}>使用全项目</Button>
          </div>
        </div>
        <fieldset>
          <legend>适用专业<small>已选 {specialties.length} 项</small></legend>
          <div className="team-checks">{options.map((item) => (
            <Checkbox key={item} label={item} checked={specialties.includes(item)}
              onChange={() => { setSpecialties(toggle(specialties, item)); setWarning("") }} />
          ))}</div>
          <div className="team-row mt-2">
            <Input aria-label="自定义专业" placeholder="输入其他专业" maxLength={24} value={custom}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); addCustom() }
              }}
              onChange={(event) => { setCustom(event.target.value); setWarning("") }} />
            <Button variant="outline" onClick={addCustom}>添加专业</Button>
          </div>
        </fieldset>
        {warning && <p role="alert" className="text-destructive">{warning}</p>}
      </>}
    </EditorFrame>
  )
}

export function AssignmentEditor({ entry, person, ...props }: EditorProps & { entry: Entry; person?: Person }) {
  const { team, busy, save } = props
  const [leadId, setLead] = useState(person?.id ?? entry.leadId)
  const [selected, setSelected] = useState(entry.assistantIds)
  // 试选主责时只排除当前人，改选后仍保留原来的协作勾选。
  const assistants = selected.filter((id) => id !== leadId)
  const original = new Set(entry.assistantIds)
  const changed = entry.leadId !== leadId
  const dirty = changed || assistants.length !== original.size || assistants.some((id) => !original.has(id))
  const submit = () => save({ action: "assign", scopeId: entry.id, leadId, assistantIds: assistants })
  return (
    <EditorFrame {...props} title={rangeLabel(entry)} dirty={dirty}
      actions={<Button variant="primary" disabled={!dirty && !entry.needsReview} loading={busy} onClick={submit}>
        {changed && entry.leadId ? (leadId ? "确认更换主责" : "确认释放主责") : entry.needsReview ? "确认复核" : "保存分工"}
      </Button>}>
      {entry.needsReview && <p className="team-caution">人员岗位已变动，请复核分工。</p>}
      <div className="team-field">
        <div className="team-row">
          <label htmlFor="team-lead">主责人</label>
          {leadId && original.has(leadId) && <Tag size="sm" tone="blue">协作转主责</Tag>}
          {dirty && !leadId && <Tag size="sm" tone="amber">待分配</Tag>}
        </div>
        <OptionSelect id="team-lead" aria-label="主责人" className="w-full" value={leadId ?? "none"}
          options={[{ value: "none", label: "暂不指定" }, ...team.people.map((member) => ({
            value: member.id, label: `${member.label} ${positionLabels[member.position]}`,
          }))]}
          onValueChange={(value) => setLead(value === "none" ? null : value)} />
        {changed && entry.leadId && <small>原主责 {team.nameOf(entry.leadId)}</small>}
      </div>
      <fieldset>
        <legend>协作人<small>已选 {assistants.length} 人</small></legend>
        <div className="team-checks team-helpers">
          {team.people.filter((member) => member.id !== leadId).map((member) => {
            const active = assistants.includes(member.id)
            const change = active === original.has(member.id) ? "" : active ? "新增协作" : "取消协作"
            const position = positionLabels[member.position]
            return <Checkbox key={member.id} checked={active} description={position}
              aria-label={[member.label, change, position].filter(Boolean).join(" ")}
              label={<span className="team-person-label">
                <span>{member.label}</span>
                {change && <Tag size="sm" tone={active ? "green" : "amber"}>{change}</Tag>}
              </span>}
              onChange={() => setSelected(toggle(selected, member.id))} />
          })}
          {team.people.length === 1 && leadId && <p className="team-muted">暂无其他在册人员</p>}
        </div>
      </fieldset>
    </EditorFrame>
  )
}
