import { apiRequest, type ApiResult } from "./client"

/** 与后端 `OVERVIEW_PENDING_METRIC_KEYS` 对齐的仍待接入指标键。 */
export const OVERVIEW_METRIC_KEYS = [
  "supervisionLog",
  "safetyLog",
  "contractAmount",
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

export type OverviewProjectHazards = {
  /** 本项目危大工程条目数。 */
  total: number
  /** 进行中（立达 status=1）条目数。 */
  active: number
}

export type OverviewProjectEvents = {
  /** 已处理（status IN (1,2)）。 */
  handled: number
  /** 待办（status=0）。 */
  pending: number
}

export type OverviewProjectWorkers = {
  /** 今天在场人数。 */
  count: number
  /** 近 12 周在场人数，最后一点为今天。 */
  trend: number[]
}

export type OverviewCounts = {
  negotiating: number
  inProgress: number
  closing: number
  total: number
}

export type CompanyOverviewTrendPoint = OverviewCounts & { date: string }

export type CompanyOverviewTrend = {
  points: CompanyOverviewTrendPoint[]
  delta: OverviewCounts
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
  /** 工程概况「建设地点」，空串按 null。 */
  siteLocation: string | null
  /** 建设进度比例，与项目首页同口径。 */
  constructionProgress: string | null
  /** 投资完成比例，与项目首页同口径。 */
  investmentProgress: string | null
  /** 监理费进度款（元，两位小数文本；未填为 null）。所有可见账号只读，仅管理员可改。 */
  supervisionFeeProgress: string | null
  /** 危大工程条目数与在施数（真实数据）。 */
  hazards: OverviewProjectHazards
  /** 事件已处理 / 待办数（真实数据）。 */
  events: OverviewProjectEvents
  /** 施工人数与近 12 周趋势（真实数据）。 */
  workers: OverviewProjectWorkers
  /** 前端按具体字段渲染尚未接入的指标，不再显示「N 项指标」占位。 */
  pendingMetrics: OverviewMetricKey[]
} & Record<OverviewMetricKey, null>

export type CompanyOverview = {
  tenant: { id: string; name: string }
  counts: OverviewCounts
  /** 近 3 个月 12 个月度点（最后一点为今天）；接口失败/旧数据时可能没有。 */
  trend?: CompanyOverviewTrend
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