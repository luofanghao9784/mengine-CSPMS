import { Button, Checkbox, IconButton, Panel, SearchField } from "@lanyun/ui"
import { Pencil, Plus, Trash2 } from "lucide-react"
import { useState } from "react"

import { Input } from "@/components/ui/input"
import { OptionSelect } from "@/components/ui/select"
import { PROJECT_STAFF_POSITION_LABELS, type ProjectStaffPosition } from "@/lib/api/company-projects"
import { EditorFrame, toggle, type EditorProps } from "./edit-team"
import { positionLabels, rangeLabel, type Named, type Person, type Show, type Team } from "./team-api"

export function Catalog({ team, show }: { team: Team; show: Show }) {
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const lists = [
    {
      label: "区域", create: () => show({ kind: "area" }),
      rows: team.areas.map((area) => ({
        ...area, links: area.scopes.map((item) => item.specialty),
        open: (deleting: boolean) => show({ kind: "area", area, deleting }),
      })),
    },
    {
      label: "专业", create: () => show({ kind: "specialty" }),
      rows: team.catalog.map((item) => ({
        ...item, links: team.entries.filter((entry) => entry.specialty === item.name).map((entry) => entry.area),
        open: (deleting: boolean) => show({ kind: "specialty", item, deleting }),
      })),
    },
  ]
  return <>
    <SearchField aria-label="搜索区域或专业" placeholder="搜区域或专业" value={search}
      onChange={(event) => setSearch(event.target.value)} />
    <div className="team-catalog">
      {lists.map(({ label, rows, create }) => {
        const matches = rows.filter((item) => [item.name, ...item.links].some((name) => name.toLowerCase().includes(query)))
        return <Panel key={label} title={label} action={team.canManage &&
          <Button variant="plain" icon={<Plus size={15} />} onClick={create}>新增{label}</Button>}>
          {!matches.length && <div className="team-empty">{query ? "没有匹配的" : "暂无"}{label}</div>}
          {matches.map((item) => (
            <div key={item.id} className="team-row team-catalog-row">
              <span><strong>{item.name}</strong><small>{item.links.join("、") || "未关联"}</small></span>
              {team.canManage && <>
                <IconButton label={`编辑${label} ${item.name}`} onClick={() => item.open(false)}><Pencil size={15} /></IconButton>
                <IconButton label={`删除${label} ${item.name}`} onClick={() => item.open(true)}><Trash2 size={15} /></IconButton>
              </>}
            </div>
          ))}
        </Panel>
      })}
    </div>
  </>
}

export function SpecialtyEditor({ item, deleting, ...props }: EditorProps & { item?: Named; deleting?: boolean }) {
  const { team, busy, save } = props
  const linked = team.areas.filter((a) => a.scopes.some((s) => s.specialty === item?.name))
  const [name, setName] = useState(item?.name ?? "")
  const [areaIds, setAreas] = useState(linked.map((a) => a.id))
  const [confirm, setConfirm] = useState(false)
  const removed = linked.filter((a) => deleting || !areaIds.includes(a.id))
  const dirty = name !== (item?.name ?? "") || removed.length > 0 || areaIds.length !== linked.length
  function submit() {
    if (item && deleting) return save({ action: "removeSpecialty", specialtyId: item.id })
    if (removed.length && !confirm) return setConfirm(true)
    save({ action: "specialty", specialtyId: item?.id ?? null, name: name.trim(), areaIds })
  }
  return <EditorFrame {...props} dirty={!deleting && dirty} title={deleting ? "删除专业" : item ? "编辑专业" : "新增专业"}
    actions={<>
      {confirm && <Button disabled={busy} onClick={() => setConfirm(false)}>返回编辑</Button>}
      <Button variant={confirm || deleting ? "danger" : "primary"} loading={busy}
        disabled={!deleting && (!dirty || !name.trim())} onClick={submit}>
        {deleting ? "确认删除" : confirm ? "确认取消范围" : "保存专业"}
      </Button>
    </>}>
    {deleting || confirm ? <>
      <p>{deleting ? `确认删除「${item?.name}」？` : `取消「${item?.name}」以下范围？`}{removed.length > 0 && "对应分工将结束。"}</p>
      {removed.map((a) => {
        const entry = a.scopes.find((s) => s.specialty === item?.name)!
        return <div key={a.id}><strong>{a.name}</strong>　主责 {team.nameOf(entry.leadId)}
          {entry.assistantIds.length > 0 && `，协作 ${entry.assistantIds.map(team.nameOf).join("、")}`}</div>
      })}
    </> : <>
      <label>专业名称<Input maxLength={24} value={name} onChange={(event) => setName(event.target.value)} /></label>
      {team.areas.length > 0 && <fieldset><legend>适用区域</legend><div className="team-checks">
        {team.areas.map((a) => <Checkbox key={a.id} label={a.name} checked={areaIds.includes(a.id)}
          onChange={() => setAreas(toggle(areaIds, a.id))} />)}
      </div></fieldset>}
    </>}
  </EditorFrame>
}

