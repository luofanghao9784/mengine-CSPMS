import { documentFormatting, type Formatting } from './formatting.ts';
import { reportFilesSql, syncReportFiles, type RecordAttachmentSummary } from './record-attachments.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';

export const WEEKLY_REPORT_STATUSES = ['draft', 'submitted', 'approved', 'returned'] as const;

export type WeeklyReportStatus = (typeof WEEKLY_REPORT_STATUSES)[number];

export interface WeeklyReportTextFields {
  readonly progressCompleted: string | null;
  readonly progressNextWeek: string | null;
  readonly progressComparison: string | null;
  readonly constructionSafetyReview: string | null;
  readonly progressQualityControl: string | null;
  readonly safetySupervision: string | null;
  readonly issueProgress: string | null;
  readonly issueQuality: string | null;
  readonly issueSafety: string | null;
  readonly issuePayment: string | null;
  readonly issueContract: string | null;
  readonly supervisionFocus: string | null;
  readonly internalManagement: string | null;
}

export const WEEKLY_REPORT_TEXT_KEYS = [
  'progressCompleted',
  'progressNextWeek',
  'progressComparison',
  'constructionSafetyReview',
  'progressQualityControl',
  'safetySupervision',
  'issueProgress',
  'issueQuality',
  'issueSafety',
  'issuePayment',
  'issueContract',
  'supervisionFocus',
  'internalManagement',
] as const satisfies readonly (keyof WeeklyReportTextFields)[];

/** 「保存」时必须填写的内容字段。 */
export const WEEKLY_REPORT_REQUIRED_TEXT_KEYS = [
  'progressCompleted',
  'progressNextWeek',
  'supervisionFocus',
] as const satisfies readonly (keyof WeeklyReportTextFields)[];

export interface WeeklyReportRecord extends WeeklyReportTextFields {
  readonly formatting?: Formatting;
  readonly files: readonly RecordAttachmentSummary[];
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: WeeklyReportStatus;
  readonly createdByUserId: string;
  readonly createdByDisplayName: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly submittedAt: Date | null;
  readonly decidedAt: Date | null;
  readonly decidedByUserId: string | null;
  readonly returnReason: string | null;
}

export interface WeeklyReportListItem {
  readonly files: readonly RecordAttachmentSummary[];
  readonly id: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: WeeklyReportStatus;
  readonly createdByUserId: string;
  readonly createdByDisplayName: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly submittedAt: Date | null;
  readonly decidedAt: Date | null;
  readonly returnReason: string | null;
}

export interface WeeklyReportActor {
  readonly userId: string;
  readonly permissions: readonly string[];
}

export interface WeeklyReportPermissionDenied {
  readonly kind: 'forbidden';
}

export interface WeeklyReportLocked {
  readonly kind: 'locked';
}

export interface WeeklyReportNotDeletable {
  readonly kind: 'not-deletable';
}

export type WeeklyReportWriteDecision =
  | { readonly kind: 'allowed' }
  | WeeklyReportPermissionDenied
  | WeeklyReportLocked;

export type WeeklyReportDeleteDecision =
  | { readonly kind: 'allowed' }
  | WeeklyReportPermissionDenied
  | WeeklyReportNotDeletable;

const EDIT_OWN_PERMISSION = 'project.record.update_own';
const EDIT_ANY_PERMISSION = 'project.record.update_any';

function hasPermission(actor: WeeklyReportActor, permission: string): boolean {
  return actor.permissions.includes(permission);
}

function canWriteOwnRecord(actor: WeeklyReportActor): boolean {
  return hasPermission(actor, EDIT_OWN_PERMISSION) || hasPermission(actor, EDIT_ANY_PERMISSION);
}

/**
 * 修改判定（与任务说明一致）：
 * - 本人 draft/returned：update_own（有 update_any 也可）；
 * - 本人 submitted、他人 draft/submitted/returned：update_any；
 * - approved：一律锁定，由调用方在权限判定前返回锁定错误。
 */
