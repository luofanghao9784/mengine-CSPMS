import { type Formatting } from "@/components/daily-records/rich-field"
import type { MonthlyReportTextFields, PeriodicFields } from "@/components/monthly-reports/types"
import type { WeeklyReportTextFields } from "@/components/weekly-reports/types"

export type ApprovalTargetType =
  | "daily_record"
  | "weekly_report"
  | "monthly_report"
  | "notice_contact_form"

export type ApprovalDecision = "approved" | "returned" | "rejected"

export interface ApprovalFile {
  readonly fieldCode?: string
  readonly id: string
  readonly fileName: string
}

export interface PendingApprovalBase {
  formatting?: Formatting
  readonly attachments?: readonly ApprovalFile[]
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
  readonly fileSections?: Record<string, readonly string[]>
  readonly monthlyReport: MonthlyReportTextFields & Partial<PeriodicFields>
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

export interface NoticeSnapshot {
  formatting?: Formatting
  readonly id: string
  readonly targetType: "notice_contact_form"
  readonly typeLabel: string
  readonly fields: readonly (readonly [string, string])[]
  readonly attachments?: never
}

export interface ApprovalLogItem {
  readonly id: string
  readonly targetType: ApprovalTargetType
  readonly typeLabel: string
  readonly targetSummary: string | null
  readonly targetDeleted: boolean
  readonly hasSummarySnapshot?: boolean
  readonly snapshot?: PendingApprovalItem | NoticeSnapshot | null
  readonly documents?: readonly ApprovalFile[]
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
  readonly periodic?: boolean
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

export type ReturnPayload = {
  readonly targetType: ApprovalTargetType
  readonly reason: string
  readonly expectedStatus: "submitted"
} & ({ readonly id: string } | { readonly ids: readonly string[] })

export type ReturnResult =
  | { readonly id: string; readonly reason: string }
  | { readonly returnedCount: number; readonly decision: "returned"; readonly reason: string }

export interface ApproveResult {
  readonly archiveCount?: number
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
  ): Promise<ApprovalsResult<ReturnResult>>
  listLogs(
    projectId: string,
    params: { readonly eventId?: string; readonly page: number; readonly pageSize: number; readonly signal?: AbortSignal },
  ): Promise<ApprovalsResult<ApprovalLogList>>
}

/** F-59 通知单-即时审批：一次显示一条待审批单据。 */
export type InstantApprovalKind = "notice" | "contact_form"

export type InstantApprovalDecision = "approved" | "rejected"

export interface InstantApprovalItem {
  formatting?: Formatting
  readonly id: string
  readonly createdByName?: string | null
  readonly kind: InstantApprovalKind
  readonly projectName: string
  readonly reason: string | null
  readonly recipient: string | null
  readonly content: string | null
  readonly createdAt: string
}

export interface InstantApprovalList {
  readonly items: InstantApprovalItem[]
  readonly total: number
}

export interface InstantApprovalsApi {
  listInstant(
    projectId: string,
    params?: { readonly signal?: AbortSignal },
  ): Promise<ApprovalsResult<InstantApprovalList>>
  decideInstant(
    projectId: string,
    id: string,
    decision: InstantApprovalDecision,
  ): Promise<ApprovalsResult<{ readonly id: string; readonly decision: InstantApprovalDecision; readonly eventId: string | null }>>
}
