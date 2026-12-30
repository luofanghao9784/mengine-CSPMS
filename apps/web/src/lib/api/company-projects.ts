import {
  API_BASE_URL,
  apiRequest,
  captureTokenGeneration,
  notifyUnauthorizedForRequest,
  type ApiResult,
} from "./client"
import { getApiActiveTenantId } from "./session-tenant"
import { getToken } from "./token-store"

export const COMPANY_PROJECT_STATUSES = [
  "in_progress",
  "closing",
  "closed",
] as const

export type CompanyProjectStatus = (typeof COMPANY_PROJECT_STATUSES)[number]

export const COMPANY_PROJECT_STATUS_LABELS: Record<CompanyProjectStatus, string> = {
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
  onSiteCount?: number
  workerCount: number
  chiefSupervisor: ChiefSupervisor | null
  /** F-96e：是否已有电子章；后端只返回布尔，不含存储键、大小、类型。 */
  hasSeal: boolean
  /** 当前请求者是否可把该项目批量结束（有权限且状态为进行中）。 */
  canClose: boolean
  /** 仅有删除权限的主管理员可删除已结束且没有平台收费登记的项目。 */
  canDelete: boolean
  deleteBlockedReason?: string
}

export type CompanyProjectSummary = Omit<
  CompanyProject,
  "memberCount" | "workerCount" | "chiefSupervisor" | "hasSeal" | "canClose" | "canDelete" | "deleteBlockedReason"
>

/** 项目详情：`cost`（整数分）仅对持有 `company.project.manage` 的账号返回。 */
export type CompanyProjectDetail = CompanyProject & {
  cost?: number | null
}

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

/** 普通人员岗位：与后端 `PROJECT_STAFF_POSITIONS` 一致，总监与外部单位不在本列表。 */
export const PROJECT_STAFF_POSITIONS = [
  "prof_supervisor",
  "safety_supervisor",
  "inspector",
] as const

export type ProjectStaffPosition = (typeof PROJECT_STAFF_POSITIONS)[number]

export const PROJECT_STAFF_POSITION_LABELS: Record<ProjectStaffPosition, string> = {
  prof_supervisor: "专业监理工程师",
  safety_supervisor: "安全监理工程师",
  inspector: "监理员",
}

export type ProjectStaffMember = {
  teamImpact?: { lead: number; assist: number }
  id: string
  tenantMemberId: string
  name: string
  position: ProjectStaffPosition
  createdAt: string
}

export type AddProjectStaffInput = {
  tenantMemberId: string
  position: ProjectStaffPosition
}

export type UpdateProjectStaffPositionInput = {
  destinationProjectId?: string
  position: ProjectStaffPosition
}

export type CreateCompanyProjectInput = {
  name: string
  startDate: string
  endDate?: string | null
  chiefMemberId?: string | null
  staff?: AddProjectStaffInput[]
  /** 使用费用（整数分）；不填时省略或传 null。 */
  cost?: number | null
}

export type UpdateCompanyProjectInput = {
  name?: string
  startDate?: string
  endDate?: string | null
  chiefMemberId?: string | null
  /** 省略表示不改；null 表示清空使用费用。 */
  cost?: number | null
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

/** 项目详情：编辑弹窗回显使用费用（仅管理权限账号会拿到 `cost`）。 */
export function getCompanyProject(
  projectId: string,
): Promise<ApiResult<CompanyProjectDetail>> {
  return apiRequest<CompanyProjectDetail>(
    `/company/projects/${encodeURIComponent(projectId)}`,
  )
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

/** 监理费进度款：入参为十进制字符串（空值按 0 处理，可传 "0.00"）。 */
export type UpdateSupervisionFeeProgressInput = {
  supervisionFeeProgress: string
}

export type SupervisionFeeProgressResult = {
  supervisionFeeProgress: string | null
}

export type UpdateSupervisionFeeProgress = (
  projectId: string,
  input: UpdateSupervisionFeeProgressInput,
) => Promise<ApiResult<SupervisionFeeProgressResult>>

export function updateContractAmount(projectId: string, contractAmount: string | null) {
  return apiRequest<{ contractAmount: string | null }>(
    `/company/projects/${encodeURIComponent(projectId)}/contract-amount`,
    { method: "PATCH", body: { contractAmount } },
  )
}

export function updateSupervisionFeeProgress(
  projectId: string,
  input: UpdateSupervisionFeeProgressInput,
): Promise<ApiResult<SupervisionFeeProgressResult>> {
  return apiRequest<SupervisionFeeProgressResult>(
    `/company/projects/${encodeURIComponent(projectId)}/supervision-fee-progress`,
    { method: "PATCH", body: input },
  )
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

/** F-96e：上传/删除电子章后只返回是否已有电子章，不回传存储键或文件内容。 */
export type CompanyProjectSealState = {
  id: string
  hasSeal: boolean
}

/** F-96e：电子章预览通过带鉴权的 fetch 取 blob，令牌不放进 URL。 */
export type CompanyProjectSealBlob = {
  blob: Blob
}

type SealFetchResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { message: string } }

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

function projectSealPath(projectId: string): string {
  return `/company/projects/${encodeURIComponent(projectId)}/seal`
}

function buildApiUrl(path: string): string {
  return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
}

/** 直连 fetch 时沿用 API 客户端的鉴权与公司上下文头，令牌不放进 URL。 */
function sealAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token !== null) headers.Authorization = `Bearer ${token}`
  const tenantId = getApiActiveTenantId()
  if (tenantId !== null) headers["X-Tenant-Id"] = tenantId
  return headers
}

