import { apiRequest, type ApiResult } from "./client"

/** 与后端 `getPlatformUserStats` 响应一致。 */
export type PlatformAccountCounts = {
  total: number
  supervisionCompany: number
  ownerUnit: number
  contractorUnit: number
  authorityUnit: number
}

export type PlatformTenantUserCount = {
  tenantId: string
  name: string
  userCount: number
  activeUserCount: number
}

export type PlatformUserStats = {
  accountCounts: PlatformAccountCounts
  usage: {
    totalUserCount: number
    activeUserCount: number
    byTenant: PlatformTenantUserCount[]
  }
  customerTop: PlatformTenantUserCount[]
}

export type PlatformPriceProject = {
  id: string
  code: string
  name: string
  startDate: string
  endDate: string | null
  memberCount: number
  /** 收费（元/日）：仓库暂无对应字段，后端返回 null，前端显示「待核」。 */
  feePerDay: null
  /** 单项目总计收费：仓库暂无对应字段，后端返回 null，前端显示「待核」。 */
  totalFee: null
}

export type PlatformPriceStats = {
  summary: {
    totalProjectCount: number
    totalUserCount: number
    /** 项目价目合计：规格口径不全，待核。 */
    totalCost: null
    /** 总计收费：规格口径不全，待核。 */
    totalAllCost: null
  }
  items: PlatformPriceProject[]
  total: number
  page: number
  pageSize: number
}

export function getPlatformUserStats(): Promise<ApiResult<PlatformUserStats>> {
  return apiRequest<PlatformUserStats>("/platform/home/user-stats")
}

export function getPlatformPriceStats(query: {
  page: number
  pageSize: number
}): Promise<ApiResult<PlatformPriceStats>> {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(query.pageSize),
  })
  return apiRequest<PlatformPriceStats>(`/platform/home/price-stats?${params.toString()}`)
}