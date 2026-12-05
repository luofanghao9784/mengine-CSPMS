import { apiRequest, type ApiResult } from "./client"

export type PartyType = "authority" | "owner" | "contractor"

export interface PartyListItem {
  readonly id: string
  readonly type: PartyType
  readonly name: string
  readonly creditCode: string | null
  readonly region: string | null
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
  readonly contactName?: string | null
  readonly contactPhone?: string | null
  readonly remark?: string | null
  readonly isActive?: boolean
  readonly projectIds?: readonly string[]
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

export function updateCompanyParty(
  partyId: string,
  payload: Partial<PartyWritePayload>,
): Promise<ApiResult<PartyListItem>> {
  return apiRequest<PartyListItem>(`/company/parties/${partyId}`, {
    method: "PATCH",
    body: payload,
  })
}

export function deleteCompanyParty(partyId: string): Promise<ApiResult<undefined>> {
  return apiRequest<undefined>(`/company/parties/${partyId}`, { method: "DELETE" })
}