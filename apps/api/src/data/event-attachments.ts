/**
 * F-63 事件提醒附件仓储（回复文件 / 图片）。
 *
 * 附件直接挂在事件上：上传成功即可见，不写资料归档 document_files。
 * 回复文件最多 3 个、图片最多 9 张（立达口径）。数量上限在事务里锁事件行后
 * 再计数，并发上传也不会超过上限。所有查询同时带 `tenant_id` 与 `project_id`，
 * 跨项目、跨公司一律查不到。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { lockOpenProject } from './rectifications.ts';

export const EVENT_ATTACHMENT_KINDS = ['reply_file', 'image'] as const;

export type EventAttachmentKind = (typeof EVENT_ATTACHMENT_KINDS)[number];

/** 立达口径：回复文件最多 3 个、图片最多 9 张。 */
export const EVENT_ATTACHMENT_LIMITS: Readonly<Record<EventAttachmentKind, number>> = {
  reply_file: 3,
  image: 9,
};

export const EVENT_ATTACHMENT_ERROR_CODES = {
  eventNotFound: 'EVENT_NOT_FOUND',
  eventCompleted: 'EVENT_ALREADY_COMPLETED',
  limitExceeded: 'EVENT_ATTACHMENT_LIMIT_EXCEEDED',
  notFound: 'EVENT_ATTACHMENT_NOT_FOUND',
  conflict: 'EVENT_ATTACHMENT_CONFLICT',
} as const;

export type EventAttachmentErrorCode =
  (typeof EVENT_ATTACHMENT_ERROR_CODES)[keyof typeof EVENT_ATTACHMENT_ERROR_CODES];

export class EventAttachmentError extends Error {
  readonly code: EventAttachmentErrorCode;

  constructor(code: EventAttachmentErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'EventAttachmentError';
    this.code = code;
  }
}

export interface EventReplyFileItem {
  readonly id: string;
  readonly fileName: string;
}

export interface EventImageItem {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly uploadedAt: Date;
}

export interface EventAttachmentDetail {
  readonly id: string;
  readonly kind: EventAttachmentKind;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly uploadedAt: Date;
}

interface AttachmentRow {
  id: string;
  event_id: string;
  kind: EventAttachmentKind;
  file_name: string;
  size_bytes: string;
  mime_type: string;
  created_at: Date;
}

interface AttachmentFileRow {
  id: string;
  tenant_id: string;
  project_id: string;
  event_id: string;
  kind: EventAttachmentKind;
  file_name: string;
  storage_key: string;
  size_bytes: string;
  sha256: string;
  mime_type: string;
  created_at: Date;
}

/** 立达口径：1 已完成；只有已完成事件禁止再上传或删除附件。 */
const COMPLETED_EVENT_STATUS = 1;

