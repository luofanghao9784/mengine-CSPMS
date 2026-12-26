import { documentFormatting, type Formatting } from './formatting.ts';
/**
 * F-56 每日记录公共尾部：工作联系单 / 通知单仓储。
 *
 * 每条每日记录最多一张联系单与一张通知单，随记录在同一事务内写入。
 * 所有查询同时带 `tenant_id` 与 `project_id` 条件，跨项目、跨公司一律查不到。
 * 审批状态本任务只写 `pending`；F-59 的总监即时审批再改为 approved / rejected。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import {
  listRecordAttachmentImages,
  type RecordAttachmentSummary,
} from './record-attachments.ts';

export const NOTICE_CONTACT_FORM_KINDS = ['contact_form', 'notice'] as const;
export type NoticeContactFormKind = (typeof NOTICE_CONTACT_FORM_KINDS)[number];
export const NOTICE_CONTACT_FORM_APPROVAL_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type NoticeContactFormApprovalStatus =
  (typeof NOTICE_CONTACT_FORM_APPROVAL_STATUSES)[number];

export interface NoticeContactFormValues {
  readonly formatting?: Formatting;
  readonly processingTime: string;
  readonly recipient: string | null;
  readonly cc: string | null;
  readonly reason: string;
  readonly content: string | null;
  readonly archive: boolean;
  readonly isQuality: boolean;
  readonly isSafety: boolean;
}

export interface NoticeContactFormRecord extends NoticeContactFormValues {
  readonly id: string;
  readonly approvalStatus: NoticeContactFormApprovalStatus;
  /** F-64：已保存图片，按上传时间升序。 */
  readonly images: readonly RecordAttachmentSummary[];
}

/** 新增/修改时携带的单据；`imageIds` 缺省表示不动图片。 */
export interface NoticeContactFormWriteInput extends NoticeContactFormValues {
  readonly imageIds?: readonly string[];
}

/** 每日记录详情里的公共尾部；没有单据时为 null。 */
export interface NoticeContactForms {
  readonly contactForm: NoticeContactFormRecord | null;
  readonly notice: NoticeContactFormRecord | null;
}

/** 新增/修改记录时携带的单据；字段缺省表示不处理该单据。 */
export interface NoticeContactFormWriteInputs {
  readonly contactForm?: NoticeContactFormWriteInput | null;
  readonly notice?: NoticeContactFormWriteInput | null;
}

interface NoticeContactFormRow {
  readonly formatting?: Formatting;
  id: string;
  kind: NoticeContactFormKind;
  processing_time: string | null;
  recipient: string | null;
  cc: string | null;
  reason: string | null;
  content: string | null;
  archive: boolean;
  is_quality: boolean;
  is_safety: boolean;
  approval_status: NoticeContactFormApprovalStatus;
}

interface LockedNoticeContactFormRow {
  id: string;
  kind: NoticeContactFormKind;
  approval_status: NoticeContactFormApprovalStatus;
}

const FORM_SELECT = `SELECT id, kind, formatting, processing_time, recipient, cc, reason, content,
                            archive, is_quality, is_safety, approval_status
                     FROM notice_contact_forms
                     WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2 AND daily_record_id = $3
                     ORDER BY kind`;

function toNoticeContactFormRecord(
  row: NoticeContactFormRow,
  images: readonly RecordAttachmentSummary[],
): NoticeContactFormRecord {
  return {
    id: row.id,
    ...(row.formatting ? { formatting: row.formatting } : {}),
    approvalStatus: row.approval_status,
    // 选「是」时后端已保证有处理时间与事由；历史脏数据按空串兜底，避免列表渲染报错。
    processingTime: row.processing_time ?? '',
    recipient: row.recipient,
    cc: row.cc,
    reason: row.reason ?? '',
    content: row.content,
    archive: row.archive,
    isQuality: row.is_quality,
    isSafety: row.is_safety,
    images,
  };
}

