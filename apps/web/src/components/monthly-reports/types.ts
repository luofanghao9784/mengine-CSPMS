export type MonthlyReportStatus = "draft" | "submitted" | "approved" | "returned"

export interface MonthlyReportTextFields {
  finishedProgress: string | null
  nextMonthPlanProgress: string | null
  progressComparison: string | null
  safetyManagementReview: string | null
  progressControlWork: string | null
  qualityControlWork: string | null
  safetySupervisionWork: string | null
  progressControlProblem: string | null
  qualityControlProblem: string | null
  safetyManagementProblem: string | null
  measurementPaymentProblem: string | null
  contractManagementProblem: string | null
  supervisionEmphasis: string | null
  internalManagementEmphasis: string | null
}

export interface MonthlyReportListItem {
  id: string
  periodStart: string
  periodEnd: string
  status: MonthlyReportStatus
  createdByUserId: string
  createdByDisplayName: string
  createdAt: string
  updatedAt: string
  submittedAt: string | null
  decidedAt: string | null
  returnReason: string | null
  isOwn: boolean
}

export interface MonthlyReportDetail extends MonthlyReportListItem, MonthlyReportTextFields {
  tenantId: string
  projectId: string
}

export interface MonthlyReportListParams {
  from?: string
  to?: string
  status?: MonthlyReportStatus
  page: number
  pageSize: number
  signal?: AbortSignal
}

export interface MonthlyReportList {
  items: MonthlyReportListItem[]
  total: number
  page: number
  pageSize: number
}

export type MonthlyReportWriteAction = "draft" | "submit"

export interface MonthlyReportWritePayload extends Partial<MonthlyReportTextFields> {
  periodStart: string
  periodEnd: string
  action: MonthlyReportWriteAction
}

export type MonthlyReportApiResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface MonthlyReportsApi {
  list(pid: string, params: MonthlyReportListParams): Promise<MonthlyReportApiResult<MonthlyReportList>>
  detail(pid: string, id: string): Promise<MonthlyReportApiResult<MonthlyReportDetail>>
  create(pid: string, payload: MonthlyReportWritePayload): Promise<MonthlyReportApiResult<MonthlyReportDetail>>
  update(
    pid: string,
    id: string,
    payload: MonthlyReportWritePayload,
  ): Promise<MonthlyReportApiResult<MonthlyReportDetail>>
  batchDelete(pid: string, ids: readonly string[]): Promise<MonthlyReportApiResult<undefined>>
}