export function decideWeeklyReportEdit(
  record: Pick<WeeklyReportRecord, 'status' | 'createdByUserId'>,
  actor: WeeklyReportActor,
): WeeklyReportWriteDecision {
  if (record.status === 'approved') {
    return { kind: 'locked' };
  }
  if (record.status === 'submitted') {
    return hasPermission(actor, EDIT_ANY_PERMISSION)
      ? { kind: 'allowed' }
      : { kind: 'forbidden' };
  }
  const own = record.createdByUserId === actor.userId;
  if (own) {
    return canWriteOwnRecord(actor) ? { kind: 'allowed' } : { kind: 'forbidden' };
  }
  return hasPermission(actor, EDIT_ANY_PERMISSION)
    ? { kind: 'allowed' }
    : { kind: 'forbidden' };
}

/** 删除判定：只能删 draft；本人看 update_own，他人看 update_any。 */
export function decideWeeklyReportDelete(
  record: Pick<WeeklyReportRecord, 'status' | 'createdByUserId'>,
  actor: WeeklyReportActor,
): WeeklyReportDeleteDecision {
  if (record.status !== 'draft') {
    return { kind: 'not-deletable' };
  }
  const own = record.createdByUserId === actor.userId;
  if (own) {
    return canWriteOwnRecord(actor) ? { kind: 'allowed' } : { kind: 'forbidden' };
  }
  return hasPermission(actor, EDIT_ANY_PERMISSION)
    ? { kind: 'allowed' }
    : { kind: 'forbidden' };
}

export const WEEKLY_REPORT_ERROR_CODES = {
  projectNotFound: 'WEEKLY_REPORT_PROJECT_NOT_FOUND',
  projectNotWritable: 'WEEKLY_REPORT_PROJECT_NOT_WRITABLE',
  notFound: 'WEEKLY_REPORT_NOT_FOUND',
  locked: 'WEEKLY_REPORT_LOCKED',
  statusConflict: 'REPORT_STATUS_CONFLICT',
  forbidden: 'WEEKLY_REPORT_FORBIDDEN',
  notDeletable: 'WEEKLY_REPORT_NOT_DELETABLE',
  periodExists: 'WEEKLY_REPORT_PERIOD_EXISTS',
  requiredMissing: 'WEEKLY_REPORT_REQUIRED_MISSING',
  invalidPeriod: 'WEEKLY_REPORT_INVALID_PERIOD',
} as const;

export type WeeklyReportErrorCode =
  (typeof WEEKLY_REPORT_ERROR_CODES)[keyof typeof WEEKLY_REPORT_ERROR_CODES];

export class WeeklyReportError extends Error {
  readonly code: WeeklyReportErrorCode;

  constructor(code: WeeklyReportErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WeeklyReportError';
    this.code = code;
  }
}

interface WeeklyReportRow {
  readonly formatting?: Formatting;
  readonly files: readonly RecordAttachmentSummary[];
  id: string;
  tenant_id: string;
  project_id: string;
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
  status: WeeklyReportStatus;
  created_by_user_id: string;
  created_by_display_name: string;
  created_at: Date;
  updated_at: Date;
  submitted_at: Date | null;
  decided_at: Date | null;
  decided_by_user_id: string | null;
  return_reason: string | null;
}

interface WeeklyReportListRow {
  readonly files: readonly RecordAttachmentSummary[];
  id: string;
  period_start: string;
  period_end: string;
  status: WeeklyReportStatus;
  created_by_user_id: string;
  created_by_display_name: string;
  created_at: Date;
  updated_at: Date;
  submitted_at: Date | null;
  decided_at: Date | null;
  return_reason: string | null;
}

const REPORT_SELECT = `
  SELECT ${reportFilesSql('weekly_report_id', 'wr')}, wr.id, wr.formatting, wr.tenant_id, wr.project_id, wr.period_start, wr.period_end,
         wr.progress_completed, wr.progress_next_week, wr.progress_comparison,
         wr.construction_safety_review, wr.progress_quality_control, wr.safety_supervision,
         wr.issue_progress, wr.issue_quality, wr.issue_safety, wr.issue_payment, wr.issue_contract,
         wr.supervision_focus, wr.internal_management, wr.status,
         wr.created_by_user_id, u.display_name AS created_by_display_name,
         wr.created_at, wr.updated_at, wr.submitted_at, wr.decided_at, wr.decided_by_user_id,
         wr.return_reason
  FROM weekly_reports wr
  INNER JOIN users u ON u.id = wr.created_by_user_id`;

