import { apiRequest } from "@/lib/api/client"
import { PROJECT_STAFF_POSITION_LABELS, type ProjectStaffPosition } from "@/lib/api/company-projects"

export const positionLabels = { chief_supervisor: "总监理工程师", ...PROJECT_STAFF_POSITION_LABELS }

export interface Member {
  id: string
  name: string
  position: ProjectStaffPosition | "chief_supervisor"
}
export interface Duty {
  id: string
  specialty: string
  leadId: string | null
  assistantIds: string[]
  needsReview: boolean
}
export interface Area {
  id: string
  name: string
  scopes: Duty[]
}
export interface TeamSummary {
  memberCount: number
  requiredCount: number
  vacantCount: number
  reviewCount: number
}
export type Named = { id: string; name: string }
export interface TeamData {
  catalog?: Named[]
  candidates?: Named[]
  project: { id: string; name: string; status: string }
  version: string
  canManage: boolean
  snapshot: boolean
  meId: string | null
  members: Member[]
  areas: Area[]
  summary: TeamSummary
}

export type TeamChange =
  | { action: "specialty"; specialtyId: string | null; name: string; areaIds: string[] }
  | { action: "removeSpecialty"; specialtyId: string }
  | { action: "addMember"; tenantMemberId: string; position: ProjectStaffPosition }
  | { action: "position"; memberId: string; position: ProjectStaffPosition }
  | { action: "removeMember"; memberId: string }
  | { action: "area"; areaId: string | null; name: string; specialties: string[] }
  | { action: "retire"; areaId: string }
  | { action: "assign"; scopeId: string; leadId: string | null; assistantIds: string[] }

const path = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/team`

export const teamApi = {
  read: (projectId: string, signal: AbortSignal) => apiRequest<TeamData>(path(projectId), { signal }),
  change: (projectId: string, version: string, change: TeamChange) =>
    apiRequest<TeamData>(path(projectId), { method: "PATCH", body: { ...change, version } }),
}

export type Entry = Duty & { area: string }
export type Person = Member & { label: string; leads: Entry[]; assists: Entry[] }
export const rangeLabel = (entry: Entry) => `${entry.area} · ${entry.specialty}`

/** 同名只增加本项目显示序号，提交始终使用任职 ID。 */
function withLabels<T extends Named>(members: T[]) {
  const counts = new Map<string, number>()
  const sequence = new Map<string, number>()
  for (const { name } of members) counts.set(name, (counts.get(name) ?? 0) + 1)
  return members.map((member) => {
    const next = (sequence.get(member.name) ?? 0) + 1
    sequence.set(member.name, next)
    const label = counts.get(member.name) === 1 ? member.name : `${member.name}（${next}）`
    return { ...member, label }
  })
}

export function describeTeam(team: TeamData) {
  const people: Person[] = withLabels(team.members).map((m) => ({ ...m, leads: [], assists: [] }))
  const byId = new Map(people.map((person) => [person.id, person]))
  const entries = team.areas.flatMap((area) => area.scopes.map((item) => ({ ...item, area: area.name })))
  for (const entry of entries) {
    if (entry.leadId) byId.get(entry.leadId)?.leads.push(entry)
    for (const id of entry.assistantIds) byId.get(id)?.assists.push(entry)
  }
  const specialties = [...new Set(entries.map((entry) => entry.specialty))]
  return {
    ...team, people, entries, specialties, candidates: withLabels(team.candidates ?? []),
    catalog: team.catalog ?? specialties.map((name) => ({ id: name, name })),
    nameOf: (id: string | null) => id ? byId.get(id)?.label ?? "未在册" : "待分配",
    me: team.meId ? byId.get(team.meId) : undefined,
    vacancies: entries.filter((item) => !item.leadId),
    review: entries.filter((item) => item.needsReview),
  }
}

export type Team = ReturnType<typeof describeTeam>
export type TeamDialog =
  | { kind: "area"; area?: Area; deleting?: boolean }
  | { kind: "specialty"; item?: Named; deleting?: boolean }
  | { kind: "staff"; person?: Person; removing?: boolean }
  | { kind: "assign"; entry: Entry; person?: Person }
  | { kind: "member"; person: Person }
  | { kind: "request" }
export type Show = (dialog: TeamDialog) => void
