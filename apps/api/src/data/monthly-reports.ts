import { documentFormatting, type Formatting } from './formatting.ts';
import { reportFilesSql, syncReportFiles, type RecordAttachmentSummary } from './record-attachments.ts';
/**
 * F-57 监理月报仓储。
 *
 * 结构与周报一致：所有导出函数的第二个参数均为 `ProjectScope`，SQL 同时带
 * `tenant_id` 与 `project_id` 条件；状态流转、锁行与写回在同一事务内完成。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';

export const MONTHLY_REPORT_STATUSES = ['draft', 'submitted', 'approved', 'returned'] as const;

export type MonthlyReportStatus = (typeof MONTHLY_REPORT_STATUSES)[number];

type ApprovalStatus = MonthlyReportStatus;

export interface MonthlyReportTextFields {
  readonly finishedProgress: string | null;
  readonly nextMonthPlanProgress: string | null;
  readonly progressComparison: string | null;
  readonly safetyManagementReview: string | null;
  readonly progressControlWork: string | null;
  readonly qualityControlWork: string | null;
  readonly safetySupervisionWork: string | null;
  readonly progressControlProblem: string | null;
  readonly qualityControlProblem: string | null;
  readonly safetyManagementProblem: string | null;
  readonly measurementPaymentProblem: string | null;
  readonly contractManagementProblem: string | null;
  readonly supervisionEmphasis: string | null;
  readonly internalManagementEmphasis: string | null;
}

export const MONTHLY_REPORT_TEXT_KEYS = [
  'finishedProgress',
  'nextMonthPlanProgress',
  'progressComparison',
  'safetyManagementReview',
  'progressControlWork',
  'qualityControlWork',
  'safetySupervisionWork',
  'progressControlProblem',
  'qualityControlProblem',
  'safetyManagementProblem',
  'measurementPaymentProblem',
  'contractManagementProblem',
  'supervisionEmphasis',
  'internalManagementEmphasis',
] as const satisfies readonly (keyof MonthlyReportTextFields)[];

/** 「保存」时必须填写的内容字段（我方口径：与周报只校验工作重点）。 */
export const MONTHLY_REPORT_REQUIRED_TEXT_KEYS = [
  'supervisionEmphasis',
] as const satisfies readonly (keyof MonthlyReportTextFields)[];

export interface PeriodicFields {
  readonly periodProgress: string | null;
  readonly periodQuality: string | null;
  readonly completedPayment: string | null;
  readonly paymentControl: string | null;
  readonly workStatistics: string | null;
}

export interface MonthlyReportRecord extends MonthlyReportTextFields {
  readonly fileSections?: Record<string, readonly string[]>;
  readonly periodicFields?: PeriodicFields;
  readonly formatting?: Formatting;
  readonly files: readonly RecordAttachmentSummary[];
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: MonthlyReportStatus;
  readonly createdByUserId: string;
  readonly createdByDisplayName: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly submittedAt: Date | null;
  readonly decidedAt: Date | null;
  readonly decidedByUserId: string | null;
  readonly returnReason: string | null;
}

export interface MonthlyReportListItem {
  readonly periodic: boolean;
  readonly files: readonly RecordAttachmentSummary[];
  readonly id: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: MonthlyReportStatus;
  readonly createdByUserId: string;
  readonly createdByDisplayName: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly submittedAt: Date | null;
  readonly decidedAt: Date | null;
  readonly returnReason: string | null;
}

export interface MonthlyReportActor {
  readonly userId: string;
  readonly permissions: readonly string[];
}

export interface MonthlyReportPermissionDenied {
  readonly kind: 'forbidden';
}

export interface MonthlyReportLocked {
  readonly kind: 'locked';
}

export interface MonthlyReportNotDeletable {
  readonly kind: 'not-deletable';
}

export type MonthlyReportWriteDecision =
  | { readonly kind: 'allowed' }
  | MonthlyReportPermissionDenied
  | MonthlyReportLocked;