const positions = Object.entries(PROJECT_STAFF_POSITION_LABELS).map(([value, label]) => ({ value, label }))

export function StaffEditor({ person, removing, ...props }: EditorProps & { person?: Person; removing?: boolean }) {
  const { team, busy, save } = props
  const [search, setSearch] = useState("")
  const [id, setId] = useState("")
  const [position, setPosition] = useState<ProjectStaffPosition | "">(
    person && person.position !== "chief_supervisor" ? person.position : "")
  const candidates = team.candidates
  const matches = candidates.filter((m) => m.label.toLowerCase().includes(search.trim().toLowerCase()))
  const dirty = !!id || position !== (person?.position ?? "")
  function submit() {
    if (person && removing) return save({ action: "removeMember", memberId: person.id })
    if (!position) return
    if (person) save({ action: "position", memberId: person.id, position })
    else if (id) save({ action: "addMember", tenantMemberId: id, position })
  }
  return <EditorFrame {...props} dirty={dirty} title={removing ? "移出项目" : person ? "调整岗位" : "添加监理"}
    actions={<Button variant={removing ? "danger" : "primary"} loading={busy}
      disabled={!removing && (!position || (person ? !dirty : !id))} onClick={submit}>
      {removing ? "确认移出" : person ? "保存岗位" : "确认添加"}
    </Button>}>
    {person ? <>
      <strong>{person.label} · {positionLabels[person.position]}</strong>
      {removing && <p className="team-caution">将取消本项目访问权限，结束当前分工。</p>}
      {person.leads.length > 0 && <p>主责　{person.leads.map(rangeLabel).join("、")}</p>}
      {person.assists.length > 0 && <p>协作　{person.assists.map(rangeLabel).join("、")}</p>}
      {!removing && !!(person.leads.length + person.assists.length) && <p className="team-caution">改岗后需复核以上分工。</p>}
    </> : <>
      <Input type="search" aria-label="搜索公司人员" placeholder="搜索公司人员" value={search}
        onChange={(event) => { setId(""); setSearch(event.target.value) }} />
      <div className="team-candidates">
        {!matches.length && (search ? "未找到匹配人员" : "暂无可添加人员")}
        {matches.map((m) => <label key={m.id}>
          <input type="radio" name="candidate" value={m.id} checked={id === m.id} onChange={() => setId(m.id)} />
          {m.label}
        </label>)}
      </div>
    </>}
    {!removing && <div className="team-fields gap-1">
      <label htmlFor="team-position">项目岗位</label>
      <OptionSelect id="team-position" aria-label="项目岗位" className="w-full" value={position}
        options={person ? positions : [{ label: "请选择岗位", value: "" }, ...positions]} onValueChange={(next) => setPosition(next as ProjectStaffPosition)} />
    </div>}
  </EditorFrame>
}
