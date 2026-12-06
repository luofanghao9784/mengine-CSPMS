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
}

/** 历史联系人文字：单位档案里的旧 contact_name / contact_phone，不是登录账号。 */
export interface PartyDetailLegacyContact {
  readonly name: string | null
  readonly phoneMasked: string | null
}

/** 已开账号：本租户未软删的外部成员；partyAccess 为 NULL 表示历史账号沿用原权限。 */
export interface PartyDetailAccount {
  readonly memberId: string
  readonly name: string
  readonly phoneMasked: string | null
  readonly isActive: boolean
  readonly partyAccess: number | null
}

export interface PartyDetailProject {
  readonly id: string
  readonly name: string
}

export interface PartyDetail {
  readonly party: PartyListItem
  readonly legacyContact: PartyDetailLegacyContact | null
  readonly accounts: readonly PartyDetailAccount[]
  readonly projects: readonly PartyDetailProject[]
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

export function createCompanyParty(payload: PartyWritePayload): Promise<ApiResult<PartyListItem>> {
  return apiRequest<PartyListItem>("/company/parties", { method: "POST", body: payload })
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