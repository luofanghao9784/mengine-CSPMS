import type { Formatting } from './formatting.ts';
/**
 * F-39 总监审批仓储。
 *
 * 所有导出函数第二个参数均为 `ProjectScope`，SQL 同时带 `tenant_id` 与 `project_id`
 * 条件，跨项目、跨公司数据一律查不到；审批状态变更与写日志在同一事务内完成。
 */

import { randomUUID } from 'node:crypto';

import { DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR } from '../env.ts';
import { archiveApprovedDocuments } from './approval-documents.ts';

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import {
  dailyRecordGroupLabel,
  dailyRecordSubTypeLabel,
} from './daily-records-catalog.ts';
import type { NoticeSnapshot } from './notice-documents.ts';
import type { MonthlyReportTextFields, PeriodicFields } from './monthly-reports.ts';
import { insertRecordReminderEvents } from './reminder-events.ts';
import type { ProjectStatus } from './types.ts';
import type { WeeklyReportTextFields } from './weekly-reports.ts';

export type ApprovalTargetType =
  | 'daily_record'
  | 'weekly_report'
  | 'monthly_report'
  | 'notice_contact_form';

/** 即时审批的「不通过」用 rejected：不要求原因、不带批次（F-59）。 */
export type ApprovalDecision = 'approved' | 'returned' | 'rejected';

export const APPROVAL_EXPECTED_STATUS = 'submitted' as const;

export const APPROVAL_ERROR_CODES = {
  projectNotFound: 'APPROVAL_PROJECT_NOT_FOUND',
  projectNotWritable: 'APPROVAL_PROJECT_NOT_WRITABLE',
  targetNotFound: 'APPROVAL_TARGET_NOT_FOUND',
  stateConflict: 'APPROVAL_STATE_CONFLICT',
  invalidReason: 'APPROVAL_INVALID_REASON',
} as const;

export type ApprovalErrorCode =
  (typeof APPROVAL_ERROR_CODES)[keyof typeof APPROVAL_ERROR_CODES];

export class ApprovalError extends Error {
  readonly code: ApprovalErrorCode;

  constructor(code: ApprovalErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApprovalError';
    this.code = code;
  }
}

const WRITABLE_PROJECT_STATUSES: ReadonlySet<ProjectStatus> = new Set([
  'in_progress',
  'closing',
]);

/** 每日记录类型中文名，形如「施工情况 / 工程施工进展情况」；未知代码回退到「每日记录」。 */
export function dailyRecordTypeLabel(groupCode: string, subType: string): string {
  const group = dailyRecordGroupLabel(groupCode);
  const sub = dailyRecordSubTypeLabel(groupCode, subType);
  if (group === undefined || sub === undefined) {
    return '每日记录';
  }
  return `${group} / ${sub}`;
}

export function approvalTargetTypeLabel(targetType: ApprovalTargetType): string {
  if (targetType === 'weekly_report') return '监理周报';
  if (targetType === 'monthly_report') return '监理月报';
  if (targetType === 'notice_contact_form') return '通知单/联系单';
  return '每日记录';
}

interface ApprovalAttachment {
  readonly fieldCode?: string;
  readonly id: string;
  readonly fileName: string;
}

export interface PendingApprovalDailyItem {
  readonly formatting?: Formatting;
  readonly attachments: readonly ApprovalAttachment[];
  readonly id: string;
  readonly targetType: 'daily_record';
  readonly typeLabel: string;
  readonly groupCode: string;
  readonly subType: string;
  readonly recordDate: string;
  readonly summary: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly submittedAt: Date | null;
}

export interface PendingApprovalWeeklyItem {
  readonly formatting?: Formatting;
  readonly attachments: readonly ApprovalAttachment[];
  readonly id: string;
  readonly targetType: 'weekly_report';
  readonly typeLabel: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly summary: string;
  readonly weeklyReport: WeeklyReportTextFields;
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly submittedAt: Date | null;
}

export interface PendingApprovalMonthlyItem {
  readonly fileSections?: Record<string, readonly string[]>;
  readonly formatting?: Formatting;
  readonly attachments: readonly ApprovalAttachment[];
  readonly id: string;
  readonly targetType: 'monthly_report';
  readonly typeLabel: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly summary: string;
  readonly monthlyReport: MonthlyReportTextFields;
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly submittedAt: Date | null;
}

