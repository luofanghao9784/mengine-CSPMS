/**
 * F-59 总监审批「通知单-即时审批」仓储。
 *
 * 一次列出本项目全部待审批单据（非暂存记录上的通知单/联系单）。
 * 决策在同一个事务内改单据状态、写审批日志；通过时再生成一条事件提醒。
 * 所有查询同时带 `tenant_id` 与 `project_id` 条件，跨项目、跨公司一律查不到。
 */

import { randomUUID } from 'node:crypto';

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import type { NoticeContactFormKind } from './notice-contact-forms.ts';
import type { ProjectStatus } from './types.ts';

export const INSTANT_APPROVAL_ERROR_CODES = {
  targetNotFound: 'INSTANT_APPROVAL_TARGET_NOT_FOUND',
  alreadyDecided: 'INSTANT_APPROVAL_ALREADY_DECIDED',
  projectNotFound: 'INSTANT_APPROVAL_PROJECT_NOT_FOUND',
  projectNotWritable: 'INSTANT_APPROVAL_PROJECT_NOT_WRITABLE',
} as const;

export type InstantApprovalErrorCode =
  (typeof INSTANT_APPROVAL_ERROR_CODES)[keyof typeof INSTANT_APPROVAL_ERROR_CODES];

export class InstantApprovalError extends Error {
  readonly code: InstantApprovalErrorCode;

  constructor(code: InstantApprovalErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'InstantApprovalError';
    this.code = code;
  }
}

const WRITABLE_PROJECT_STATUSES: ReadonlySet<ProjectStatus> = new Set([
  'in_progress',
  'closing',
]);

export interface InstantApprovalItem {
  readonly id: string;
  readonly kind: NoticeContactFormKind;
  readonly projectName: string;
  readonly reason: string | null;
  readonly recipient: string | null;
  readonly content: string | null;
  readonly createdAt: Date;
}

interface InstantApprovalRow {
  id: string;
  kind: NoticeContactFormKind;
  project_name: string;
  reason: string | null;
  recipient: string | null;
  content: string | null;
  created_at: Date;
}

/** 待即时审批单据：按单据创建时间正序，暂存记录上的单据不出现。 */
export async function listInstantApprovals(
  db: Db,
  scope: ProjectScope,
): Promise<readonly InstantApprovalItem[]> {
  const result = await db.query<InstantApprovalRow>(
    `SELECT f.id, f.kind, p.name AS project_name, f.reason, f.recipient, f.content,
            f.created_at
     FROM notice_contact_forms f
     INNER JOIN daily_records d
       ON d.tenant_id = f.tenant_id AND d.project_id = f.project_id
      AND d.id = f.daily_record_id
     INNER JOIN projects p ON p.tenant_id = f.tenant_id AND p.id = f.project_id
     WHERE f.tenant_id = $1 AND f.project_id = $2
       AND f.approval_status = 'pending'
       AND d.status <> 'draft'
     ORDER BY f.created_at ASC, f.id ASC`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    projectName: row.project_name,
    reason: row.reason,
    recipient: row.recipient,
    content: row.content,
    createdAt: row.created_at,
  }));
}

export type InstantApprovalDecision = 'approved' | 'rejected';

export interface DecideInstantApprovalInput {
  readonly id: string;
  readonly decision: InstantApprovalDecision;
  readonly actorUserId: string;
}

export interface DecideInstantApprovalResult {
  readonly id: string;
  readonly decision: InstantApprovalDecision;
  readonly eventId: string | null;
}

interface LockedFormRow {
  id: string;
  kind: NoticeContactFormKind;
  approval_status: string;
  reason: string | null;
  is_quality: boolean;
  is_safety: boolean;
  project_name: string;
  created_at: Date;
}

function eventNamePrefix(kind: NoticeContactFormKind): string {
  return kind === 'notice' ? '通知单' : '联系单';
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && (error as { code?: unknown }).code === '23505'
  );
}

