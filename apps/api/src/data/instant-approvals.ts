import type { Formatting } from './formatting.ts';
/**
 * F-59 总监审批「通知单-即时审批」仓储。
 *
 * 一次列出本项目全部待审批单据（非暂存记录上的通知单/联系单）。
 * 决策在同一个事务内改单据状态、写审批日志；通过时再生成一条事件提醒。
 * 所有查询同时带 `tenant_id` 与 `project_id` 条件，跨项目、跨公司一律查不到。
 */

import { randomUUID } from 'node:crypto';

import type { ProjectScope } from '../permissions/scope.ts';
import { noticeDocuments } from './notice-documents.ts';
import type { DocumentSettings } from './approval-documents.ts';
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
  readonly recordId: string;
  readonly formatting?: Formatting;
  readonly id: string;
  readonly kind: NoticeContactFormKind;
  readonly projectName: string;
  readonly reason: string | null;
  readonly recipient: string | null;
  readonly content: string | null;
  readonly createdAt: Date;
  readonly createdByName: string | null;
}

interface InstantApprovalRow {
  daily_record_id: string;
  readonly formatting?: Formatting;
  id: string;
  kind: NoticeContactFormKind;
  project_name: string;
  reason: string | null;
  recipient: string | null;
  content: string | null;
  created_at: Date;
  created_by_name: string | null;
}

/** 小程序审批队列只取待作废记录摘要，不加载更正历史和原始附件。 */
export async function listPendingRecordVoids(db: Db, scope: ProjectScope) {
  const result = await db.query(
    `SELECT c.id, c.record_id AS "recordId", c.previous->>'title' AS title,
            c.previous->>'recordDate' AS "recordDate", c.reason, u.display_name AS applicant
     FROM payment_changes c
     JOIN users u ON u.id = c.requested_by
     WHERE c.tenant_id = $1 AND c.project_id = $2 AND c.record_id IS NOT NULL
       AND c.kind = 'void' AND c.status = 'pending'
     ORDER BY c.requested_at, c.id`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows;
}

/** 待即时审批单据：按单据创建时间正序，暂存记录上的单据不出现。 */
export async function listInstantApprovals(
  db: Db,
  scope: ProjectScope,
): Promise<readonly InstantApprovalItem[]> {
  const result = await db.query<InstantApprovalRow>(
    `SELECT f.id, f.daily_record_id, f.kind, p.name AS project_name, f.formatting, f.reason, f.recipient, f.content,
            f.created_at, author.display_name AS created_by_name
     FROM notice_contact_forms f
     LEFT JOIN users author ON author.id = f.created_by_user_id
     INNER JOIN daily_records d
       ON d.tenant_id = f.tenant_id AND d.project_id = f.project_id
      AND d.id = f.daily_record_id
     INNER JOIN projects p ON p.tenant_id = f.tenant_id AND p.id = f.project_id
     WHERE f.tenant_id = $1 AND f.project_id = $2
       AND f.approval_status = 'pending'
       AND d.status NOT IN ('draft','voided')
     ORDER BY f.created_at ASC, f.id ASC`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    recordId: row.daily_record_id,
    ...(row.formatting ? { formatting: row.formatting } : {}),
    kind: row.kind,
    projectName: row.project_name,
    reason: row.reason,
    recipient: row.recipient,
    content: row.content,
    createdAt: row.created_at,
    createdByName: row.created_by_name,
  }));
}

export type InstantApprovalDecision = 'approved' | 'rejected';

export interface DecideInstantApprovalInput extends DocumentSettings {
  readonly expectedUpdatedAt?: string;
  readonly id: string;
  readonly decision: InstantApprovalDecision;
}

export interface DecideInstantApprovalResult {
  readonly id: string;
  readonly decision: InstantApprovalDecision;
  readonly eventId: string | null;
}

interface LockedFormRow {
  record_version: Date;
  hazard_id: string | null;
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
      `SELECT f.id, d.updated_at AS record_version, f.kind, f.approval_status, f.reason, f.is_quality, f.is_safety,
              CASE WHEN d.sub_type='hazard' THEN d.content->>'hazardId' END AS hazard_id,
              f.created_at, p.name AS project_name
       FROM notice_contact_forms f
       INNER JOIN daily_records d
         ON d.tenant_id = f.tenant_id AND d.project_id = f.project_id
        AND d.id = f.daily_record_id
       INNER JOIN projects p ON p.tenant_id = f.tenant_id AND p.id = f.project_id
       WHERE f.tenant_id = $1 AND f.project_id = $2 AND f.id = $3
         AND d.status NOT IN ('draft','voided')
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
    if (input.expectedUpdatedAt && form.record_version.getTime() !== Date.parse(input.expectedUpdatedAt)) {
      throw new InstantApprovalError(INSTANT_APPROVAL_ERROR_CODES.alreadyDecided, '关联记录已更新，请重新核对单据');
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

    const { snapshot, documents } = await noticeDocuments(tx, scope, form.id, input, input.decision === 'approved');
    const batchId = input.decision === 'approved' ? randomUUID() : null;
    await tx.query(
      `INSERT INTO approval_logs
         (tenant_id, project_id, target_type, target_id, decision, reason,
          decided_by_user_id, batch_id, summary_snapshot, content_snapshot, archive_ids)
       VALUES ($1, $2, 'notice_contact_form', $3, $4, NULL, $5, $6, $7, $8::jsonb, $9::uuid[])`,
      [scope.tenantId, scope.projectId, input.id, input.decision, input.actorUserId, batchId, form.reason,
        JSON.stringify(snapshot), documents],
    );

    if (input.decision === 'rejected') {
      return { id: input.id, decision: input.decision, eventId: null };
    }

    let eventId: string | null;
    try {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO project_events
           (tenant_id, project_id, source_type, source_id, name, content,
            is_quality, is_safety, status, submitted_at, due_at, hazard_id)
         VALUES (
           $1, $2, $3, $4,
           $5 || ' ' || to_char(NOW() AT TIME ZONE 'Asia/Shanghai', 'YYYY.MM.DD'),
           $6, $7, $8, 0, $9, NOW(), $10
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
          form.hazard_id,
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