export type PendingApprovalItem =
  | PendingApprovalDailyItem
  | PendingApprovalWeeklyItem
  | PendingApprovalMonthlyItem;

export interface ListPendingApprovalsInput {
  readonly targetIds?: readonly string[];
  readonly targetType: ApprovalTargetType;
  readonly groupCode?: string;
  readonly periodic?: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListPendingApprovalsResult {
  readonly items: readonly PendingApprovalItem[];
  readonly total: number;
}

interface DailyPendingRow {
  readonly formatting?: Formatting;
  attachments: ApprovalAttachment[];
  id: string;
  group_code: string;
  sub_type: string;
  record_date: string;
  content: unknown;
  summary: string;
  created_by_user_id: string;
  created_by_name: string;
  submitted_at: Date | null;
}

interface WeeklyPendingRow {
  readonly formatting?: Formatting;
  attachments: ApprovalAttachment[];
  id: string;
  period_start: string;
  period_end: string;
  progress_completed: string | null;
  progress_next_week: string | null;
  progress_comparison: string | null;
  construction_safety_review: string | null;
  progress_quality_control: string | null;
  safety_supervision: string | null;
  issue_progress: string | null;
  issue_quality: string | null;
  issue_safety: string | null;
  issue_payment: string | null;
  issue_contract: string | null;
  supervision_focus: string | null;
  internal_management: string | null;
  created_by_user_id: string;
  created_by_name: string;
  submitted_at: Date | null;
}

interface MonthlyPendingRow {
  file_sections: Record<string, readonly string[]>;
  periodic_fields: PeriodicFields | null;
  readonly formatting?: Formatting;
  attachments: ApprovalAttachment[];
  id: string;
  period_start: string;
  period_end: string;
  finished_progress: string | null;
  next_month_plan_progress: string | null;
  progress_comparison: string | null;
  safety_management_review: string | null;
  progress_control_work: string | null;
  quality_control_work: string | null;
  safety_supervision_work: string | null;
  progress_control_problem: string | null;
  quality_control_problem: string | null;
  safety_management_problem: string | null;
  measurement_payment_problem: string | null;
  contract_management_problem: string | null;
  supervision_emphasis: string | null;
  internal_management_emphasis: string | null;
  created_by_user_id: string;
  created_by_name: string;
  submitted_at: Date | null;
}

function contentObject(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function weeklyTextFields(row: WeeklyPendingRow): WeeklyReportTextFields {
  return {
    progressCompleted: row.progress_completed,
    progressNextWeek: row.progress_next_week,
    progressComparison: row.progress_comparison,
    constructionSafetyReview: row.construction_safety_review,
    progressQualityControl: row.progress_quality_control,
    safetySupervision: row.safety_supervision,
    issueProgress: row.issue_progress,
    issueQuality: row.issue_quality,
    issueSafety: row.issue_safety,
    issuePayment: row.issue_payment,
    issueContract: row.issue_contract,
    supervisionFocus: row.supervision_focus,
    internalManagement: row.internal_management,
  };
}

function monthlyTextFields(row: MonthlyPendingRow): MonthlyReportTextFields & Partial<PeriodicFields> {
  // 归档按字段顺序生成正文，不能采用数据库 JSON 对象的键顺序。
  const period = row.periodic_fields;
  return {
    ...(period ? { periodProgress: period.periodProgress, periodQuality: period.periodQuality } : {}),
    finishedProgress: row.finished_progress,
    nextMonthPlanProgress: row.next_month_plan_progress,
    progressComparison: row.progress_comparison,
    safetyManagementReview: row.safety_management_review,
    ...(period ? { completedPayment: period.completedPayment } : {}),
    progressControlWork: row.progress_control_work,
    qualityControlWork: row.quality_control_work,
    ...(period ? { paymentControl: period.paymentControl } : {}),
    safetySupervisionWork: row.safety_supervision_work,
    ...(period ? { workStatistics: period.workStatistics } : {}),
    progressControlProblem: row.progress_control_problem,
    qualityControlProblem: row.quality_control_problem,
    safetyManagementProblem: row.safety_management_problem,
    measurementPaymentProblem: row.measurement_payment_problem,
    contractManagementProblem: row.contract_management_problem,
    supervisionEmphasis: row.supervision_emphasis,
    internalManagementEmphasis: row.internal_management_emphasis,
  };
}

/** 待审批列表：按最近一次提交时间倒序；每日记录可按分组筛选。 */
export async function listPendingApprovals(
  db: Db,
  scope: ProjectScope,
  input: ListPendingApprovalsInput,
): Promise<ListPendingApprovalsResult> {
  const offset = (input.page - 1) * input.pageSize;

  if (input.targetType === 'daily_record') {
    const groupCode = input.groupCode ?? null;
    const countResult = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM daily_records d
       WHERE d.tenant_id = $1 AND d.project_id = $2 AND d.status = 'submitted'
         AND ($3::text IS NULL OR d.group_code = $3)`,
      [scope.tenantId, scope.projectId, groupCode],
    );
    const result = await db.query<DailyPendingRow>(
      `SELECT COALESCE((
              SELECT json_agg(json_strip_nulls(json_build_object(
                'id', a.id, 'fileName', a.file_name, 'fieldCode', a.field_code
              )) ORDER BY a.created_at, a.id)
              FROM record_attachments a
              WHERE a.tenant_id = d.tenant_id AND a.project_id = d.project_id AND a.daily_record_id = d.id
                AND a.claimed_at IS NOT NULL AND a.payment_inactive IS NULL
            ), '[]'::json) AS attachments,
            d.formatting, d.id, d.group_code, d.sub_type, d.record_date, d.content, d.summary,
              d.created_by_user_id, u.display_name AS created_by_name, d.submitted_at
       FROM daily_records d
       INNER JOIN users u ON u.id = d.created_by_user_id
       WHERE d.tenant_id = $1 AND d.project_id = $2 AND d.status = 'submitted'
         AND ($3::text IS NULL OR d.group_code = $3)
         AND ($6::uuid[] IS NULL OR d.id = ANY($6::uuid[]))
       ORDER BY d.submitted_at DESC NULLS LAST, d.id DESC
       LIMIT $4 OFFSET $5`,
      [scope.tenantId, scope.projectId, groupCode, input.pageSize, offset, input.targetIds ?? null],
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id,
        ...(row.formatting ? { formatting: row.formatting } : {}),
        attachments: row.attachments,
        targetType: 'daily_record' as const,
        typeLabel: dailyRecordTypeLabel(row.group_code, row.sub_type),
        groupCode: row.group_code,
        subType: row.sub_type,
        recordDate: row.record_date,
        summary: row.summary,
        content: contentObject(row.content),
        createdByUserId: row.created_by_user_id,
        createdByName: row.created_by_name,
        submittedAt: row.submitted_at,
      })),
      total: countResult.rows[0]?.total ?? 0,
    };
  }

  if (input.targetType === 'weekly_report') {
    const countResult = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM weekly_reports wr
       WHERE wr.tenant_id = $1 AND wr.project_id = $2 AND wr.status = 'submitted'`,
      [scope.tenantId, scope.projectId],
    );
    const result = await db.query<WeeklyPendingRow>(
      `SELECT COALESCE((
              SELECT json_agg(json_build_object('id', a.id, 'fileName', a.file_name) ORDER BY a.created_at, a.id)
              FROM record_attachments a
              WHERE a.tenant_id = wr.tenant_id AND a.project_id = wr.project_id AND a.weekly_report_id = wr.id
            ), '[]'::json) AS attachments,
            wr.formatting, wr.id, wr.period_start, wr.period_end,
              wr.progress_completed, wr.progress_next_week, wr.progress_comparison,
              wr.construction_safety_review, wr.progress_quality_control, wr.safety_supervision,
              wr.issue_progress, wr.issue_quality, wr.issue_safety, wr.issue_payment,
              wr.issue_contract, wr.supervision_focus, wr.internal_management,
              wr.created_by_user_id, u.display_name AS created_by_name, wr.submitted_at
       FROM weekly_reports wr
       INNER JOIN users u ON u.id = wr.created_by_user_id
       WHERE wr.tenant_id = $1 AND wr.project_id = $2 AND wr.status = 'submitted'
         AND ($5::uuid[] IS NULL OR wr.id = ANY($5::uuid[]))
       ORDER BY wr.submitted_at DESC NULLS LAST, wr.id DESC
       LIMIT $3 OFFSET $4`,
      [scope.tenantId, scope.projectId, input.pageSize, offset, input.targetIds ?? null],
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id,
        ...(row.formatting ? { formatting: row.formatting } : {}),
        attachments: row.attachments,
        targetType: 'weekly_report' as const,
        typeLabel: '监理周报',
        periodStart: row.period_start,
        periodEnd: row.period_end,
        summary: `${row.period_start} 至 ${row.period_end}`,
        weeklyReport: weeklyTextFields(row),
        createdByUserId: row.created_by_user_id,
        createdByName: row.created_by_name,
        submittedAt: row.submitted_at,
      })),
      total: countResult.rows[0]?.total ?? 0,
    };
  }

  // 月报和期报共用一张表。分页与计数使用相同的筛选条件，按 ID 审批时保留原有查询范围。
  const reportWhere = `mr.tenant_id = $1 AND mr.project_id = $2 AND mr.status = 'submitted'
       AND ($3::boolean IS NULL OR (mr.periodic_fields IS NOT NULL) = $3)`;
  const reportParams = [scope.tenantId, scope.projectId, input.periodic ?? null];
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM monthly_reports mr WHERE ${reportWhere}`,
    reportParams,
  );
  const result = await db.query<MonthlyPendingRow>(
    `SELECT COALESCE((
              SELECT json_agg(json_build_object('id', a.id, 'fileName', a.file_name) ORDER BY a.created_at, a.id)
              FROM record_attachments a
              WHERE a.tenant_id = mr.tenant_id AND a.project_id = mr.project_id AND a.monthly_report_id = mr.id
            ), '[]'::json) AS attachments,
            mr.file_sections, mr.periodic_fields, mr.formatting, mr.id, mr.period_start, mr.period_end,
            mr.finished_progress, mr.next_month_plan_progress, mr.progress_comparison,
            mr.safety_management_review, mr.progress_control_work, mr.quality_control_work,
            mr.safety_supervision_work, mr.progress_control_problem, mr.quality_control_problem,
            mr.safety_management_problem, mr.measurement_payment_problem,
            mr.contract_management_problem, mr.supervision_emphasis,
            mr.internal_management_emphasis,
            mr.created_by_user_id, u.display_name AS created_by_name, mr.submitted_at
     FROM monthly_reports mr
     INNER JOIN users u ON u.id = mr.created_by_user_id
     WHERE ${reportWhere}
       AND ($6::uuid[] IS NULL OR mr.id = ANY($6::uuid[]))
     ORDER BY mr.submitted_at DESC NULLS LAST, mr.id DESC
     LIMIT $4 OFFSET $5`,
    [...reportParams, input.pageSize, offset, input.targetIds ?? null],
  );
  return {
    items: result.rows.map((row) => ({
      id: row.id,
      ...(row.formatting ? { formatting: row.formatting } : {}),
      attachments: row.attachments,
      targetType: 'monthly_report' as const,
      typeLabel: row.periodic_fields ? '监理期报' : '监理月报',
      periodStart: row.period_start,
      periodEnd: row.period_end,
      summary: `${row.period_start} 至 ${row.period_end}`,
      monthlyReport: monthlyTextFields(row),
      fileSections: row.file_sections,
      createdByUserId: row.created_by_user_id,
      createdByName: row.created_by_name,
      submittedAt: row.submitted_at,
    })),
    total: countResult.rows[0]?.total ?? 0,
  };
}

async function lockWritableProject(tx: Db, scope: ProjectScope): Promise<void> {
  const result = await tx.query<{ status: ProjectStatus }>(
    `SELECT status FROM projects
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, scope.projectId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new ApprovalError(APPROVAL_ERROR_CODES.projectNotFound, '项目不存在');
  }
  if (!WRITABLE_PROJECT_STATUSES.has(row.status)) {
    throw new ApprovalError(
      APPROVAL_ERROR_CODES.projectNotWritable,
      '当前项目状态不允许审批',
    );
  }
}

