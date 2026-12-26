import { apiRequest, type ApiResult } from "./client"

export type PartyType = "authority" | "owner" | "contractor"

/** F-97-10 地区路径片段：代码与目录名称。 */
export interface PartyRegionEntry {
  readonly code: string
  readonly name: string
}

/** 地区选项：省级不带 parent，市级/区级逐级加载。 */
export interface PartyRegionOption {
  readonly code: string
  readonly name: string
  readonly hasChildren: boolean
}

export interface PartyRegionDirectoryMeta {
  readonly version: string
  readonly source: string
}

export interface PartyRegionChildrenResponse {
  readonly meta: PartyRegionDirectoryMeta
  readonly items: readonly PartyRegionOption[]
}

export interface PartyListItem {
  readonly id: string
  readonly type: PartyType
  /** 平台跨租户名册/详情返回所属公司；公司侧接口不返回。 */
  readonly tenantId?: string
  readonly tenantName?: string
  readonly name: string
  readonly creditCode: string | null
  readonly region: string | null
  /** F-97-10：主管部门结构化地区路径（1–3 段代码）；旧 region 文本继续回读。 */
  readonly regionCodes: readonly string[] | null
  /** 名称由后端区划目录推导；无结构化路径时为 null。 */
  readonly regionPath: readonly PartyRegionEntry[] | null
  readonly level: 1 | 2 | 3 | null
  readonly contactName: string | null
  readonly contactPhone: string | null
  readonly remark: string | null
  readonly isActive: boolean
  readonly projectIds: readonly string[]
  readonly projectCount: number
  /** 施工人数（F-97-3）：后端按本租户花名册行数返回，零人为 0。 */
  readonly workerCount: number
  readonly onSiteCount?: number
}