function toAttachmentDetail(row: AttachmentRow): EventAttachmentDetail {
  return {
    id: row.id,
    kind: row.kind,
    fileName: row.file_name,
    sizeBytes: Number(row.size_bytes),
    mimeType: row.mime_type,
    uploadedAt: row.created_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

interface LockedEventRow {
  status: number;
  contractor_id: string | null;
  source_type: string;
  hazard_id: string | null;
}

export async function lockEventForWrite(db: Db, scope: ProjectScope, eventId: string): Promise<void> {
  await lockOpenProject(db, scope);
  const result = await db.query<LockedEventRow>(
    `SELECT status, contractor_id, source_type, hazard_id FROM project_events
     WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2 AND id = $3
     FOR UPDATE`,
    [scope.tenantId, scope.projectId, eventId],
  );
  const event = result.rows[0];
  if (event === undefined) {
    throw new EventAttachmentError(EVENT_ATTACHMENT_ERROR_CODES.eventNotFound, '事件不存在');
  }
  if (event.status === COMPLETED_EVENT_STATUS) {
    throw new EventAttachmentError(
      EVENT_ATTACHMENT_ERROR_CODES.eventCompleted,
      '事件已完成，不能再上传或删除附件',
    );
  }
  if (event.source_type === 'notice' && event.hazard_id && !event.contractor_id) {
    throw new EventAttachmentError(
      EVENT_ATTACHMENT_ERROR_CODES.conflict,
      '危大工程通知单须先下发施工单位并收到回复',
    );
  }
  if (event.contractor_id) {
    // 与事件复查保持相同的加锁顺序，防止复查结束后继续修改本轮附件。
    const pending = await db.query<{ id: string }>(
      `SELECT id FROM rectification_replies
       WHERE tenant_id = $1 AND project_id = $2 AND event_id = $3 AND review_id IS NULL
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, eventId],
    );
    if (!pending.rows.length) {
      throw new EventAttachmentError(
        EVENT_ATTACHMENT_ERROR_CODES.conflict,
        '请等待施工单位回复后再上传或删除附件',
      );
    }
  }
}

export interface CreateEventAttachmentInput {
  readonly kind: EventAttachmentKind;
  readonly fileName: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mimeType: string;
  readonly uploadedByUserId: string;
}

/**
 * 新建附件：锁事件行 → 校验状态 → 计数 → 插入。
 * 存储文件由调用方先落临时文件、库行成功提交后再转正。
 */
export async function createEventAttachment(
  db: Db,
  scope: ProjectScope,
  eventId: string,
  input: CreateEventAttachmentInput,
): Promise<EventAttachmentDetail> {
  const limit = EVENT_ATTACHMENT_LIMITS[input.kind];
  try {
    return await db.transaction(async (tx) => {
      await lockEventForWrite(tx, scope, eventId);

      const counted = await tx.query<{ total: number }>(
        `SELECT count(*)::int AS total
         FROM project_event_attachments
         WHERE tenant_id = $1 AND project_id = $2 AND event_id = $3 AND kind = $4`,
        [scope.tenantId, scope.projectId, eventId, input.kind],
      );
      if ((counted.rows[0]?.total ?? 0) >= limit) {
        throw new EventAttachmentError(
          EVENT_ATTACHMENT_ERROR_CODES.limitExceeded,
          input.kind === 'reply_file' ? '回复文件最多 3 个' : '图片最多 9 张',
        );
      }

      const inserted = await tx.query<AttachmentRow>(
        `INSERT INTO project_event_attachments
           (tenant_id, project_id, event_id, kind, file_name, storage_key,
            size_bytes, sha256, mime_type, uploaded_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, event_id, kind, file_name, size_bytes, mime_type, created_at`,
        [
          scope.tenantId,
          scope.projectId,
          eventId,
          input.kind,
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
        throw new EventAttachmentError(EVENT_ATTACHMENT_ERROR_CODES.notFound, '事件附件不存在');
      }
      return toAttachmentDetail(row);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      // 存储键由服务端随机生成，冲突也按明确错误码返回，不落成 500。
      throw new EventAttachmentError(
        EVENT_ATTACHMENT_ERROR_CODES.conflict,
        '附件存储冲突，请重试',
        { cause: error },
      );
    }
    throw error;
  }
}

export interface DeletedEventAttachment {
  readonly storageKey: string;
}

/** 删除附件：已完成事件 409；先删库行，物理文件由调用方在提交后删除。 */
export async function deleteEventAttachment(
  db: Db,
  scope: ProjectScope,
  eventId: string,
  attachmentId: string,
): Promise<DeletedEventAttachment> {
  return db.transaction(async (tx) => {
    await lockEventForWrite(tx, scope, eventId);
    const deleted = await tx.query<{ storage_key: string }>(
      `DELETE FROM project_event_attachments
       WHERE tenant_id = $1 AND project_id = $2 AND event_id = $3 AND id = $4
       RETURNING storage_key`,
      [scope.tenantId, scope.projectId, eventId, attachmentId],
    );
    const row = deleted.rows[0];
    if (row === undefined) {
      throw new EventAttachmentError(EVENT_ATTACHMENT_ERROR_CODES.notFound, '事件附件不存在');
    }
    return { storageKey: row.storage_key };
  });
}

/**
 * 存储文件落盘失败时回收刚写入的库行（与资料归档的 discardArchiveFileRecord 同口径）。
 * 不做已完成状态校验：调用方已经确认过本次新建的附件。
 */
export async function discardEventAttachmentRecord(
  db: Db,
  scope: ProjectScope,
  attachmentId: string,
): Promise<void> {
  await db.query(
    `DELETE FROM project_event_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, attachmentId],
  );
}

export interface EventAttachmentRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly eventId: string;
  readonly kind: EventAttachmentKind;
  readonly fileName: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mimeType: string;
  readonly uploadedAt: Date;
}

function toEventAttachmentRecord(row: AttachmentFileRow): EventAttachmentRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    eventId: row.event_id,
    kind: row.kind,
    fileName: row.file_name,
    storageKey: row.storage_key,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    mimeType: row.mime_type,
    uploadedAt: row.created_at,
  };
}