function approvableTable(
  targetType: ApprovalTargetType,
): 'daily_records' | 'weekly_reports' | 'monthly_reports' {
  if (targetType === 'weekly_report') return 'weekly_reports';
  if (targetType === 'monthly_report') return 'monthly_reports';
  return 'daily_records';
}

interface LockedTargetRow {
  id: string;
  status: string;
}

async function lockTargets(
  tx: Db,
  scope: ProjectScope,
  targetType: ApprovalTargetType,
  ids: readonly string[],
  expectedUpdatedAt?: string,
): Promise<readonly LockedTargetRow[]> {
  const table = approvableTable(targetType);
  const result = await tx.query<LockedTargetRow>(
    `SELECT id, status FROM ${table}
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])
     FOR UPDATE`,
    [scope.tenantId, scope.projectId, ids],
  );
  if (result.rows.length !== ids.length) {
    throw new ApprovalError(APPROVAL_ERROR_CODES.targetNotFound, '待审批对象不存在');
  }
  if (result.rows.some((row) => row.status !== APPROVAL_EXPECTED_STATUS)) {
    throw new ApprovalError(
      APPROVAL_ERROR_CODES.stateConflict,
      '对象当前状态不允许审批，请刷新后重试',
    );
  }
  if (expectedUpdatedAt) {
    const current = await tx.query<{ updated_at: Date }>(
      'SELECT updated_at FROM daily_records WHERE tenant_id=$1 AND project_id=$2 AND id=$3',
      [scope.tenantId, scope.projectId, ids[0]],
    );
    if (targetType !== 'daily_record' || ids.length !== 1 ||
        current.rows[0]?.updated_at.getTime() !== Date.parse(expectedUpdatedAt)) {
      throw new ApprovalError(APPROVAL_ERROR_CODES.stateConflict, '记录已更新，请重新核对审批内容');
    }
  }
  return result.rows;
}

