/**
 * F-64 每日记录单据图片（工作联系单 / 通知单）暂存与转正。
 *
 * 上传先写 `record_attachments` 的暂存行（claimed_at IS NULL），保存记录时在
 * `saveNoticeContactForms` 所在事务里转正：填 claimed_at、daily_record_id、
 * notice_contact_form_id；去掉的图片行随单据 DELETE。物理文件由
 * `event:cleanup-attachments`（已保存后删除的孤儿）与 `record:cleanup-uploads`
 * （超过 24 小时的暂存）清理。
 *
 * 所有用户访问函数同时带 `tenant_id` 与 `project_id`，跨项目、跨公司一律查不到。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';

/** 本任务只开放两张单据的图片槽位。 */
export const RECORD_ATTACHMENT_SLOTS = ['contact_form_image', 'notice_image'] as const;

export type RecordAttachmentSlot = (typeof RECORD_ATTACHMENT_SLOTS)[number];

/** 我方口径：单据图片最多 9 张（立达不限张数）。 */
export const RECORD_ATTACHMENT_MAX_IMAGES = 9;

/** 暂存超过 24 小时未转正即视为孤儿（我方口径，同 F-52）。 */
export const RECORD_ATTACHMENT_STAGING_TTL_HOURS = 24;

export const RECORD_ATTACHMENT_ERROR_CODES = {
  notFound: 'RECORD_ATTACHMENT_NOT_FOUND',
  invalid: 'RECORD_ATTACHMENT_INVALID',
  limitExceeded: 'RECORD_ATTACHMENT_LIMIT_EXCEEDED',
  conflict: 'RECORD_ATTACHMENT_CONFLICT',
} as const;

export type RecordAttachmentErrorCode =
  (typeof RECORD_ATTACHMENT_ERROR_CODES)[keyof typeof RECORD_ATTACHMENT_ERROR_CODES];

export class RecordAttachmentError extends Error {
  readonly code: RecordAttachmentErrorCode;

  constructor(code: RecordAttachmentErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RecordAttachmentError';
    this.code = code;
  }
}

/** 详情/缩略图墙用的图片信息；createdAt 按上传时间升序。 */
export interface RecordAttachmentSummary {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly createdAt: Date;
}

export interface RecordAttachmentRecord extends RecordAttachmentSummary {
  readonly tenantId: string;
  readonly projectId: string;
  readonly dailyRecordId: string | null;
  readonly noticeContactFormId: string | null;
  readonly slot: string;
  readonly storageKey: string;
  readonly sha256: string;
  readonly mimeType: string;
  readonly uploadedByUserId: string;
  readonly claimedAt: Date | null;
}

export interface CreateRecordAttachmentInput {
  readonly slot: RecordAttachmentSlot;
  readonly fileName: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mimeType: string;
  readonly uploadedByUserId: string;
}

interface AttachmentRow {
  id: string;
  tenant_id: string;
  project_id: string;
  daily_record_id: string | null;
  notice_contact_form_id: string | null;
  slot: string;
  file_name: string;
  storage_key: string;
  size_bytes: string;
  sha256: string;
  mime_type: string;
  uploaded_by_user_id: string;
  created_at: Date;
  claimed_at: Date | null;
}

const ATTACHMENT_SELECT = `SELECT id, tenant_id, project_id, daily_record_id, notice_contact_form_id,
                                   slot, file_name, storage_key, size_bytes, sha256, mime_type,
                                   uploaded_by_user_id, created_at, claimed_at
                            FROM record_attachments`;

function toSummary(row: AttachmentRow): RecordAttachmentSummary {
  return {
    id: row.id,
    fileName: row.file_name,
    sizeBytes: Number(row.size_bytes),
    createdAt: row.created_at,
  };
}

function toRecord(row: AttachmentRow): RecordAttachmentRecord {
  return {
    ...toSummary(row),
    tenantId: row.tenant_id,
    projectId: row.project_id,
    dailyRecordId: row.daily_record_id,
    noticeContactFormId: row.notice_contact_form_id,
    slot: row.slot,
    storageKey: row.storage_key,
    sha256: row.sha256,
    mimeType: row.mime_type,
    uploadedByUserId: row.uploaded_by_user_id,
    claimedAt: row.claimed_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === '23505'
  );
}