export type MonthlyReportDeleteDecision =
  | { readonly kind: 'allowed' }
  | MonthlyReportPermissionDenied
  | MonthlyReportNotDeletable;

const EDIT_OWN_PERMISSION = 'project.record.update_own';
const EDIT_ANY_PERMISSION = 'project.record.update_any';

function hasPermission(actor: MonthlyReportActor, permission: string): boolean {
  return actor.permissions.includes(permission);
}

function canWriteOwnRecord(actor: MonthlyReportActor): boolean {
  return hasPermission(actor, EDIT_OWN_PERMISSION) || hasPermission(actor, EDIT_ANY_PERMISSION);
}

/**
 * 修改判定（与周报一致）：
 * - 本人 draft/returned：update_own（有 update_any 也可）；
 * - 本人 submitted、他人 draft/submitted/returned：update_any；
 * - approved：一律锁定，由调用方在权限判定前返回锁定错误。
 */
export function decideMonthlyReportEdit(
  record: Pick<MonthlyReportRecord, 'status' | 'createdByUserId'>,
  actor: MonthlyReportActor,
): MonthlyReportWriteDecision {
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
export function decideMonthlyReportDelete(
  record: Pick<MonthlyReportRecord, 'status' | 'createdByUserId'>,
  actor: MonthlyReportActor,
): MonthlyReportDeleteDecision {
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

export const MONTHLY_REPORT_ERROR_CODES = {
  projectNotFound: 'MONTHLY_REPORT_PROJECT_NOT_FOUND',
  projectNotWritable: 'MONTHLY_REPORT_PROJECT_NOT_WRITABLE',
  notFound: 'MONTHLY_REPORT_NOT_FOUND',
  locked: 'MONTHLY_REPORT_LOCKED',
  statusConflict: 'REPORT_STATUS_CONFLICT',
  forbidden: 'MONTHLY_REPORT_FORBIDDEN',
  notDeletable: 'MONTHLY_REPORT_NOT_DELETABLE',
  periodExists: 'MONTHLY_REPORT_PERIOD_EXISTS',
  requiredMissing: 'MONTHLY_REPORT_REQUIRED_MISSING',
  invalidFields: 'REPORT_FIELDS_INVALID',
  invalidPeriod: 'MONTHLY_REPORT_INVALID_PERIOD',
} as const;

export type MonthlyReportErrorCode =
  (typeof MONTHLY_REPORT_ERROR_CODES)[keyof typeof MONTHLY_REPORT_ERROR_CODES];

export class MonthlyReportError extends Error {
  readonly code: MonthlyReportErrorCode;

  constructor(code: MonthlyReportErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MonthlyReportError';
    this.code = code;
  }
}

interface MonthlyReportRow {
  file_sections: Record<string, readonly string[]>;
  periodic_fields: PeriodicFields | null;
  readonly formatting?: Formatting;
  readonly files: readonly RecordAttachmentSummary[];
  id: string;
  tenant_id: string;
  project_id: string;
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
  status: ApprovalStatus;
  created_by_user_id: string;
  created_by_display_name: string;
  created_at: Date;
  updated_at: Date;
  submitted_at: Date | null;
  decided_at: Date | null;
  decided_by_user_id: string | null;
  return_reason: string | null;
}

interface MonthlyReportListRow {
  periodic: boolean;
  readonly files: readonly RecordAttachmentSummary[];
  id: string;
  period_start: string;
  period_end: string;
  status: ApprovalStatus;
  created_by_user_id: string;
  created_by_display_name: string;
  created_at: Date;
  updated_at: Date;
  submitted_at: Date | null;
  decided_at: Date | null;
  return_reason: string | null;
}

const REPORT_SELECT = `
  SELECT ${reportFilesSql('monthly_report_id', 'mr')}, mr.id, mr.file_sections, mr.periodic_fields, mr.formatting, mr.tenant_id, mr.project_id, mr.period_start, mr.period_end,
         mr.finished_progress, mr.next_month_plan_progress, mr.progress_comparison,
         mr.safety_management_review, mr.progress_control_work, mr.quality_control_work,
         mr.safety_supervision_work, mr.progress_control_problem, mr.quality_control_problem,
         mr.safety_management_problem, mr.measurement_payment_problem, mr.contract_management_problem,
         mr.supervision_emphasis, mr.internal_management_emphasis, mr.status,
         mr.created_by_user_id, u.display_name AS created_by_display_name,
         mr.created_at, mr.updated_at, mr.submitted_at, mr.decided_at, mr.decided_by_user_id,
         mr.return_reason
  FROM monthly_reports mr
  INNER JOIN users u ON u.id = mr.created_by_user_id`;

const REPORT_LIST_SELECT = `
  SELECT ${reportFilesSql('monthly_report_id', 'mr')}, mr.id, mr.periodic_fields IS NOT NULL AS periodic, mr.period_start, mr.period_end, mr.status,
         mr.created_by_user_id, u.display_name AS created_by_display_name,
         mr.created_at, mr.updated_at, mr.submitted_at, mr.decided_at, mr.return_reason
  FROM monthly_reports mr
  INNER JOIN users u ON u.id = mr.created_by_user_id`;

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

function toMonthlyReportRecord(row: MonthlyReportRow): MonthlyReportRecord {
  return {
    id: row.id,
    fileSections: row.file_sections,
    ...(row.periodic_fields ? { periodicFields: row.periodic_fields } : {}),
    ...(row.formatting ? { formatting: row.formatting } : {}),
    tenantId: row.tenant_id,
    projectId: row.project_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    finishedProgress: row.finished_progress,
    nextMonthPlanProgress: row.next_month_plan_progress,
    progressComparison: row.progress_comparison,
    safetyManagementReview: row.safety_management_review,
    progressControlWork: row.progress_control_work,
    qualityControlWork: row.quality_control_work,
    safetySupervisionWork: row.safety_supervision_work,
    progressControlProblem: row.progress_control_problem,
    qualityControlProblem: row.quality_control_problem,
    safetyManagementProblem: row.safety_management_problem,
    measurementPaymentProblem: row.measurement_payment_problem,
    contractManagementProblem: row.contract_management_problem,
    supervisionEmphasis: row.supervision_emphasis,
    internalManagementEmphasis: row.internal_management_emphasis,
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

function toMonthlyReportListItem(row: MonthlyReportListRow): MonthlyReportListItem {
  return {
    periodic: row.periodic,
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
    throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.projectNotFound, '项目不存在');
  }
  if (!WRITABLE_PROJECT_STATUSES.has(project.status)) {
    throw new MonthlyReportError(
      MONTHLY_REPORT_ERROR_CODES.projectNotWritable,
      '当前项目状态不允许填写月报',
    );
  }
}

/** 期间只要求结束不早于开始；立达对跨度无限制，我方不加跨度上限。 */
export function isValidMonthlyPeriod(periodStart: string, periodEnd: string): boolean {
  const start = Date.parse(`${periodStart}T00:00:00Z`);
  const end = Date.parse(`${periodEnd}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return false;
  }
  return end >= start;
}

function assertValidPeriod(periodStart: string, periodEnd: string): void {
  if (!isValidMonthlyPeriod(periodStart, periodEnd)) {
    throw new MonthlyReportError(
      MONTHLY_REPORT_ERROR_CODES.invalidPeriod,
      '报告期间结束日期不得早于开始日期',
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

export interface CreateMonthlyReportInput extends MonthlyReportTextFields {
  readonly fileSections?: Record<string, readonly string[]>;
  readonly periodicFields?: PeriodicFields;
  readonly formatting?: Formatting;
  readonly fileIds?: readonly string[];
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: 'draft' | 'submitted';
  readonly createdByUserId: string;
}

function checkPeriodicFields(fields: MonthlyReportTextFields): void {
  if (fields.finishedProgress || fields.nextMonthPlanProgress || fields.progressComparison) {
    throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.invalidFields, '期报不能包含月报专属进度字段');
  }
}

// 未提交附件栏目时保留旧关联，避免仅更新正文时误删已上传的文件。
function reportAttachments(
  input: CreateMonthlyReportInput | UpdateMonthlyReportInput,
  existing?: MonthlyReportRecord,
) {
  const sections = input.fileSections ?? existing?.fileSections ?? {};
  const periodic = input.periodicFields ?? existing?.periodicFields;
  const validFields: readonly string[] = periodic
    ? [
        ...MONTHLY_REPORT_TEXT_KEYS.filter(key =>
          !['finishedProgress', 'nextMonthPlanProgress', 'progressComparison'].includes(key)),
        ...Object.keys(periodic),
      ]
    : MONTHLY_REPORT_TEXT_KEYS;
  if (Object.keys(sections).some(key => !validFields.includes(key))) {
    throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.invalidFields, '附件栏目与报告类型不符');
  }
  if (!input.fileIds && !input.fileSections) return { sections, ids: undefined };

  const previous = new Set(Object.values(existing?.fileSections ?? {}).flat());
  const tail = input.fileIds ?? existing?.files.map(file => file.id).filter(id => !previous.has(id)) ?? [];
  const ids = [...tail, ...Object.values(sections).flat()];
  if (new Set(ids).size !== ids.length) {
    throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.invalidFields, '同一附件不能重复添加');
  }
  return { sections, ids };
}

/** 同一项目的月报和期报分别按开始日判重。 */
export async function createMonthlyReport(
  db: Db,
  scope: ProjectScope,
  input: CreateMonthlyReportInput,
): Promise<MonthlyReportRecord> {
  assertValidPeriod(input.periodStart, input.periodEnd);
  if (input.periodicFields) checkPeriodicFields(input);
  const attachments = reportAttachments(input);
  try {
    return await db.transaction(async (tx) => {
      const project = await lockProjectForWrite(tx, scope);
      assertProjectWritable(project);

      const result = await tx.query<{ id: string }>(
        `INSERT INTO monthly_reports
           (tenant_id, project_id, period_start, period_end,
            finished_progress, next_month_plan_progress, progress_comparison,
            safety_management_review, progress_control_work, quality_control_work,
            safety_supervision_work, progress_control_problem, quality_control_problem,
            safety_management_problem, measurement_payment_problem, contract_management_problem,
            supervision_emphasis, internal_management_emphasis, status, created_by_user_id,
            submitted_at, formatting, periodic_fields, file_sections)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
                 $17, $18, $19, $20, CASE WHEN $19 = 'submitted' THEN NOW() ELSE NULL END, $21::jsonb, $22::jsonb, $23::jsonb)
         RETURNING id`,
        [
          scope.tenantId,
          scope.projectId,
          input.periodStart,
          input.periodEnd,
          textOrNull(input.finishedProgress),
          textOrNull(input.nextMonthPlanProgress),
          textOrNull(input.progressComparison),
          textOrNull(input.safetyManagementReview),
          textOrNull(input.progressControlWork),
          textOrNull(input.qualityControlWork),
          textOrNull(input.safetySupervisionWork),
          textOrNull(input.progressControlProblem),
          textOrNull(input.qualityControlProblem),
          textOrNull(input.safetyManagementProblem),
          textOrNull(input.measurementPaymentProblem),
          textOrNull(input.contractManagementProblem),
          textOrNull(input.supervisionEmphasis),
          textOrNull(input.internalManagementEmphasis),
          input.status,
          input.createdByUserId,
          documentFormatting(input.formatting, { ...input, ...input.periodicFields }),
          input.periodicFields ?? null,
          attachments.sections,
        ],
      );
      const id = result.rows[0]?.id;
      if (id === undefined) {
        throw new Error('创建月报失败：没有返回 id');
      }
      await syncReportFiles(tx, scope, 'monthly_report_id', id, input.createdByUserId, attachments.ids);
      const created = await findMonthlyReportById(tx, scope, id);
      if (created === null) {
        throw new Error('创建月报后未能读回');
      }
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.periodExists, '同项目同周期已有月报', {
        cause: error,
      });
    }
    throw error;
  }
}

export interface ListMonthlyReportsFilter {
  readonly periodic?: boolean | null;
  readonly from?: string;
  readonly to?: string;
  readonly status?: MonthlyReportStatus;
  readonly reported?: boolean;
  readonly returnedTo?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListMonthlyReportsResult {
  readonly items: readonly MonthlyReportListItem[];
  readonly total: number;
}

/** 本项目月报列表：期间包含筛选日、状态筛选，按期间开始日倒序。 */
export async function listMonthlyReports(
  db: Db,
  scope: ProjectScope,
  filter: ListMonthlyReportsFilter,
): Promise<ListMonthlyReportsResult> {
  const offset = (filter.page - 1) * filter.pageSize;
  const where = `WHERE mr.tenant_id = $1 AND mr.project_id = $2
       AND ($3::date IS NULL OR mr.period_end >= $3::date)
       AND ($4::date IS NULL OR mr.period_start <= $4::date)
       AND ($5::text IS NULL OR mr.status = $5)
       AND (NOT $6::boolean OR mr.status <> 'draft')
       AND ($8::boolean IS NULL OR (mr.periodic_fields IS NOT NULL) = $8)
       AND ($7::uuid IS NULL OR (mr.status = 'returned' AND mr.created_by_user_id = $7))`;
  const params = [
    scope.tenantId, scope.projectId, filter.from ?? null, filter.to ?? null,
    filter.status ?? null, filter.reported ?? false, filter.returnedTo ?? null, filter.periodic === undefined ? false : filter.periodic,
  ];
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM monthly_reports mr ${where}`, params,
  );
  const result = await db.query<MonthlyReportListRow>(
    `${REPORT_LIST_SELECT} ${where}
     ORDER BY mr.period_start DESC, mr.created_at DESC, mr.id
     LIMIT $9 OFFSET $10`,
    [...params, filter.pageSize, offset],
  );

  return {
    items: result.rows.map(toMonthlyReportListItem),
    total: countResult.rows[0]?.total ?? 0,
  };
}

/** 本项目单份月报；别的项目或别家公司一律 null。 */
export async function findMonthlyReportById(
  db: Db,
  scope: ProjectScope,
  id: string,
): Promise<MonthlyReportRecord | null> {
  const result = await db.query<MonthlyReportRow>(
    `${REPORT_SELECT}
     WHERE mr.tenant_id = $1 AND mr.project_id = $2 AND mr.id = $3`,
    [scope.tenantId, scope.projectId, id],
  );
  const row = result.rows[0];
  return row === undefined ? null : toMonthlyReportRecord(row);
}

export interface UpdateMonthlyReportInput {
  readonly fileSections?: Record<string, readonly string[]>;
  readonly periodicFields?: PeriodicFields;
  readonly formatting?: Formatting;
  readonly fileIds?: readonly string[];
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly action?: 'draft' | 'submit';
  readonly textPatch: Partial<MonthlyReportTextFields>;
  readonly actor: MonthlyReportActor;
}

/**
 * 修改月报：权限、项目状态、锁定与必填校验都在同一事务内完成；
 * 保存（submit）时清空退回原因并刷新提交时间。
 */
export async function updateMonthlyReport(
  db: Db,
  scope: ProjectScope,
  id: string,
  input: UpdateMonthlyReportInput,
): Promise<MonthlyReportRecord> {
  try {
    return await db.transaction(async (tx) => {
      const project = await lockProjectForWrite(tx, scope);
      assertProjectWritable(project);

      const existing = await tx.query<MonthlyReportRow>(
        `${REPORT_SELECT}
         WHERE mr.tenant_id = $1 AND mr.project_id = $2 AND mr.id = $3
         FOR UPDATE OF mr`,
        [scope.tenantId, scope.projectId, id],
      );
      const row = existing.rows[0];
      if (row === undefined) {
        throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.notFound, '月报不存在');
      }
      const record = toMonthlyReportRecord(row);

      const decision = decideMonthlyReportEdit(record, input.actor);
      if (decision.kind === 'locked') {
        throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.locked, '月报已通过审批，不能修改');
      }
      if (input.action === 'draft' && (record.status === 'submitted' || record.status === 'returned')) {
        throw new MonthlyReportError(
          MONTHLY_REPORT_ERROR_CODES.statusConflict,
          '已提交或已退回的月报不能改回暂存',
        );
      }
      if (decision.kind === 'forbidden') {
        throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.forbidden, '无权修改该月报');
      }

      const merged: MonthlyReportTextFields = {
        finishedProgress: mergeText(input.textPatch.finishedProgress, record.finishedProgress),
        nextMonthPlanProgress: mergeText(
          input.textPatch.nextMonthPlanProgress,
          record.nextMonthPlanProgress,
        ),
        progressComparison: mergeText(input.textPatch.progressComparison, record.progressComparison),
        safetyManagementReview: mergeText(
          input.textPatch.safetyManagementReview,
          record.safetyManagementReview,
        ),
        progressControlWork: mergeText(input.textPatch.progressControlWork, record.progressControlWork),
        qualityControlWork: mergeText(input.textPatch.qualityControlWork, record.qualityControlWork),
        safetySupervisionWork: mergeText(
          input.textPatch.safetySupervisionWork,
          record.safetySupervisionWork,
        ),
        progressControlProblem: mergeText(
          input.textPatch.progressControlProblem,
          record.progressControlProblem,
        ),
        qualityControlProblem: mergeText(
          input.textPatch.qualityControlProblem,
          record.qualityControlProblem,
        ),
        safetyManagementProblem: mergeText(
          input.textPatch.safetyManagementProblem,
          record.safetyManagementProblem,
        ),
        measurementPaymentProblem: mergeText(
          input.textPatch.measurementPaymentProblem,
          record.measurementPaymentProblem,
        ),
        contractManagementProblem: mergeText(
          input.textPatch.contractManagementProblem,
          record.contractManagementProblem,
        ),
        supervisionEmphasis: mergeText(input.textPatch.supervisionEmphasis, record.supervisionEmphasis),
        internalManagementEmphasis: mergeText(
          input.textPatch.internalManagementEmphasis,
          record.internalManagementEmphasis,
        ),
      };

      if (input.periodicFields && !record.periodicFields) {
        throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.invalidFields, '月报不能改为期报');
      }
      const periodicFields = input.periodicFields ?? record.periodicFields;
      if (periodicFields) checkPeriodicFields(merged);
      const attachments = reportAttachments(input, record);

      const nextStatus: MonthlyReportStatus =
        input.action === 'submit' ? 'submitted' : input.action === 'draft' ? 'draft' : record.status;

      const nextPeriodStart = input.periodStart ?? record.periodStart;
      const nextPeriodEnd = input.periodEnd ?? record.periodEnd;
      assertValidPeriod(nextPeriodStart, nextPeriodEnd);

      if (nextStatus === 'submitted') {
        for (const key of MONTHLY_REPORT_REQUIRED_TEXT_KEYS) {
          if (merged[key] === null) {
            throw new MonthlyReportError(
              MONTHLY_REPORT_ERROR_CODES.requiredMissing,
              '保存时必须填写工程监理的工作重点',
            );
          }
        }
      }

      const updated = await tx.query<{ id: string }>(
        `UPDATE monthly_reports
         SET period_start = $4, period_end = $5,
             finished_progress = $6, next_month_plan_progress = $7, progress_comparison = $8,
             safety_management_review = $9, progress_control_work = $10, quality_control_work = $11,
             safety_supervision_work = $12, progress_control_problem = $13,
             quality_control_problem = $14, safety_management_problem = $15,
             measurement_payment_problem = $16, contract_management_problem = $17,
             supervision_emphasis = $18, internal_management_emphasis = $19,
             status = $20,
             formatting = $23::jsonb, periodic_fields = $24::jsonb, file_sections = $25::jsonb,
             submitted_at = CASE
               WHEN $21::text = 'submit' AND $22::text <> 'submitted' THEN NOW()
               ELSE submitted_at
             END,
             return_reason = CASE WHEN $20 = 'submitted' THEN NULL ELSE return_reason END
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3 AND status = $22
         RETURNING id`,
        [
          scope.tenantId,
          scope.projectId,
          id,
          nextPeriodStart,
          nextPeriodEnd,
          merged.finishedProgress,
          merged.nextMonthPlanProgress,
          merged.progressComparison,
          merged.safetyManagementReview,
          merged.progressControlWork,
          merged.qualityControlWork,
          merged.safetySupervisionWork,
          merged.progressControlProblem,
          merged.qualityControlProblem,
          merged.safetyManagementProblem,
          merged.measurementPaymentProblem,
          merged.contractManagementProblem,
          merged.supervisionEmphasis,
          merged.internalManagementEmphasis,
          nextStatus,
          input.action ?? null,
          record.status,
          documentFormatting(input.formatting ?? Object.fromEntries(
            Object.entries(record.formatting ?? {}).filter(([key]) => !Object.hasOwn(input.textPatch, key)),
          ), { ...merged, ...periodicFields }),
          periodicFields ?? null,
          attachments.sections,
        ],
      );
      const updatedId = updated.rows[0]?.id;
      if (updatedId === undefined) {
        throw new MonthlyReportError(
          MONTHLY_REPORT_ERROR_CODES.statusConflict,
          '月报状态已变更，请刷新后重试',
        );
      }
      await syncReportFiles(tx, scope, 'monthly_report_id', updatedId, input.actor.userId, attachments.ids);
      const saved = await findMonthlyReportById(tx, scope, updatedId);
      if (saved === null) {
        throw new Error('更新月报后未能读回');
      }
      return saved;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.periodExists, '同项目同周期已有月报', {
        cause: error,
      });
    }
    throw error;
  }
}