const REPORT_LIST_SELECT = `
  SELECT ${reportFilesSql('weekly_report_id', 'wr')}, wr.id, wr.period_start, wr.period_end, wr.status,
         wr.created_by_user_id, u.display_name AS created_by_display_name,
         wr.created_at, wr.updated_at, wr.submitted_at, wr.decided_at, wr.return_reason
  FROM weekly_reports wr
  INNER JOIN users u ON u.id = wr.created_by_user_id`;

function textOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** 未传（undefined）沿用原值；显式 null 或空白表示清空。 */
function mergeText(value: string | null | undefined, existing: string | null): string | null {
  if (value === undefined) {
    return existing;
  }
  return textOrNull(value);
}

function toWeeklyReportRecord(row: WeeklyReportRow): WeeklyReportRecord {
  return {
    id: row.id,
    ...(row.formatting ? { formatting: row.formatting } : {}),
    tenantId: row.tenant_id,
    projectId: row.project_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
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
    status: row.status,
    files: row.files,
    createdByUserId: row.created_by_user_id,
    createdByDisplayName: row.created_by_display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at,
    decidedAt: row.decided_at,
    decidedByUserId: row.decided_by_user_id,
    returnReason: row.return_reason,
  };
}

function toWeeklyReportListItem(row: WeeklyReportListRow): WeeklyReportListItem {
  return {
    id: row.id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    status: row.status,
    files: row.files,
    createdByUserId: row.created_by_user_id,
    createdByDisplayName: row.created_by_display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at,
    decidedAt: row.decided_at,
    returnReason: row.return_reason,
  };
}

interface ProjectWriteState {
  readonly status: string;
}

const WRITABLE_PROJECT_STATUSES = new Set(['in_progress', 'closing']);

async function lockProjectForWrite(
  tx: Db,
  scope: ProjectScope,
): Promise<ProjectWriteState | null> {
  const result = await tx.query<ProjectWriteState>(
    `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows[0] ?? null;
}

function assertProjectWritable(project: ProjectWriteState | null): void {
  if (project === null) {
    throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.projectNotFound, '项目不存在');
  }
  if (!WRITABLE_PROJECT_STATUSES.has(project.status)) {
    throw new WeeklyReportError(
      WEEKLY_REPORT_ERROR_CODES.projectNotWritable,
      '当前项目状态不允许填写周报',
    );
  }
}

/** 周期必须为 1～7 个日历日（含首尾），按 UTC 日历日计算，避免时区偏移。 */
export function isValidWeeklyPeriod(periodStart: string, periodEnd: string): boolean {
  const start = Date.parse(`${periodStart}T00:00:00Z`);
  const end = Date.parse(`${periodEnd}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return false;
  }
  const days = (end - start) / 86_400_000;
  return Number.isInteger(days) && days >= 0 && days <= 6;
}

