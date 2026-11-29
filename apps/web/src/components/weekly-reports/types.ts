export type WeeklyReportStatus = "draft" | "submitted" | "approved" | "returned"

export interface WeeklyReportTextFields {
  progressCompleted: string | null
  progressNextWeek: string | null
  progressComparison: string | null
  constructionSafetyReview: string | null
  progressQualityControl: string | null
  safetySupervision: string | null
  issueProgress: string | null
  issueQuality: string | null
  issueSafety: string | null
  issuePayment: string | null
  issueContract: string | null
  supervisionFocus: string | null
  internalManagement: string | null
}

export interface WeeklyReportListItem {
  id: string
  periodStart: string
  periodEnd: string
  status: WeeklyReportStatus
  createdByUserId: string
  createdByDisplayName: string
  createdAt: string
  updatedAt: string
  submittedAt: string | null
  decidedAt: string | null
  returnReason: string | null
  isOwn: boolean
}

export interface WeeklyReportDetail extends WeeklyReportListItem, WeeklyReportTextFields {
  tenantId: string
  projectId: string
}

export interface WeeklyReportListParams {
  from?: string
  to?: string
  status?: WeeklyReportStatus
  page: number
  pageSize: number
  signal?: AbortSignal
}

export interface WeeklyReportList {
  items: WeeklyReportListItem[]
  total: number
  page: number
  pageSize: number
}

export type WeeklyReportWriteAction = "draft" | "submit"

export interface WeeklyReportWritePayload extends Partial<WeeklyReportTextFields> {
  periodStart: string
  periodEnd: string
  action: WeeklyReportWriteAction
}

export type WeeklyReportApiResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface WeeklyReportsApi {
  list(pid: string, params: WeeklyReportListParams): Promise<WeeklyReportApiResult<WeeklyReportList>>
  detail(pid: string, id: string): Promise<WeeklyReportApiResult<WeeklyReportDetail>>
  create(pid: string, payload: WeeklyReportWritePayload): Promise<WeeklyReportApiResult<WeeklyReportDetail>>
  update(
    pid: string,
    id: string,
    payload: WeeklyReportWritePayload,
  ): Promise<WeeklyReportApiResult<WeeklyReportDetail>>
  batchDelete(pid: string, ids: readonly string[]): Promise<WeeklyReportApiResult<undefined>>
}