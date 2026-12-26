import { type Formatting } from "@/components/daily-records/rich-field"
import type { NoticeContactFormImage } from "@/components/daily-records/types"

export type MonthlyReportStatus = "draft" | "submitted" | "approved" | "returned"

export interface PeriodicFields {
  periodProgress: string | null
  periodQuality: string | null
  completedPayment: string | null
  paymentControl: string | null
  workStatistics: string | null
}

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
  periodic?: boolean
  files?: readonly NoticeContactFormImage[]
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
  fileSections?: Record<string, readonly string[]>
  periodicFields?: PeriodicFields
  formatting?: Formatting
  tenantId: string
  projectId: string
}

export interface MonthlyReportListParams {
  periodic?: boolean | "all"
  from?: string
  to?: string
  status?: MonthlyReportStatus
  view?: "reported" | "mineReturned"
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
  fileSections?: Record<string, readonly string[]>
  periodicFields?: PeriodicFields
  formatting?: Formatting
  periodStart: string
  periodEnd: string
  fileIds?: readonly string[]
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