async function sealErrorMessage(response: Response): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (typeof payload === "object" && payload !== null && "message" in payload) {
      const message = (payload as { message?: unknown }).message
      if (typeof message === "string" && message.length > 0) return message
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return response.statusText.length > 0 ? response.statusText : "请求失败"
}

function fetchProjectSealBlob(
  fetchImpl: FetchFn,
  projectId: string,
): Promise<SealFetchResult<CompanyProjectSealBlob>> {
  return (async () => {
    if (getToken() === null) return { ok: false, error: { message: "未登录" } }
    const tokenGenerationAtRequest = captureTokenGeneration()
    const response = await fetchImpl(buildApiUrl(projectSealPath(projectId)), {
      method: "GET",
      headers: sealAuthHeaders(),
    })
    if (!response.ok) {
      if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
      return { ok: false, error: { message: await sealErrorMessage(response) } }
    }
    return { ok: true, data: { blob: await response.blob() } }
  })()
}

function uploadProjectSeal(
  fetchImpl: FetchFn,
  projectId: string,
  file: File,
): Promise<SealFetchResult<CompanyProjectSealState>> {
  return (async () => {
    if (getToken() === null) return { ok: false, error: { message: "未登录" } }
    const tokenGenerationAtRequest = captureTokenGeneration()
    const body = new FormData()
    body.append("file", file)
    const response = await fetchImpl(buildApiUrl(projectSealPath(projectId)), {
      method: "PUT",
      headers: sealAuthHeaders(),
      body,
    })
    if (!response.ok) {
      if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
      return { ok: false, error: { message: await sealErrorMessage(response) } }
    }
    return { ok: true, data: (await response.json()) as CompanyProjectSealState }
  })()
}

/** F-96e：上传电子章；不设 accept、不做类型/大小校验，只由后端基础设施兜底。 */
export function uploadCompanyProjectSeal(
  projectId: string,
  file: File,
  fetchImpl: FetchFn = (input, init) => globalThis.fetch(input, init),
): Promise<SealFetchResult<CompanyProjectSealState>> {
  return uploadProjectSeal(fetchImpl, projectId, file)
}

/** F-96e：清空电子章；幂等，没有电子章时也返回 hasSeal=false。 */
export function removeCompanyProjectSeal(
  projectId: string,
): Promise<ApiResult<CompanyProjectSealState>> {
  return apiRequest<CompanyProjectSealState>(projectSealPath(projectId), { method: "DELETE" })
}

/** F-96e：用带权限接口取电子章 blob 供编辑弹窗回显/预览。 */
export function getCompanyProjectSeal(
  projectId: string,
  fetchImpl: FetchFn = (input, init) => globalThis.fetch(input, init),
): Promise<SealFetchResult<CompanyProjectSealBlob>> {
  return fetchProjectSealBlob(fetchImpl, projectId)
}

export function listProjectStaff(
  projectId: string,
): Promise<ApiResult<{ staff: ProjectStaffMember[] }>> {
  return apiRequest(`/company/projects/${encodeURIComponent(projectId)}/staff`)
}

export function addProjectStaffMember(
  projectId: string,
  input: AddProjectStaffInput,
): Promise<ApiResult<ProjectStaffMember>> {
  return apiRequest(`/company/projects/${encodeURIComponent(projectId)}/staff`, {
    method: "POST",
    body: input,
  })
}

export function updateProjectStaffPosition(
  projectId: string,
  projectMemberId: string,
  input: UpdateProjectStaffPositionInput,
): Promise<ApiResult<ProjectStaffMember>> {
  return apiRequest(
    `/company/projects/${encodeURIComponent(projectId)}/staff/${encodeURIComponent(projectMemberId)}`,
    { method: "PATCH", body: input },
  )
}

export function removeProjectStaffMember(
  projectId: string,
  projectMemberId: string,
): Promise<ApiResult<undefined>> {
  return apiRequest(
    `/company/projects/${encodeURIComponent(projectId)}/staff/${encodeURIComponent(projectMemberId)}`,
    { method: "DELETE" },
  )
}
