import { apiRequest, type ApiResult } from "./client"

export const COMPANY_PROJECT_STATUSES = [
  "pending_approval",
  "negotiating",
  "in_progress",
  "closing",
  "closed",
] as const

export type CompanyProjectStatus = (typeof COMPANY_PROJECT_STATUSES)[number]

export const COMPANY_PROJECT_STATUS_LABELS: Record<CompanyProjectStatus, string> = {
  pending_approval: "待审批",
  negotiating: "商议中",
  in_progress: "进行中",
  closing: "结束申请中",
  closed: "已结束",
}

export type ChiefSupervisor = {
  memberId: string
  displayName: string
}

export type CompanyProject = {
  id: string
  code: string
  name: string
  status: CompanyProjectStatus
  startDate: string
  endDate: string | null
  memberCount: number
  workerCount: number
  chiefSupervisor: ChiefSupervisor | null
  /** 当前请求者是否可把该项目批量结束（有权限且状态为进行中）。 */
  canClose: boolean
  /** 当前请求者是否可删除该项目（有权限且状态为已结束）。 */
  canDelete: boolean
}

export type CompanyProjectSummary = Omit<
  CompanyProject,
  "memberCount" | "workerCount" | "chiefSupervisor" | "canClose" | "canDelete"
>

export type CompanyProjectList = {
  items: CompanyProject[]
  total: number
  page: number
  pageSize: number
}

export type CompanyProjectListQuery = {
  page: number
  pageSize: number
  name?: string
  status?: CompanyProjectStatus
}

export type ChiefCandidate = {
  id: string
  displayName: string
}

export type CreateCompanyProjectInput = {
  name: string
  startDate: string
  endDate?: string | null
  chiefMemberId?: string | null
}

export type UpdateCompanyProjectInput = {
  name?: string
  startDate?: string
  endDate?: string | null
  chiefMemberId?: string | null
}

export type ProjectTransitionInput = {
  to: CompanyProjectStatus
  reason?: string
}

export type BatchCloseResult = {
  id: string
  ok: boolean
  status?: CompanyProjectStatus
  code?: string
  message?: string
}

export type BatchDeleteResult = {
  id: string
  ok: boolean
  code?: string
  message?: string
}

function queryString(query: CompanyProjectListQuery): string {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(query.pageSize),
  })
  if (query.name !== undefined && query.name.trim().length > 0) {
    params.set("name", query.name.trim())
  }
  if (query.status !== undefined) {
    params.set("status", query.status)
  }
  return params.toString()
}

export function listCompanyProjects(
  query: CompanyProjectListQuery,
): Promise<ApiResult<CompanyProjectList>> {
  return apiRequest<CompanyProjectList>(`/company/projects?${queryString(query)}`)
}

export function listChiefCandidates(): Promise<ApiResult<{ members: ChiefCandidate[] }>> {
  return apiRequest<{ members: ChiefCandidate[] }>("/company/projects/chief-candidates")
}

export function createCompanyProject(
  input: CreateCompanyProjectInput,
): Promise<ApiResult<CompanyProjectSummary>> {
  return apiRequest("/company/projects", { method: "POST", body: input })
}

export function updateCompanyProject(
  projectId: string,
  input: UpdateCompanyProjectInput,
): Promise<ApiResult<CompanyProjectSummary>> {
  return apiRequest(`/company/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    body: input,
  })
}

export function transitionCompanyProject(
  projectId: string,
  input: ProjectTransitionInput,
): Promise<ApiResult<{ project: CompanyProject; event: Record<string, unknown> }>> {
  return apiRequest(`/company/projects/${encodeURIComponent(projectId)}/transitions`, {
    method: "POST",
    body: input,
  })
}

export function batchCloseCompanyProjects(
  ids: readonly string[],
): Promise<ApiResult<{ results: BatchCloseResult[] }>> {
  return apiRequest("/company/projects/batch-close", { method: "POST", body: { ids } })
}

export function batchDeleteCompanyProjects(
  ids: readonly string[],
): Promise<ApiResult<{ results: BatchDeleteResult[] }>> {
  return apiRequest("/company/projects/batch-delete", { method: "POST", body: { ids } })
}

export function deleteCompanyProject(projectId: string): Promise<ApiResult<undefined>> {
  return apiRequest(`/company/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" })
}