/** 下载/预览用：附件必须属于本租户、本项目、本事件。 */
export async function findEventAttachmentById(
  db: Db,
  scope: ProjectScope,
  eventId: string,
  attachmentId: string,
): Promise<EventAttachmentRecord | null> {
  const result = await db.query<AttachmentFileRow>(
    `SELECT id, tenant_id, project_id, event_id, kind, file_name, storage_key,
            size_bytes, sha256, mime_type, created_at
     FROM project_event_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND event_id = $3 AND id = $4`,
    [scope.tenantId, scope.projectId, eventId, attachmentId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toEventAttachmentRecord(row);
}

/** 列表「回复文件」列：一次查出本页所有事件的回复文件名，避免逐行查询。 */
export async function listEventReplyFiles(
  db: Db,
  scope: ProjectScope,
  eventIds: readonly string[],
): Promise<ReadonlyMap<string, readonly EventReplyFileItem[]>> {
  const grouped = new Map<string, EventReplyFileItem[]>();
  if (eventIds.length === 0) return grouped;

  const result = await db.query<{ id: string; event_id: string; file_name: string }>(
    `SELECT id, event_id, file_name
     FROM project_event_attachments
     WHERE tenant_id = $1 AND project_id = $2
       AND event_id = ANY($3::uuid[])
       AND kind = 'reply_file'
     ORDER BY created_at ASC, id ASC`,
    [scope.tenantId, scope.projectId, eventIds],
  );
  for (const row of result.rows) {
    const item = { id: row.id, fileName: row.file_name };
    const existing = grouped.get(row.event_id);
    if (existing === undefined) grouped.set(row.event_id, [item]);
    else existing.push(item);
  }
  return grouped;
}

export interface EventAttachmentsOfEvent {
  readonly replyFiles: readonly EventReplyFileItem[];
  readonly images: readonly EventImageItem[];
}

/** 详情：回复文件与图片（图片带大小、上传时间）。 */
export async function listEventAttachmentsOfEvent(
  db: Db,
  scope: ProjectScope,
  eventId: string,
): Promise<EventAttachmentsOfEvent> {
  const result = await db.query<AttachmentRow>(
    `SELECT id, event_id, kind, file_name, size_bytes, mime_type, created_at
     FROM project_event_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND event_id = $3
     ORDER BY created_at ASC, id ASC`,
    [scope.tenantId, scope.projectId, eventId],
  );
  const replyFiles: EventReplyFileItem[] = [];
  const images: EventImageItem[] = [];
  for (const row of result.rows) {
    if (row.kind === 'reply_file') {
      replyFiles.push({ id: row.id, fileName: row.file_name });
    } else {
      images.push({
        id: row.id,
        fileName: row.file_name,
        sizeBytes: Number(row.size_bytes),
        mimeType: row.mime_type,
        uploadedAt: row.created_at,
      });
    }
  }
  return { replyFiles, images };
}

/**
 * 运维清理命令读取的已知存储键（全部租户/项目）。
 *
 * F-67：不再写死表名，改为从 `information_schema.columns` 找出当前 schema 下
 * 所有以 `storage_key` 结尾的列（`storage_key`、`signature_storage_key` 等），
 * 逐表逐列只读 `SELECT <列名>`。
 * 以后新增带文件的表或带前缀的存储键列无需再改这里，结构用例会验证都被覆盖。
 * 表名/列名取服务端 `quote_ident` 的结果再拼接，不接受外部输入；一张表都找不到时
 * 直接抛错中止清理，避免把全部文件误判成孤儿。
 */
export const STORAGE_CLEANUP_SCOPE = Object.freeze({ kind: 'all-tenants' as const });

export type StorageCleanupScope = typeof STORAGE_CLEANUP_SCOPE;

export async function listKnownStorageKeys(
  db: Db,
  scope: StorageCleanupScope,
): Promise<readonly string[]> {
  if (scope.kind !== 'all-tenants') {
    throw new Error('存储清理范围不合法');
  }
  const columns = await db.query<{ quoted_table: string; quoted_column: string }>(
    `SELECT DISTINCT quote_ident(table_name) AS quoted_table,
            quote_ident(column_name) AS quoted_column
     FROM information_schema.columns
     WHERE table_schema = ANY (current_schemas(false))
       AND column_name ~ '(^|_)storage_key$'
       AND table_name IN (
         SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = ANY (current_schemas(false))
           AND table_type = 'BASE TABLE'
       )
     ORDER BY quoted_table, quoted_column`,
  );
  if (columns.rows.length === 0) {
    throw new Error('未找到含 storage_key 的表，已中止清理');
  }
  const known = await db.query<{ storage_key: string }>(
    columns.rows
      .map(
        (row) =>
          `SELECT ${row.quoted_column} AS storage_key FROM ${row.quoted_table} ` +
          `WHERE ${row.quoted_column} IS NOT NULL`,
      )
      .join(' UNION '),
  );
  return known.rows.map((row) => row.storage_key);
}