function emptyForms(): { contactForm: NoticeContactFormRecord | null; notice: NoticeContactFormRecord | null } {
  return { contactForm: null, notice: null };
}

/** 读取某条每日记录的公共尾部；跨项目、跨公司返回 null（调用方按记录不存在处理）。 */
export async function findNoticeContactForms(
  db: Db,
  scope: ProjectScope,
  recordId: string,
): Promise<NoticeContactForms> {
  const result = await db.query<NoticeContactFormRow>(FORM_SELECT, [
    scope.tenantId,
    scope.projectId,
    recordId,
  ]);
  const imagesByForm = await listRecordAttachmentImages(
    db,
    scope,
    result.rows.map((row) => row.id),
  );
  let forms = emptyForms();
  for (const row of result.rows) {
    const form = toNoticeContactFormRecord(row, imagesByForm.get(row.id) ?? []);
    if (row.kind === 'contact_form') forms = { ...forms, contactForm: form };
    else forms = { ...forms, notice: form };
  }
  return forms;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && (error as { code?: unknown }).code === '23505'
  );
}

/** 空串按「未填写」落库，避免把无意义的空白存成值。 */
function nullableText(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function inputForKind(
  inputs: NoticeContactFormWriteInputs,
  kind: NoticeContactFormKind,
): NoticeContactFormWriteInput | null | undefined {
  return kind === 'contact_form' ? inputs.contactForm : inputs.notice;
}

function imageSlotForKind(kind: NoticeContactFormKind): string {
  return kind === 'contact_form' ? 'contact_form_image' : 'notice_image';
}

interface LockedAttachmentRow {
  id: string;
  slot: string;
  claimed_at: Date | null;
  uploaded_by_user_id: string;
  daily_record_id: string | null;
  notice_contact_form_id: string | null;
}

/**
 * 把单据图片同步为 `imageIds` 表示的那一组：
 * - 只允许本人暂存行，或已经属于这张单据的行；
 * - 槽位必须与单据类型一致；
 * - 新行转正，不在列表里的旧行删除（物理文件交给孤儿清理）。
 * 任一 id 不合法整笔抛错，由外层事务回滚。
 */
async function syncNoticeFormImages(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  formId: string,
  kind: NoticeContactFormKind,
  actorUserId: string,
  imageIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(imageIds)];
  if (uniqueIds.length === 0) {
    await db.query(
      `DELETE FROM record_attachments
       WHERE tenant_id = $1 AND project_id = $2 AND notice_contact_form_id = $3`,
      [scope.tenantId, scope.projectId, formId],
    );
    return;
  }

  const rows = await db.query<LockedAttachmentRow>(
    `SELECT id, slot, claimed_at, uploaded_by_user_id, daily_record_id, notice_contact_form_id
     FROM record_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])
     FOR UPDATE`,
    [scope.tenantId, scope.projectId, uniqueIds],
  );
  if (rows.rows.length !== uniqueIds.length) {
    throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, '图片不存在或不属于本项目');
  }
  const expectedSlot = imageSlotForKind(kind);
  for (const row of rows.rows) {
    if (row.slot !== expectedSlot) {
      throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, '图片来源与单据类型不符');
    }
    const stagedOwn = row.claimed_at === null && row.uploaded_by_user_id === actorUserId;
    const belongsToForm = row.claimed_at !== null
      && row.notice_contact_form_id === formId
      && row.daily_record_id === recordId;
    if (!stagedOwn && !belongsToForm) {
      throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, '图片不可用于这张单据');
    }
  }

  await db.query(
    `UPDATE record_attachments
     SET claimed_at = NOW(), daily_record_id = $3, notice_contact_form_id = $4
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($5::uuid[])
       AND claimed_at IS NULL`,
    [scope.tenantId, scope.projectId, recordId, formId, uniqueIds],
  );
  await db.query(
    `DELETE FROM record_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND notice_contact_form_id = $3
       AND NOT (id = ANY($4::uuid[]))`,
    [scope.tenantId, scope.projectId, formId, uniqueIds],
  );
}