export type BatchDeleteMonthlyReportsResult = 'deleted';

/**
 * 批量删除月报：整批在同一事务内校验，任一不存在/非 draft/无权限即整批失败。
 */
export async function deleteMonthlyReports(
  db: Db,
  scope: ProjectScope,
  ids: readonly string[],
  actor: MonthlyReportActor,
): Promise<BatchDeleteMonthlyReportsResult> {
  return db.transaction(async (tx) => {
    const project = await lockProjectForWrite(tx, scope);
    assertProjectWritable(project);

    const result = await tx.query<{
      id: string;
      status: MonthlyReportStatus;
      created_by_user_id: string;
    }>(
      `SELECT id, status, created_by_user_id
       FROM monthly_reports
       WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, ids],
    );
    if (result.rows.length !== ids.length) {
      throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.notFound, '月报不存在');
    }

    for (const row of result.rows) {
      const decision = decideMonthlyReportDelete(
        { status: row.status, createdByUserId: row.created_by_user_id },
        actor,
      );
      if (decision.kind === 'not-deletable') {
        throw new MonthlyReportError(
          MONTHLY_REPORT_ERROR_CODES.notDeletable,
          '只能删除暂存状态的月报',
        );
      }
      if (decision.kind === 'forbidden') {
        throw new MonthlyReportError(MONTHLY_REPORT_ERROR_CODES.forbidden, '无权删除该月报');
      }
    }

    await tx.query(
      `DELETE FROM monthly_reports
       WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])`,
      [scope.tenantId, scope.projectId, ids],
    );
    return 'deleted' as const;
  });
}