function assertValidPeriod(periodStart: string, periodEnd: string): void {
  if (!isValidWeeklyPeriod(periodStart, periodEnd)) {
    throw new WeeklyReportError(
      WEEKLY_REPORT_ERROR_CODES.invalidPeriod,
      '周报周期须为 1～7 天，且结束日期不得早于开始日期',
    );
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

export interface CreateWeeklyReportInput extends WeeklyReportTextFields {
  readonly formatting?: Formatting;
  readonly fileIds?: readonly string[];
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: 'draft' | 'submitted';
  readonly createdByUserId: string;
}

/** 新建周报；项目必须处于进行中/结束申请中，同项目同开始日唯一。 */
export async function createWeeklyReport(
  db: Db,
  scope: ProjectScope,
  input: CreateWeeklyReportInput,
): Promise<WeeklyReportRecord> {
  assertValidPeriod(input.periodStart, input.periodEnd);
  try {
    return await db.transaction(async (tx) => {
      const project = await lockProjectForWrite(tx, scope);
      assertProjectWritable(project);

      const result = await tx.query<WeeklyReportRow>(
        `INSERT INTO weekly_reports
           (tenant_id, project_id, period_start, period_end,
            progress_completed, progress_next_week, progress_comparison,
            construction_safety_review, progress_quality_control, safety_supervision,
            issue_progress, issue_quality, issue_safety, issue_payment, issue_contract,
            supervision_focus, internal_management, status, created_by_user_id, submitted_at, formatting)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                 $16, $17, $18, $19, CASE WHEN $18 = 'submitted' THEN NOW() ELSE NULL END, $20::jsonb)
         RETURNING id`,
        [
          scope.tenantId,
          scope.projectId,
          input.periodStart,
          input.periodEnd,
          textOrNull(input.progressCompleted),
          textOrNull(input.progressNextWeek),
          textOrNull(input.progressComparison),
          textOrNull(input.constructionSafetyReview),
          textOrNull(input.progressQualityControl),
          textOrNull(input.safetySupervision),
          textOrNull(input.issueProgress),
          textOrNull(input.issueQuality),
          textOrNull(input.issueSafety),
          textOrNull(input.issuePayment),
          textOrNull(input.issueContract),
          textOrNull(input.supervisionFocus),
          textOrNull(input.internalManagement),
          input.status,
          input.createdByUserId,
          documentFormatting(input.formatting, input),
        ],
      );
      const id = result.rows[0]?.id;
      if (id === undefined) {
        throw new Error('创建周报失败：没有返回 id');
      }
      await syncReportFiles(tx, scope, 'weekly_report_id', id, input.createdByUserId, input.fileIds);
      const created = await findWeeklyReportById(tx, scope, id);
      if (created === null) {
        throw new Error('创建周报后未能读回');
      }
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.periodExists, '同项目同周期已有周报', {
        cause: error,
      });
    }
    throw error;
  }
}

export interface ListWeeklyReportsFilter {
  readonly from?: string;
  readonly to?: string;
  readonly status?: WeeklyReportStatus;
  readonly reported?: boolean;
  readonly returnedTo?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListWeeklyReportsResult {
  readonly items: readonly WeeklyReportListItem[];
  readonly total: number;
}

/** 本项目周报列表：周期重叠筛选、状态筛选，按周期开始日倒序。 */
export async function listWeeklyReports(
  db: Db,
  scope: ProjectScope,
  filter: ListWeeklyReportsFilter,
): Promise<ListWeeklyReportsResult> {
  const offset = (filter.page - 1) * filter.pageSize;
  const where = `WHERE wr.tenant_id = $1 AND wr.project_id = $2
       AND ($3::date IS NULL OR wr.period_end >= $3::date)
       AND ($4::date IS NULL OR wr.period_start <= $4::date)
       AND ($5::text IS NULL OR wr.status = $5)
       AND (NOT $6::boolean OR wr.status <> 'draft')
       AND ($7::uuid IS NULL OR (wr.status = 'returned' AND wr.created_by_user_id = $7))`;
  const params = [
    scope.tenantId, scope.projectId, filter.from ?? null, filter.to ?? null,
    filter.status ?? null, filter.reported ?? false, filter.returnedTo ?? null,
  ];
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM weekly_reports wr ${where}`, params,
  );
  const result = await db.query<WeeklyReportListRow>(
    `${REPORT_LIST_SELECT} ${where}
     ORDER BY wr.period_start DESC, wr.id
     LIMIT $8 OFFSET $9`,
    [...params, filter.pageSize, offset],
  );

  return {
    items: result.rows.map(toWeeklyReportListItem),
    total: countResult.rows[0]?.total ?? 0,
  };
}

/** 本项目单份周报；别的项目或别家公司一律 null。 */
export async function findWeeklyReportById(
  db: Db,
  scope: ProjectScope,
  id: string,
): Promise<WeeklyReportRecord | null> {
  const result = await db.query<WeeklyReportRow>(
    `${REPORT_SELECT}
     WHERE wr.tenant_id = $1 AND wr.project_id = $2 AND wr.id = $3`,
    [scope.tenantId, scope.projectId, id],
  );
  const row = result.rows[0];
  return row === undefined ? null : toWeeklyReportRecord(row);
}

export interface UpdateWeeklyReportInput {
  readonly formatting?: Formatting;
  readonly fileIds?: readonly string[];
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly action?: 'draft' | 'submit';
  readonly textPatch: Partial<WeeklyReportTextFields>;
  readonly actor: WeeklyReportActor;
}

/**
 * 修改周报：权限、项目状态、锁定与必填校验都在同一事务内完成；
 * 保存（submit）时清空退回原因并刷新提交时间。
 */
export async function updateWeeklyReport(
  db: Db,
  scope: ProjectScope,
  id: string,
  input: UpdateWeeklyReportInput,
): Promise<WeeklyReportRecord> {
  try {
    return await db.transaction(async (tx) => {
      const project = await lockProjectForWrite(tx, scope);
      assertProjectWritable(project);

      const existing = await tx.query<WeeklyReportRow>(
        `${REPORT_SELECT}
         WHERE wr.tenant_id = $1 AND wr.project_id = $2 AND wr.id = $3
         FOR UPDATE OF wr`,
        [scope.tenantId, scope.projectId, id],
      );
      const row = existing.rows[0];
      if (row === undefined) {
        throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.notFound, '周报不存在');
      }
      const record = toWeeklyReportRecord(row);

      const decision = decideWeeklyReportEdit(record, input.actor);
      if (decision.kind === 'locked') {
        throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.locked, '周报已通过审批，不能修改');
      }
      if (input.action === 'draft' && (record.status === 'submitted' || record.status === 'returned')) {
        throw new WeeklyReportError(
          WEEKLY_REPORT_ERROR_CODES.statusConflict,
          '已提交或已退回的周报不能改回暂存',
        );
      }
      if (decision.kind === 'forbidden') {
        throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.forbidden, '无权修改该周报');
      }

      const merged: WeeklyReportTextFields = {
        progressCompleted: mergeText(input.textPatch.progressCompleted, record.progressCompleted),
        progressNextWeek: mergeText(input.textPatch.progressNextWeek, record.progressNextWeek),
        progressComparison: mergeText(input.textPatch.progressComparison, record.progressComparison),
        constructionSafetyReview: mergeText(
          input.textPatch.constructionSafetyReview,
          record.constructionSafetyReview,
        ),
        progressQualityControl: mergeText(
          input.textPatch.progressQualityControl,
          record.progressQualityControl,
        ),
        safetySupervision: mergeText(input.textPatch.safetySupervision, record.safetySupervision),
        issueProgress: mergeText(input.textPatch.issueProgress, record.issueProgress),
        issueQuality: mergeText(input.textPatch.issueQuality, record.issueQuality),
        issueSafety: mergeText(input.textPatch.issueSafety, record.issueSafety),
        issuePayment: mergeText(input.textPatch.issuePayment, record.issuePayment),
        issueContract: mergeText(input.textPatch.issueContract, record.issueContract),
        supervisionFocus: mergeText(input.textPatch.supervisionFocus, record.supervisionFocus),
        internalManagement: mergeText(input.textPatch.internalManagement, record.internalManagement),
      };

      const nextStatus: WeeklyReportStatus =
        input.action === 'submit' ? 'submitted' : input.action === 'draft' ? 'draft' : record.status;

      const nextPeriodStart = input.periodStart ?? record.periodStart;
      const nextPeriodEnd = input.periodEnd ?? record.periodEnd;
      assertValidPeriod(nextPeriodStart, nextPeriodEnd);

      if (nextStatus === 'submitted') {
        for (const key of WEEKLY_REPORT_REQUIRED_TEXT_KEYS) {
          if (merged[key] === null) {
            throw new WeeklyReportError(
              WEEKLY_REPORT_ERROR_CODES.requiredMissing,
              '保存时必须填写截止本周末完成形象进度、下周计划完成形象进度与工程监理的工作重点',
            );
          }
        }
      }

      const updated = await tx.query<WeeklyReportRow>(
        `UPDATE weekly_reports
         SET period_start = $4, period_end = $5,
             progress_completed = $6, progress_next_week = $7, progress_comparison = $8,
             construction_safety_review = $9, progress_quality_control = $10,
             safety_supervision = $11, issue_progress = $12, issue_quality = $13,
             issue_safety = $14, issue_payment = $15, issue_contract = $16,
             supervision_focus = $17, internal_management = $18,
             status = $19,
             formatting = $22::jsonb,
             submitted_at = CASE
               WHEN $20::text = 'submit' AND $21::text <> 'submitted' THEN NOW()
               ELSE submitted_at
             END,
             return_reason = CASE WHEN $19 = 'submitted' THEN NULL ELSE return_reason END
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3 AND status = $21
         RETURNING id`,
        [
          scope.tenantId,
          scope.projectId,
          id,
          input.periodStart ?? record.periodStart,
          input.periodEnd ?? record.periodEnd,
          merged.progressCompleted,
          merged.progressNextWeek,
          merged.progressComparison,
          merged.constructionSafetyReview,
          merged.progressQualityControl,
          merged.safetySupervision,
          merged.issueProgress,
          merged.issueQuality,
          merged.issueSafety,
          merged.issuePayment,
          merged.issueContract,
          merged.supervisionFocus,
          merged.internalManagement,
          nextStatus,
          input.action ?? null,
          record.status,
          documentFormatting(input.formatting ?? Object.fromEntries(
            Object.entries(record.formatting ?? {}).filter(([key]) => !Object.hasOwn(input.textPatch, key)),
          ), merged),
        ],
      );
      const updatedId = updated.rows[0]?.id;
      if (updatedId === undefined) {
        throw new WeeklyReportError(
          WEEKLY_REPORT_ERROR_CODES.statusConflict,
          '周报状态已变更，请刷新后重试',
        );
      }
      await syncReportFiles(tx, scope, 'weekly_report_id', updatedId, input.actor.userId, input.fileIds);
      const saved = await findWeeklyReportById(tx, scope, updatedId);
      if (saved === null) {
        throw new Error('更新周报后未能读回');
      }
      return saved;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.periodExists, '同项目同周期已有周报', {
        cause: error,
      });
    }
    throw error;
  }
}

export type BatchDeleteWeeklyReportsResult = 'deleted';

/**
 * 批量删除周报：整批在同一事务内校验，任一不存在/非 draft/无权限即整批失败。
 */
export async function deleteWeeklyReports(
  db: Db,
  scope: ProjectScope,
  ids: readonly string[],
  actor: WeeklyReportActor,
): Promise<BatchDeleteWeeklyReportsResult> {
  return db.transaction(async (tx) => {
    const project = await lockProjectForWrite(tx, scope);
    assertProjectWritable(project);

    const result = await tx.query<{
      id: string;
      status: WeeklyReportStatus;
      created_by_user_id: string;
    }>(
      `SELECT id, status, created_by_user_id
       FROM weekly_reports
       WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, ids],
    );
    if (result.rows.length !== ids.length) {
      throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.notFound, '周报不存在');
    }

    for (const row of result.rows) {
      const decision = decideWeeklyReportDelete(
        { status: row.status, createdByUserId: row.created_by_user_id },
        actor,
      );
      if (decision.kind === 'not-deletable') {
        throw new WeeklyReportError(
          WEEKLY_REPORT_ERROR_CODES.notDeletable,
          '只能删除暂存状态的周报',
        );
      }
      if (decision.kind === 'forbidden') {
        throw new WeeklyReportError(WEEKLY_REPORT_ERROR_CODES.forbidden, '无权删除该周报');
      }
    }

    await tx.query(
      `DELETE FROM weekly_reports
       WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])`,
      [scope.tenantId, scope.projectId, ids],
    );
    return 'deleted' as const;
  });
}