/** 新建暂存行；存储键由服务端随机生成，冲突也按明确错误码返回，不落成 500。 */
export async function createRecordAttachment(
  db: Db,
  scope: ProjectScope,
  input: CreateRecordAttachmentInput,
): Promise<RecordAttachmentSummary> {
  try {
    const inserted = await db.query<AttachmentRow>(
      `INSERT INTO record_attachments
         (tenant_id, project_id, slot, file_name, storage_key, size_bytes, sha256,
          mime_type, uploaded_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, tenant_id, project_id, daily_record_id, notice_contact_form_id,
                 slot, file_name, storage_key, size_bytes, sha256, mime_type,
                 uploaded_by_user_id, created_at, claimed_at`,
      [
        scope.tenantId,
        scope.projectId,
        input.slot,
        input.fileName,
        input.storageKey,
        input.sizeBytes,
        input.sha256,
        input.mimeType,
        input.uploadedByUserId,
      ],
    );
    const row = inserted.rows[0];
    if (row === undefined) {
      throw new RecordAttachmentError(RECORD_ATTACHMENT_ERROR_CODES.notFound, '记录图片不存在');
    }
    return toSummary(row);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new RecordAttachmentError(
        RECORD_ATTACHMENT_ERROR_CODES.conflict,
        '图片存储冲突，请重试',
        { cause: error },
      );
    }
    throw error;
  }
}

/** 存储文件落盘失败时回收刚写入的库行（同 F-63 的 discard 口径）。 */
export async function discardRecordAttachmentRecord(
  db: Db,
  scope: ProjectScope,
  attachmentId: string,
): Promise<void> {
  await db.query(
    `DELETE FROM record_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, attachmentId],
  );
}

/**
 * 删除本人仍在暂存的图片；先删库行，物理文件由调用方在提交后删除。
 * 已保存行、他人暂存行一律按不存在处理（不泄露存在性）。
 */
export async function deleteStagedRecordAttachment(
  db: Db,
  scope: ProjectScope,
  attachmentId: string,
  actorUserId: string,
): Promise<{ readonly storageKey: string }> {
  const deleted = await db.query<{ storage_key: string }>(
    `DELETE FROM record_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       AND claimed_at IS NULL AND uploaded_by_user_id = $4
     RETURNING storage_key`,
    [scope.tenantId, scope.projectId, attachmentId, actorUserId],
  );
  const row = deleted.rows[0];
  if (row === undefined) {
    throw new RecordAttachmentError(RECORD_ATTACHMENT_ERROR_CODES.notFound, '记录图片不存在');
  }
  return { storageKey: row.storage_key };
}

/** 下载/预览用：必须属于本租户、本项目（可见性由路由再按所属记录判断）。 */
export async function findRecordAttachmentById(
  db: Db,
  scope: ProjectScope,
  attachmentId: string,
): Promise<RecordAttachmentRecord | null> {
  const result = await db.query<AttachmentRow>(
    `${ATTACHMENT_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, attachmentId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toRecord(row);
}

/** 详情里按单据批量取已转正图片，避免逐条查询；只返回 claimed_at 非空的行。 */
export async function listRecordAttachmentImages(
  db: Db,
  scope: ProjectScope,
  noticeContactFormIds: readonly string[],
): Promise<ReadonlyMap<string, readonly RecordAttachmentSummary[]>> {
  const grouped = new Map<string, RecordAttachmentSummary[]>();
  if (noticeContactFormIds.length === 0) return grouped;
  const result = await db.query<AttachmentRow>(
    `${ATTACHMENT_SELECT}
     WHERE tenant_id = $1 AND project_id = $2
       AND notice_contact_form_id = ANY($3::uuid[])
       AND claimed_at IS NOT NULL
     ORDER BY created_at ASC, id ASC`,
    [scope.tenantId, scope.projectId, noticeContactFormIds],
  );
  for (const row of result.rows) {
    const formId = row.notice_contact_form_id;
    if (formId === null) continue;
    const item = toSummary(row);
    const existing = grouped.get(formId);
    if (existing === undefined) grouped.set(formId, [item]);
    else existing.push(item);
  }
  return grouped;
}

/** 运维命令清理全部租户/项目的范围；不是用户访问范围，不能从请求构造。 */
export const RECORD_ATTACHMENT_CLEANUP_SCOPE = Object.freeze({ kind: 'all-tenants' as const });

export type RecordAttachmentCleanupScope = typeof RECORD_ATTACHMENT_CLEANUP_SCOPE;

/**
 * 取出并删除超过 24 小时仍未转正的暂存行，返回 storage_key 供调用方删文件。
 * 先提交库行再删文件，只用于运维命令。
 */
export async function takeAllExpiredRecordAttachments(
  db: Db,
  scope: RecordAttachmentCleanupScope,
): Promise<readonly string[]> {
  if (scope.kind !== 'all-tenants') {
    throw new Error('记录图片清理范围不合法');
  }
  return db.transaction(async (tx) => {
    const deleted = await tx.query<{ storage_key: string }>(
      `DELETE FROM record_attachments
       WHERE claimed_at IS NULL
         AND created_at < NOW() - ($1::int * INTERVAL '1 hour')
       RETURNING storage_key`,
      [RECORD_ATTACHMENT_STAGING_TTL_HOURS],
    );
    return deleted.rows.map((row) => row.storage_key);
  });
}