/**
 * 即时审批：只允许从 pending 决定，否则 409（路由映射为 NOTICE_ALREADY_DECIDED）。
 * 通过时事件名称按审批日（Asia/Shanghai）生成，内容取单据事由，类别取单据勾选。
 */
export async function decideInstantApproval(
  db: Db,
  scope: ProjectScope,
  input: DecideInstantApprovalInput,
): Promise<DecideInstantApprovalResult> {
  return db.transaction(async (tx) => {
    const project = await tx.query<{ status: ProjectStatus }>(
      `SELECT status FROM projects
       WHERE tenant_id = $1 AND id = $2
       FOR UPDATE`,
      [scope.tenantId, scope.projectId],
    );
    const projectRow = project.rows[0];
    if (projectRow === undefined) {
      throw new InstantApprovalError(
        INSTANT_APPROVAL_ERROR_CODES.projectNotFound,
        '项目不存在',
      );
    }
    if (!WRITABLE_PROJECT_STATUSES.has(projectRow.status)) {
      throw new InstantApprovalError(
        INSTANT_APPROVAL_ERROR_CODES.projectNotWritable,
        '当前项目状态不允许审批',
      );
    }

    const locked = await tx.query<LockedFormRow>(
      `SELECT f.id, f.kind, f.approval_status, f.reason, f.is_quality, f.is_safety,
              f.created_at, p.name AS project_name
       FROM notice_contact_forms f
       INNER JOIN daily_records d
         ON d.tenant_id = f.tenant_id AND d.project_id = f.project_id
        AND d.id = f.daily_record_id
       INNER JOIN projects p ON p.tenant_id = f.tenant_id AND p.id = f.project_id
       WHERE f.tenant_id = $1 AND f.project_id = $2 AND f.id = $3
         AND d.status <> 'draft'
       FOR UPDATE OF f`,
      [scope.tenantId, scope.projectId, input.id],
    );
    const form = locked.rows[0];
    if (form === undefined) {
      throw new InstantApprovalError(
        INSTANT_APPROVAL_ERROR_CODES.targetNotFound,
        '待审批单据不存在',
      );
    }
    if (form.approval_status !== 'pending') {
      throw new InstantApprovalError(
        INSTANT_APPROVAL_ERROR_CODES.alreadyDecided,
        '单据已审批，请刷新后重试',
      );
    }

    await tx.query(
      `UPDATE notice_contact_forms
       SET approval_status = $4
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
      [scope.tenantId, scope.projectId, input.id, input.decision],
    );

    const batchId = input.decision === 'approved' ? randomUUID() : null;
    await tx.query(
      `INSERT INTO approval_logs
         (tenant_id, project_id, target_type, target_id, decision, reason,
          decided_by_user_id, batch_id)
       VALUES ($1, $2, 'notice_contact_form', $3, $4, NULL, $5, $6)`,
      [scope.tenantId, scope.projectId, input.id, input.decision, input.actorUserId, batchId],
    );

    if (input.decision === 'rejected') {
      return { id: input.id, decision: input.decision, eventId: null };
    }

    let eventId: string | null;
    try {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO project_events
           (tenant_id, project_id, source_type, source_id, name, content,
            is_quality, is_safety, status, submitted_at, due_at)
         VALUES (
           $1, $2, $3, $4,
           $5 || ' ' || to_char(NOW() AT TIME ZONE 'Asia/Shanghai', 'YYYY.MM.DD'),
           $6, $7, $8, 0, $9, NOW()
         )
         RETURNING id`,
        [
          scope.tenantId,
          scope.projectId,
          form.kind,
          form.id,
          eventNamePrefix(form.kind),
          form.reason,
          form.is_quality,
          form.is_safety,
          form.created_at,
        ],
      );
      eventId = inserted.rows[0]?.id ?? null;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new InstantApprovalError(
          INSTANT_APPROVAL_ERROR_CODES.alreadyDecided,
          '单据已生成事件，请刷新后重试',
          { cause: error },
        );
      }
      throw error;
    }

    return { id: input.id, decision: input.decision, eventId };
  });
}