import { getProjectAccessCache } from "@/lib/api/project-access-cache"
import { apiRequest } from "@/lib/api/client"
import { useSession } from "@/lib/session/session-provider"
import { findRecordSubType, localDateInUtc8 } from "../daily-records/catalog"
import { usePathname } from "../shell/shell-state"
import type { Manifest, Values, Workspace } from "./business-api"

export type BusinessLocation = Workspace & { title: string }

export interface BusinessPlan {
  id: string
  args: Values
  rowNumber?: number
  matchName?: string
  continuePrevious?: boolean
}

export interface Suggestion {
  content?: string
  plan?: BusinessPlan
  nextPlans?: BusinessPlan[]
}

export function useBusinessLocations() {
  const { state, currentTenant } = useSession()
  const path = usePathname()
  const locations: BusinessLocation[] = []
  if (state.status === "authenticated") {
    const { user, projects, tenants } = state.me
    if (user.isPlatformAdmin) locations.push({ scope: "platform", title: "平台管理" })
    for (const tenant of tenants) {
      if (tenant.kind === "staff") locations.push({ scope: "tenant", id: tenant.tenantId, title: `公司 · ${tenant.tenantName}` })
      for (const project of projects.filter((item) => item.tenantId === tenant.tenantId)) {
        locations.push({ scope: "project", id: project.projectId, title: `项目 · ${project.name}（${tenant.tenantName}）` })
      }
    }
  }
  // 对话只使用页面对应的范围，不能在项目失权时自动换到列表第一项。
  const projectId = path.match(/^\/projects\/([^/]+)/u)?.[1]
  const access = projectId ? getProjectAccessCache(projectId) : undefined
  const scopeKey = access?.status === "ready"
    ? JSON.stringify([projectId, access.data.role, access.data.permissions])
    : access?.status
  const current = locations.find((item) => {
    if (access && access.status !== "ready") return false
    if (projectId) return item.scope === "project" && item.id === projectId
    if (/^\/platform(\/|$)/u.test(path)) return item.scope === "platform"
    return item.scope === "tenant" && item.id === currentTenant?.tenantId
  })
  return { locations, current, scopeKey }
}

export async function loadManifest({ scope, id }: Workspace, signal: AbortSignal) {
  const params = new URLSearchParams(id ? { scope, id } : { scope })
  const result = await apiRequest<Manifest>(`/xiaomeng/tools?${params}`, { signal })
  if (result.ok) result.data.workspace = { scope, id }
  return result
}

export function currentRecordTab(workspace?: Workspace) {
  if (workspace?.scope !== "project") return
  const page = document.querySelector<HTMLElement>("[data-daily-project]")?.dataset
  if (!page || page.dailyProject !== workspace.id) return
  const { recordGroup: groupCode, recordSubtype: subType } = page
  if (groupCode && subType && findRecordSubType(groupCode, subType)) return { groupCode, subType }
}

// 无现场描述的填报指令可以直接打开空表。带日期、事实、查询条件的句子交给模型理解。
export function requestsRecordForm(text: string, onRecordsPage: boolean) {
  const request = text.replace(/\s/gu, "")
    .replace(/^小梦[，,]?/u, "")
    .replace(/^(?:可以|能不能|能否|请|麻烦)?(?:帮我|给我|替我|帮忙)?/u, "")
    .replace(/[。？！?!]+$/u, "").replace(/[吗吧]$/u, "")
  const match = /^(?:填报|填写|填|写|新增|添加|新建|打开)(?:一下|下|一份|一条|个)?(?:(?:今天|今日)的?)?(每日记录|监理日报|日报)$/u.exec(request)
  return match !== null && (match[1] !== "日报" || onRecordsPage)
}

export function suggestedValues(plan: NonNullable<Suggestion["plan"]>, tab?: ReturnType<typeof currentRecordTab>) {
  const values = { ...plan.args }
  if (plan.id === "records" && tab) values.groupCode ??= tab.groupCode
  if (plan.id === "record_create") {
    values.action ??= "draft"
    values.recordDate ??= localDateInUtc8()
    if (tab && (!values.groupCode || values.groupCode === tab.groupCode)) {
      values.groupCode ??= tab.groupCode
      values.subType ??= tab.subType
    }
  }
  return values
}

export function initialValues(values: Values, manifest?: Manifest) {
  if (!values.code || values.subType) return values
  const ledger = manifest?.ledgers.find((entry) => entry.code === values.code)
  if (ledger?.subTypes.length === 1) return { ...values, subType: ledger.subTypes[0]?.code }
  return values
}