/**
 * 在记录的同一事务内写入单据：有则更新、传 null 则删除、没有则插入。
 * 已审批（approved/rejected）的单据不允许改或删，统一返回 NOTICE_ALREADY_DECIDED。
 * F-64：`imageIds` 缺省不动图片；对象里的图片在同一事务里转正/删除。
 */
export async function saveNoticeContactForms(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  actorUserId: string,
  inputs: NoticeContactFormWriteInputs,
): Promise<void> {
  const requested = NOTICE_CONTACT_FORM_KINDS.filter(
    (kind) => inputForKind(inputs, kind) !== undefined,
  );
  if (requested.length === 0) return;

  const locked = await db.query<LockedNoticeContactFormRow>(
    `SELECT id, kind, approval_status
     FROM notice_contact_forms
     WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = $3
       AND kind = ANY($4::text[])
     FOR UPDATE`,
    [scope.tenantId, scope.projectId, recordId, requested],
  );
  for (const row of locked.rows) {
    if (row.approval_status !== 'pending') {
      throw new DataError(
        DATA_ERROR_CODES.noticeAlreadyDecided,
        '单据已审批，不能修改或删除',
      );
    }
  }

  for (const kind of requested) {
    const value = inputForKind(inputs, kind);
    if (value === undefined) continue;
    if (value === null) {
      // 单据删除时，图片行随 notice_contact_form_id 外键级联删除。
      await db.query(
        `DELETE FROM notice_contact_forms
         WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = $3 AND kind = $4`,
        [scope.tenantId, scope.projectId, recordId, kind],
      );
      continue;
    }

    const params = [
      scope.tenantId,
      scope.projectId,
      recordId,
      kind,
      value.processingTime,
      nullableText(value.recipient),
      nullableText(value.cc),
      value.reason.trim(),
      nullableText(value.content),
      value.archive,
      value.isQuality,
      value.isSafety,
      kind === 'notice' ? documentFormatting(value.formatting, { reason: value.reason, content: value.content }) : null,
    ];
    const updated = await db.query<{ id: string }>(
      `UPDATE notice_contact_forms
       SET processing_time = $5,
           recipient = $6,
           cc = $7,
           reason = $8,
           content = $9,
           archive = $10,
           is_quality = $11,
           is_safety = $12, formatting = $13::jsonb
       WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = $3 AND kind = $4
       RETURNING id`,
      params,
    );
    let formId = updated.rows[0]?.id;
    if (formId === undefined) {
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO notice_contact_forms
           (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc,
            reason, content, archive, is_quality, is_safety, formatting, created_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14)
         RETURNING id`,
        [...params, actorUserId],
      ).catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new DataError(
            DATA_ERROR_CODES.noticeConflict,
            '单据已被并发修改，请刷新后重试',
          );
        }
        throw error;
      });
      formId = inserted.rows[0]?.id;
      if (formId === undefined) {
        throw new DataError(DATA_ERROR_CODES.noticeConflict, '单据写入失败，请重试');
      }
    }

    if (value.imageIds !== undefined) {
      await syncNoticeFormImages(
        db,
        scope,
        recordId,
        formId,
        kind,
        actorUserId,
        value.imageIds,
      );
    }
  }
}

/** 本项目参建单位名称（主管部门 / 建设单位 / 施工单位），供发文对象与抄送单位建议。 */
export async function listProjectUnitNames(
  db: Db,
  scope: ProjectScope,
): Promise<readonly string[]> {
  const result = await db.query<{ name: string }>(
    `SELECT DISTINCT p.name
     FROM project_parties pp
     INNER JOIN parties p ON p.tenant_id = pp.tenant_id AND p.id = pp.party_id
     WHERE pp.tenant_id = $1 AND pp.project_id = $2
       AND p.is_active AND p.deleted_at IS NULL
     ORDER BY p.name`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map((row) => row.name);
}