export interface ApproveApprovalsInput {
  readonly fileStorageDir?: string;
  readonly fileMaxBytes?: number;
  readonly targetType: ApprovalTargetType;
  readonly ids: readonly string[];
  readonly expectedStatus: typeof APPROVAL_EXPECTED_STATUS;
  readonly expectedUpdatedAt?: string;
  readonly actorUserId: string;
}

export interface ApproveApprovalsResult {
  readonly archiveCount: number;
  readonly approvedCount: number;
  readonly batchId: string;
}

/**
 * 批量通过：同一事务内锁行、核对状态、条件更新并写日志；任一条不符整批回滚。
 */
export async function approveApprovals(
  db: Db,
  scope: ProjectScope,
  input: ApproveApprovalsInput,
): Promise<ApproveApprovalsResult> {
  const ids = [...new Set(input.ids)];
  if (ids.length === 0) {
    throw new ApprovalError(APPROVAL_ERROR_CODES.targetNotFound, '待审批对象不存在');
  }

  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    return approveInTransaction(tx, scope, { ...input, ids });
  });
}

/** 调用方已锁定可写项目。总监本人提交与审批队列共用归档、日志和提醒，全程同一事务。 */
export async function approveInTransaction(tx: Db, scope: ProjectScope, input: ApproveApprovalsInput) {
  const { ids } = input;
  await lockTargets(tx, scope, input.targetType, ids, input.expectedUpdatedAt);
  const { items } = await listPendingApprovals(tx, scope, {
    targetType: input.targetType, targetIds: ids, page: 1, pageSize: ids.length,
  });
  if (items.length !== ids.length) {
    throw new ApprovalError(APPROVAL_ERROR_CODES.stateConflict, '待审批对象已变化，请刷新后重试');
  }

  const table = approvableTable(input.targetType);
  const updated = await tx.query(
    `UPDATE ${table}
     SET status = 'approved', decided_at = NOW(), decided_by_user_id = $4,
         return_reason = NULL
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])
       AND status = $5`,
    [scope.tenantId, scope.projectId, ids, input.actorUserId, input.expectedStatus],
  );
  if (updated.rowCount !== ids.length) {
    throw new ApprovalError(
      APPROVAL_ERROR_CODES.stateConflict,
      '对象状态已变化，请刷新后重试',
    );
  }

  const batchId = randomUUID();
  const documents = await archiveApprovedDocuments(tx, scope, items, {
    actorUserId: input.actorUserId,
    storageDir: input.fileStorageDir ?? DEFAULT_FILE_STORAGE_DIR,
    maxBytes: input.fileMaxBytes ?? DEFAULT_FILE_MAX_BYTES,
  });
  const decisions = items.map((item) => ({ item, files: documents.get(item.id) ?? [] }));
  await tx.query(
    `INSERT INTO approval_logs
       (tenant_id, project_id, target_type, target_id, decision, reason,
        decided_by_user_id, batch_id, summary_snapshot, content_snapshot, archive_ids)
     SELECT $1, $2, $3, (entry->'item'->>'id')::uuid, 'approved', NULL, $4, $5,
            entry->'item'->>'summary', entry->'item',
            ARRAY(SELECT jsonb_array_elements_text(entry->'files')::uuid)
     FROM jsonb_array_elements($6::jsonb) AS entry`,
    [scope.tenantId, scope.projectId, input.targetType, input.actorUserId, batchId, JSON.stringify(decisions)],
  );

  // F-61：每日记录通过时生成提醒事件，与状态变更、审批日志同一事务。
  if (input.targetType === 'daily_record') {
    await insertRecordReminderEvents(tx, scope, ids);
  }

  const archiveCount = new Set(decisions.flatMap((entry) => entry.files)).size;
  return { approvedCount: ids.length, batchId, archiveCount };
}

