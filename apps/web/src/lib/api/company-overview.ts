import { apiRequest, type ApiResult } from "./client"

/** 与后端 `OVERVIEW_PENDING_METRIC_KEYS` 对齐的「待接入」指标键。 */
export const OVERVIEW_METRIC_KEYS = [
  "siteLocation",
  "supervisionLog",
  "safetyLog",
  "hazardousWorks",
  "eventHandling",
  "investmentProgress",
  "contractAmount",
  "constructionProgress",
  "feeProgress",
  "workerCount",
] as const

export type OverviewMetricKey = (typeof OVERVIEW_METRIC_KEYS)[number]

export const OVERVIEW_PROJECT_STATUSES = ["negotiating", "in_progress", "closing"] as const

export type OverviewProjectStatus = (typeof OVERVIEW_PROJECT_STATUSES)[number]

export const OVERVIEW_PROJECT_STATUS_LABELS: Record<OverviewProjectStatus, string> = {
  negotiating: "商议中",
  in_progress: "进行中",
  closing: "结束申请中",
}

export type OverviewPosition = {
  position: string
  displayName: string
}

export type CompanyOverviewProject = {
  id: string
  code: string
  name: string
  status: OverviewProjectStatus
  startDate: string
  endDate: string | null
  daysSinceStart: number
  memberCount: number
  chiefSupervisor: { memberId: string; displayName: string } | null
  positions: OverviewPosition[]
  partyCount: number
  pendingMetrics: OverviewMetricKey[]
} & Record<OverviewMetricKey, null>

export type CompanyOverview = {
  tenant: { id: string; name: string }
  counts: {
    negotiating: number
    inProgress: number
    closing: number
    total: number
  }
  projects: CompanyOverviewProject[]
  total: number
  page: number
  pageSize: number
}

export type CompanyOverviewQuery = {
  page: number
  pageSize: number
  q?: string
  status?: OverviewProjectStatus
}

function queryString(query: CompanyOverviewQuery): string {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(query.pageSize),
  })
  if (query.q !== undefined && query.q.trim().length > 0) {
    params.set("q", query.q.trim())
  }
  if (query.status !== undefined) {
    params.set("status", query.status)
  }
  return params.toString()
}

export function listCompanyOverview(
  query: CompanyOverviewQuery,
): Promise<ApiResult<CompanyOverview>> {
  return apiRequest<CompanyOverview>(`/company/overview?${queryString(query)}`)
}