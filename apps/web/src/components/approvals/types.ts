import type { MonthlyReportTextFields } from "@/components/monthly-reports/types"
import type { WeeklyReportTextFields } from "@/components/weekly-reports/types"

export type ApprovalTargetType = "daily_record" | "weekly_report" | "monthly_report"

export type ApprovalDecision = "approved" | "returned"

export interface PendingApprovalBase {
  readonly id: string
  readonly typeLabel: string
  readonly summary: string
  readonly createdByUserId: string
  readonly createdByName: string
  readonly submittedAt: string | null
}

export interface PendingDailyApproval extends PendingApprovalBase {
  readonly targetType: "daily_record"
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
  readonly content: Readonly<Record<string, unknown>>
}

export interface PendingWeeklyApproval extends PendingApprovalBase {
  readonly targetType: "weekly_report"
  readonly periodStart: string
  readonly periodEnd: string
  readonly weeklyReport: WeeklyReportTextFields
}

export interface PendingMonthlyApproval extends PendingApprovalBase {
  readonly targetType: "monthly_report"
  readonly periodStart: string
  readonly periodEnd: string
  readonly monthlyReport: MonthlyReportTextFields
}

export type PendingApprovalItem =
  | PendingDailyApproval
  | PendingWeeklyApproval
  | PendingMonthlyApproval

export interface PendingApprovalList {
  readonly items: PendingApprovalItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface ApprovalLogItem {
  readonly id: string
  readonly targetType: ApprovalTargetType
  readonly typeLabel: string
  readonly targetSummary: string | null
  readonly targetDeleted: boolean
  readonly decision: ApprovalDecision
  readonly reason: string | null
  readonly decidedByUserId: string
  readonly decidedByName: string
  readonly decidedAt: string
  readonly batchId: string | null
}

export interface ApprovalLogList {
  readonly items: ApprovalLogItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface PendingApprovalParams {
  readonly targetType: ApprovalTargetType
  readonly groupCode?: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export interface ApprovePayload {
  readonly targetType: ApprovalTargetType
  readonly ids: readonly string[]
  readonly expectedStatus: "submitted"
}

export interface ReturnPayload {
  readonly targetType: ApprovalTargetType
  readonly id: string
  readonly reason: string
  readonly expectedStatus: "submitted"
}

export interface ApproveResult {
  readonly approvedCount: number
  readonly batchId: string
}

export type ApprovalsResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface ApprovalsApi {
  listPending(projectId: string, params: PendingApprovalParams): Promise<ApprovalsResult<PendingApprovalList>>
  approve(projectId: string, payload: ApprovePayload): Promise<ApprovalsResult<ApproveResult>>
  returnPending(
    projectId: string,
    payload: ReturnPayload,
  ): Promise<ApprovalsResult<{ readonly id: string; readonly reason: string }>>
  listLogs(
    projectId: string,
    params: { readonly page: number; readonly pageSize: number; readonly signal?: AbortSignal },
  ): Promise<ApprovalsResult<ApprovalLogList>>
}