export interface ReturnApprovalInput {
  readonly targetType: ApprovalTargetType;
  readonly id: string;
  readonly reason: string;
  readonly expectedStatus: typeof APPROVAL_EXPECTED_STATUS;
  readonly expectedUpdatedAt?: string;
  readonly actorUserId: string;
}

export interface ReturnApprovalResult {
  readonly id: string;
  readonly reason: string;
}

export async function returnApproval(
  db: Db,
  scope: ProjectScope,
  input: ReturnApprovalInput,
): Promise<ReturnApprovalResult> {
  const { reason } = await returnApprovals(db, scope, { ...input, ids: [input.id] });
  return { id: input.id, reason };
}

/** 同批共用退回原因，逐项保留审批时的内容和附件，任一项失效则整批回滚。 */
export async function returnApprovals(
  db: Db,
  scope: ProjectScope,
  input: Omit<ReturnApprovalInput, 'id'> & { readonly ids: readonly string[] },
) {
  const { ids } = input;
  if (ids.length === 0) {
    throw new ApprovalError(APPROVAL_ERROR_CODES.targetNotFound, '待审批对象不存在');
  }
  const reason = input.reason.trim();
  if (reason.length === 0 || reason.length > 500) {
    throw new ApprovalError(
      APPROVAL_ERROR_CODES.invalidReason,
      '退回原因须为 1～500 字',
    );
  }

  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    await lockTargets(tx, scope, input.targetType, ids, input.expectedUpdatedAt);
    const { items } = await listPendingApprovals(tx, scope, {
      targetType: input.targetType, targetIds: ids, page: 1, pageSize: ids.length,
    });
    if (items.length !== ids.length) {
      throw new ApprovalError(APPROVAL_ERROR_CODES.stateConflict, '待审批对象已变化，请刷新后重试');
    }

    const table = approvableTable(input.targetType);
    const updated = await tx.query(
      `UPDATE ${table}
       SET status = 'returned', return_reason = $4,
           decided_at = NOW(), decided_by_user_id = $5
       WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[]) AND status = $6`,
      [
        scope.tenantId,
        scope.projectId,
        ids,
        reason,
        input.actorUserId,
        input.expectedStatus,
      ],
    );
    if (updated.rowCount !== ids.length) {
      throw new ApprovalError(
        APPROVAL_ERROR_CODES.stateConflict,
        '对象状态已变化，请刷新后重试',
      );
    }

    await tx.query(
      `INSERT INTO approval_logs
         (tenant_id, project_id, target_type, target_id, decision, reason,
          decided_by_user_id, batch_id, summary_snapshot, content_snapshot)
       SELECT $1, $2, $3, (item->>'id')::uuid, 'returned', $4, $5, NULL, item->>'summary', item
       FROM jsonb_array_elements($6::jsonb) AS item`,
      [scope.tenantId, scope.projectId, input.targetType, reason, input.actorUserId, JSON.stringify(items)],
    );

    if (input.targetType === 'daily_record' && items.some(item => item.attachments.length > 0)) {
      await tx.query(
        `INSERT INTO approval_attachment_history
               (id, tenant_id, project_id, daily_record_id, notice_contact_form_id, slot, field_code,
                file_name, storage_key, size_bytes, sha256, mime_type, uploaded_by_user_id, created_at, claimed_at)
         SELECT id, tenant_id, project_id, daily_record_id, notice_contact_form_id, slot, field_code,
                file_name, storage_key, size_bytes, sha256, mime_type, uploaded_by_user_id, created_at, claimed_at
         FROM record_attachments
         WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = ANY($3::uuid[]) AND claimed_at IS NOT NULL
         ON CONFLICT (id) DO NOTHING`,
        [scope.tenantId, scope.projectId, ids],
      );
    }
    return { returnedCount: updated.rowCount, reason };
  });
}