export interface PartyListResponse {
  readonly items: PartyListItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface PartyListParams {
  readonly type: PartyType
  readonly search: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export interface PartyWritePayload {
  readonly type: PartyType
  readonly name: string
  readonly creditCode?: string | null
  readonly region?: string | null
  /** PATCH 缺省=不变，null=清空结构化路径；创建/编辑仅在用户动过地区选择时携带。 */
  readonly regionCodes?: readonly string[] | null
  readonly contactName?: string | null
  readonly contactPhone?: string | null
  readonly remark?: string | null
  readonly isActive?: boolean
  readonly projectIds?: readonly string[]
  /** F-97-11：新建单位时可选首联系人，与单位同一事务原子开户。 */
  readonly firstContact?: PartyFirstContactPayload
}

/** 首联系人开户输入：联系电话必填；施工不提交访问位。 */
export interface PartyFirstContactPayload {
  readonly initialPassword?: string
  readonly name: string
  readonly phone: string
  readonly projectIds?: readonly string[]
  readonly partyAccess?: number
}

/** 联系人开户/编辑输入；编辑时缺省字段保持不变。 */
export interface PartyContactPayload {
  readonly name?: string
  readonly phone?: string
  readonly projectIds?: readonly string[]
  readonly partyAccess?: number
}

/** 历史联系人文字：单位档案里的旧 contact_name / contact_phone，不是登录账号。 */
export interface PartyDetailLegacyContact {
  readonly name: string | null
  readonly phoneMasked: string | null
}

/** 已开账号：本租户未软删的外部成员；partyAccess 为 NULL 表示历史账号沿用原权限。 */
export interface PartyAccount {
  readonly memberId: string
  readonly name: string
  readonly phoneMasked: string | null
  readonly isActive: boolean
  readonly partyAccess: number | null
  readonly projectIds: readonly string[]
  readonly accountStatus: "opened"
}

/** 兼容旧命名：详情账号项与开户响应使用同一白名单结构。 */
export type PartyDetailAccount = PartyAccount

export interface PartyDetailProject {
  readonly id: string
  readonly name: string
}

export interface PartyDetail {
  readonly party: PartyListItem
  readonly legacyContact: PartyDetailLegacyContact | null
  readonly accounts: readonly PartyAccount[]
  readonly projects: readonly PartyDetailProject[]
}

/** 新建单位响应：带首联系人时额外返回一次性口令与账号摘要。 */
export type PartyCreateResult = PartyListItem & {
  readonly account?: PartyAccount
  readonly temporaryPassword?: string
}

export interface OpenPartyContactResult {
  readonly account: PartyAccount
  readonly temporaryPassword: string
}

export interface ResetPartyContactPasswordResult {
  readonly temporaryPassword: string
}

/** 逐级加载地区选项：不传 parent 取省级，传省级/市级代码取直接下级。 */
export function listCompanyPartyRegions(
  parent?: string,
  signal?: AbortSignal,
): Promise<ApiResult<PartyRegionChildrenResponse>> {
  const query = parent === undefined ? "" : `?parent=${encodeURIComponent(parent)}`
  return apiRequest<PartyRegionChildrenResponse>(`/company/party-regions${query}`, { signal })
}

export function listCompanyParties(params: PartyListParams): Promise<ApiResult<PartyListResponse>> {
  const query = new URLSearchParams({
    type: params.type,
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.search.length > 0) {
    query.set("search", params.search)
  }
  return apiRequest<PartyListResponse>(`/company/parties?${query.toString()}`, {
    signal: params.signal,
  })
}

export function createCompanyParty(payload: PartyWritePayload): Promise<ApiResult<PartyCreateResult>> {
  return apiRequest<PartyCreateResult>("/company/parties", { method: "POST", body: payload })
}

/** 单资源详情必须显式带类型；后端类型不符或跨公司统一 404。 */
export function getCompanyPartyDetail(
  partyId: string,
  type: PartyType,
): Promise<ApiResult<PartyDetail>> {
  return apiRequest<PartyDetail>(`/company/parties/${partyId}?type=${type}`)
}

export function updateCompanyParty(
  partyId: string,
  type: PartyType,
  payload: Partial<PartyWritePayload>,
): Promise<ApiResult<PartyListItem>> {
  return apiRequest<PartyListItem>(`/company/parties/${partyId}?type=${type}`, {
    method: "PATCH",
    body: payload,
  })
}

export function deleteCompanyParty(
  partyId: string,
  type: PartyType,
): Promise<ApiResult<undefined>> {
  return apiRequest<undefined>(`/company/parties/${partyId}?type=${type}`, { method: "DELETE" })
}

/** 给已有单位新增联系人（含旧文字联系人补录开户）；响应带一次性口令。 */
export function openPartyContact(
  partyId: string,
  type: PartyType,
  body: PartyContactPayload & { readonly name: string; readonly phone: string },
): Promise<ApiResult<OpenPartyContactResult>> {
  return apiRequest<OpenPartyContactResult>(`/company/parties/${partyId}/contacts?type=${type}`, {
    method: "POST",
    body,
  })
}

/** 编辑联系人白名单资料；电话留空表示不修改。 */
export function updatePartyContact(
  partyId: string,
  type: PartyType,
  memberId: string,
  body: PartyContactPayload,
): Promise<ApiResult<{ readonly account: PartyAccount }>> {
  return apiRequest<{ readonly account: PartyAccount }>(
    `/company/parties/${partyId}/contacts/${memberId}?type=${type}`,
    { method: "PATCH", body },
  )
}

/** 联系人启用/停用；真实状态转换会使目标账号旧会话立即 401。 */
export function setPartyContactActive(
  partyId: string,
  type: PartyType,
  memberId: string,
  isActive: boolean,
): Promise<ApiResult<{ readonly account: PartyAccount }>> {
  return apiRequest<{ readonly account: PartyAccount }>(
    `/company/parties/${partyId}/contacts/${memberId}/status?type=${type}`,
    { method: "PATCH", body: { isActive } },
  )
}

/** 软删联系人；成功后 204。批量删除由页面逐行顺序调用。 */
export function deletePartyContact(
  partyId: string,
  type: PartyType,
  memberId: string,
): Promise<ApiResult<undefined>> {
  return apiRequest<undefined>(`/company/parties/${partyId}/contacts/${memberId}?type=${type}`, {
    method: "DELETE",
  })
}

/** 重置联系人口令；响应仅当次返回一次性口令。 */
export function resetPartyContactPassword(
  partyId: string,
  type: PartyType,
  memberId: string,
): Promise<ApiResult<ResetPartyContactPasswordResult>> {
  return apiRequest<ResetPartyContactPasswordResult>(
    `/company/parties/${partyId}/contacts/${memberId}/reset-password?type=${type}`,
    { method: "POST" },
  )
}