export interface ApprovalLogItem {
  readonly id: string;
  readonly targetType: ApprovalTargetType;
  readonly typeLabel: string;
  readonly sourceRecordId?: string;
  readonly sourceFormId?: string;
  readonly targetSummary: string | null;
  readonly hasSummarySnapshot: boolean;
  readonly snapshot: PendingApprovalItem | NoticeSnapshot | null;
  readonly documents: readonly ApprovalAttachment[];
  readonly targetDeleted: boolean;
  readonly decision: ApprovalDecision;
  readonly reason: string | null;
  readonly decidedByUserId: string;
  readonly decidedByName: string;
  readonly decidedAt: Date;
  readonly batchId: string | null;
}

export interface ListApprovalLogsInput {
  readonly fieldReviewerId?: string;
  readonly eventId?: string;
  readonly recordId?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListApprovalLogsResult {
  readonly items: readonly ApprovalLogItem[];
  readonly total: number;
}

interface ApprovalLogRow {
  source_record_id: string | null;
  source_form_id: string | null;
  id: string;
  target_type: ApprovalTargetType;
  decision: ApprovalDecision;
  reason: string | null;
  decided_by_user_id: string;
  decided_by_name: string;
  decided_at: Date;
  batch_id: string | null;
  daily_group_code: string | null;
  daily_sub_type: string | null;
  daily_summary: string | null;
  summary_snapshot: string | null;
  content_snapshot: PendingApprovalItem | NoticeSnapshot | null;
  documents: ApprovalAttachment[];
  weekly_period_start: string | null;
  weekly_period_end: string | null;
  is_periodic: boolean;
  monthly_period_start: string | null;
  monthly_period_end: string | null;
  notice_kind: 'notice' | 'contact_form' | null;
  notice_reason: string | null;
}

/** 审批记录：只读、按审批时间倒序；对象已删除时保留日志并标记。 */
export async function listApprovalLogs(
  db: Db,
  scope: ProjectScope,
  input: ListApprovalLogsInput,
): Promise<ListApprovalLogsResult> {
  const offset = (input.page - 1) * input.pageSize;
  const params = [scope.tenantId, scope.projectId, input.eventId ?? null, input.recordId ?? null, input.fieldReviewerId ?? null];
  const where = `al.tenant_id = $1 AND al.project_id = $2 AND ($3::uuid IS NULL OR EXISTS (
    SELECT 1 FROM project_events e
    WHERE e.tenant_id=al.tenant_id AND e.project_id=al.project_id AND e.id=$3 AND NOT e.ledger_void
      AND ((al.target_type='daily_record' AND al.target_id=e.source_record_id)
        OR (al.target_type='notice_contact_form' AND al.target_id=e.source_id))
  )) AND ($4::uuid IS NULL OR (al.target_type='daily_record' AND al.target_id=$4)
    OR (al.target_type='notice_contact_form' AND EXISTS (
      SELECT 1 FROM notice_contact_forms nf
      WHERE nf.id=al.target_id AND nf.tenant_id=al.tenant_id AND nf.project_id=al.project_id
        AND nf.daily_record_id=$4 AND NOT nf.ledger_void
    ))) AND ($5::uuid IS NULL OR (al.decided_by_user_id=$5
      AND al.target_type IN ('daily_record', 'notice_contact_form')))`;
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM approval_logs al
     WHERE ${where}`,
    params,
  );
  const result = await db.query<ApprovalLogRow>(
    `SELECT al.id, al.target_type, al.decision, al.reason, al.decided_by_user_id,
            COALESCE(d.id, f.daily_record_id) AS source_record_id, f.id AS source_form_id,
            u.display_name AS decided_by_name, al.decided_at, al.batch_id,
            d.group_code AS daily_group_code, d.sub_type AS daily_sub_type,
            d.summary AS daily_summary, al.summary_snapshot, al.content_snapshot,
            COALESCE((
              SELECT json_agg(json_build_object('id', df.id, 'fileName', df.original_name)
                       ORDER BY df.folder_code, df.created_at, df.id)
              FROM document_files df
              WHERE df.tenant_id = al.tenant_id AND df.project_id = al.project_id
                AND df.scope_kind = 'project'
                AND (df.id = ANY(al.archive_ids) OR (al.target_type = 'notice_contact_form'
                  AND al.decision = 'approved' AND (df.generated_key = 'review/' || al.target_id::text
                    OR df.generated_key LIKE 'reply/' || al.target_id::text || '/%')))
            ), '[]'::json) AS documents,
            wr.period_start AS weekly_period_start, wr.period_end AS weekly_period_end,
            mr.periodic_fields IS NOT NULL AS is_periodic,
            mr.period_start AS monthly_period_start, mr.period_end AS monthly_period_end,
            f.kind AS notice_kind, f.reason AS notice_reason
     FROM approval_logs al
     INNER JOIN users u ON u.id = al.decided_by_user_id
     LEFT JOIN daily_records d
       ON al.target_type = 'daily_record'
      AND d.tenant_id = al.tenant_id
      AND d.project_id = al.project_id
      AND d.id = al.target_id
     LEFT JOIN weekly_reports wr
       ON al.target_type = 'weekly_report'
      AND wr.tenant_id = al.tenant_id
      AND wr.project_id = al.project_id
      AND wr.id = al.target_id
     LEFT JOIN monthly_reports mr
       ON al.target_type = 'monthly_report'
      AND mr.tenant_id = al.tenant_id
      AND mr.project_id = al.project_id
      AND mr.id = al.target_id
     LEFT JOIN notice_contact_forms f
       ON al.target_type = 'notice_contact_form'
      AND f.tenant_id = al.tenant_id
      AND f.project_id = al.project_id
      AND f.id = al.target_id
     WHERE ${where}
     ORDER BY al.decided_at DESC, al.id DESC
     LIMIT $6 OFFSET $7`,
    [...params, input.pageSize, offset],
  );

  return {
    items: result.rows.map((row) => {
      const periodStart =
        row.target_type === 'weekly_report'
          ? row.weekly_period_start
          : row.target_type === 'monthly_report'
            ? row.monthly_period_start
            : null;
      const periodEnd =
        row.target_type === 'weekly_report'
          ? row.weekly_period_end
          : row.target_type === 'monthly_report'
            ? row.monthly_period_end
            : null;
      const deleted =
        row.target_type === 'daily_record'
          ? row.daily_summary === null
          : row.target_type === 'notice_contact_form'
            ? row.notice_kind === null
            : periodStart === null;
      const targetSummary =
        row.target_type === 'daily_record'
          ? row.daily_summary
          : row.target_type === 'notice_contact_form'
            ? row.notice_reason
            : periodStart !== null && periodEnd !== null
              ? `${periodStart} 至 ${periodEnd}`
              : null;
      const typeLabel =
        row.target_type === 'daily_record' && row.daily_group_code !== null && row.daily_sub_type !== null
          ? dailyRecordTypeLabel(row.daily_group_code, row.daily_sub_type)
          : row.target_type === 'notice_contact_form' && row.notice_kind !== null
            ? row.notice_kind === 'notice'
              ? '通知单'
              : '联系单'
            : row.is_periodic ? '监理期报' : approvalTargetTypeLabel(row.target_type);
      return {
        id: row.id,
        targetType: row.target_type,
        typeLabel,
        ...(input.fieldReviewerId && row.source_record_id ? {
          sourceRecordId: row.source_record_id,
          ...(row.source_form_id ? { sourceFormId: row.source_form_id } : {}),
        } : {}),
        targetSummary: deleted ? null : row.summary_snapshot ?? targetSummary,
        hasSummarySnapshot: row.summary_snapshot !== null,
        snapshot: row.content_snapshot,
        documents: row.documents,
        targetDeleted: deleted,
        decision: row.decision,
        reason: row.reason,
        decidedByUserId: row.decided_by_user_id,
        decidedByName: row.decided_by_name,
        decidedAt: row.decided_at,
        batchId: row.batch_id,
      };
    }),
    total: countResult.rows[0]?.total ?? 0,
  };
}
