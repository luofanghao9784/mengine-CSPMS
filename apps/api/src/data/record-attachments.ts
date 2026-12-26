/**
 * F-64 每日记录单据图片（工作联系单 / 通知单）暂存与转正；
 * F-65 在同一张表上增加记录级尾部文件 / 图片（record_file / record_image）。
 *
 * 上传先写 `record_attachments` 的暂存行（claimed_at IS NULL），保存记录时在
 * `saveNoticeContactForms` / `syncRecordTailAttachments` 所在事务里转正：填
 * claimed_at、daily_record_id、notice_contact_form_id；去掉的行直接 DELETE。
 * 物理文件由 `event:cleanup-attachments`（已保存后删除的孤儿）与
 * `record:cleanup-uploads`（超过 24 小时的暂存）清理。
 *
 * 所有用户访问函数同时带 `tenant_id` 与 `project_id`，跨项目、跨公司一律查不到。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import { archiveFolderNameOf } from './archive-catalog.ts';
import { dailyRecordUploadFields } from './daily-records-catalog.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';

/** 单据图片、记录尾部文件 / 图片，以及 F-71 表单专用上传的槽位。 */
export const RECORD_ATTACHMENT_SLOTS = [
  'contact_form_image',
  'notice_image',
  'record_file',
  'record_image',
  'form_file',
  'form_image',
] as const;

export type RecordAttachmentSlot = (typeof RECORD_ATTACHMENT_SLOTS)[number];

/** 记录尾部「上传文件」槽位。 */
export const RECORD_TAIL_FILE_SLOT = 'record_file';
/** 记录尾部「上传图片」槽位。 */
export const RECORD_TAIL_IMAGE_SLOT = 'record_image';
/** F-71 表单专用「上传文件」槽位。 */
export const RECORD_FORM_FILE_SLOT = 'form_file';
/** F-71 表单专用「上传图片」槽位（本批只落地文件字段，底座同时支持图片）。 */
export const RECORD_FORM_IMAGE_SLOT = 'form_image';
/** 表单专用上传槽位 → 字段类型。 */
export const RECORD_FORM_SLOT_OF_KIND = {
  file: RECORD_FORM_FILE_SLOT,
  image: RECORD_FORM_IMAGE_SLOT,
} as const;

/** 立达口径：尾部上传文件最多 3 个。 */
export const RECORD_ATTACHMENT_MAX_FILES = 3;

/** 暂存超过 24 小时未转正即视为孤儿（我方口径，同 F-52）。 */
export const RECORD_ATTACHMENT_STAGING_TTL_HOURS = 24;

export const RECORD_ATTACHMENT_ERROR_CODES = {
  notFound: 'RECORD_ATTACHMENT_NOT_FOUND',
  invalid: 'RECORD_ATTACHMENT_INVALID',
  limitExceeded: 'RECORD_ATTACHMENT_LIMIT_EXCEEDED',
  projectNotWritable: 'PROJECT_NOT_WRITABLE',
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
  /** F-71 专用上传字段代码；尾部与单据图片为 null。 */
  readonly fieldCode: string | null;
  readonly storageKey: string;
  readonly sha256: string;
  readonly mimeType: string;
  readonly uploadedByUserId: string;
  readonly claimedAt: Date | null;
}

/** F-68 记录尾部附件：已归档时带上归档目录名，只读详情显示「已归档：目录名」。 */
export interface RecordTailAttachmentSummary extends RecordAttachmentSummary {
  readonly archiveFolderName: string | null;
}

/** F-65 记录尾部：已保存的文件与图片，均按上传时间升序。 */
export interface RecordTailAttachments {
  readonly files: readonly RecordTailAttachmentSummary[];
  readonly images: readonly RecordTailAttachmentSummary[];
}

/** 记录尾部保存时的 id 列表；字段缺省表示该类附件不动。 */
export interface RecordTailAttachmentWriteInput {
  readonly fileIds?: readonly string[];
  readonly imageIds?: readonly string[];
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
  field_code: string | null;
  file_name: string;
  storage_key: string;
  size_bytes: string;
  sha256: string;
  mime_type: string;
  uploaded_by_user_id: string;
  created_at: Date;
  claimed_at: Date | null;
}

const ATTACHMENT_COLUMNS = `SELECT id, tenant_id, project_id, daily_record_id, notice_contact_form_id,
                                   slot, field_code, file_name, storage_key, size_bytes, sha256, mime_type,
                                   uploaded_by_user_id, created_at, claimed_at`;
const ATTACHMENT_SELECT = `${ATTACHMENT_COLUMNS} FROM record_attachments`;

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
    fieldCode: row.field_code,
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
       SELECT tenant_id, id, $3, $4, $5, $6, $7, $8, $9
       FROM projects
       WHERE tenant_id = $1 AND id = $2 AND status <> 'closed'
       FOR SHARE
       RETURNING id, tenant_id, project_id, daily_record_id, notice_contact_form_id,
                 slot, field_code, file_name, storage_key, size_bytes, sha256, mime_type,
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
      throw new RecordAttachmentError(RECORD_ATTACHMENT_ERROR_CODES.projectNotWritable, '项目已办结，不能上传记录附件');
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
    throw new RecordAttachmentError(RECORD_ATTACHMENT_ERROR_CODES.notFound, '记录附件不存在');
  }
  return { storageKey: row.storage_key };
}

/** 下载/预览用：必须属于本租户、本项目（可见性由路由再按所属记录判断）。 */
export async function findReturnedAttachment(
  db: Db,
  scope: ProjectScope,
  attachmentId: string,
): Promise<RecordAttachmentRecord | null> {
  const result = await db.query<AttachmentRow>(
    `${ATTACHMENT_COLUMNS} FROM approval_attachment_history
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, attachmentId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toRecord(row);
}

export async function findRecordAttachmentById(
  db: Db,
  scope: ProjectScope,
  attachmentId: string,
  viewer?: { userId: string; canReview: boolean },
): Promise<RecordAttachmentRecord | null> {
  const result = await db.query<AttachmentRow>(
    `${ATTACHMENT_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       AND (payment_inactive IS NULL OR uploaded_by_user_id=$4 OR $5::boolean OR EXISTS (
         SELECT 1 FROM payment_changes c WHERE c.id=record_attachments.payment_inactive AND c.status='approved'
       ))`,
    [scope.tenantId, scope.projectId, attachmentId, viewer?.userId, viewer?.canReview ?? false],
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

interface TailAttachmentRow extends AttachmentRow {
  archive_folder_code: string | null;
}

/**
 * 记录详情里的尾部文件与图片；只返回已转正行，跨项目、跨公司查不到。
 * 列表接口不调用，避免多一次查询。F-68 顺带带出已归档副本的目录名。
 */
export async function listRecordTailAttachments(
  db: Db,
  scope: ProjectScope,
  recordId: string,
): Promise<RecordTailAttachments> {
  const result = await db.query<TailAttachmentRow>(
    `SELECT ra.id, ra.tenant_id, ra.project_id, ra.daily_record_id, ra.notice_contact_form_id,
            ra.slot, ra.field_code, ra.file_name, ra.storage_key, ra.size_bytes, ra.sha256,
            ra.mime_type, ra.uploaded_by_user_id, ra.created_at, ra.claimed_at,
            df.folder_code AS archive_folder_code
     FROM record_attachments ra
     LEFT JOIN document_files df ON df.source_record_attachment_id = ra.id
     WHERE ra.tenant_id = $1 AND ra.project_id = $2 AND ra.daily_record_id = $3
       AND ra.payment_inactive IS NULL AND ra.payment_inactive IS NULL AND ra.slot IN ($4, $5)
       AND ra.claimed_at IS NOT NULL
     ORDER BY ra.created_at ASC, ra.id ASC`,
    [scope.tenantId, scope.projectId, recordId, RECORD_TAIL_FILE_SLOT, RECORD_TAIL_IMAGE_SLOT],
  );
  const files: RecordTailAttachmentSummary[] = [];
  const images: RecordTailAttachmentSummary[] = [];
  for (const row of result.rows) {
    const item: RecordTailAttachmentSummary = {
      ...toSummary(row),
      archiveFolderName:
        row.archive_folder_code === null ? null : archiveFolderNameOf(row.archive_folder_code),
    };
    if (row.slot === RECORD_TAIL_FILE_SLOT) files.push(item);
    else images.push(item);
  }
  return { files, images };
}

interface LockedSlotAttachmentRow {
  id: string;
  slot: string;
  field_code: string | null;
  claimed_at: Date | null;
  uploaded_by_user_id: string;
  daily_record_id: string | null;
  notice_contact_form_id: string | null;
}

/**
 * 把某一槽位（可选字段代码）的附件同步为 `ids` 表示的那一组：
 * - 只允许本人暂存行，或已属于这张记录（同一字段）的行；
 * - 槽位必须一致（防止拿单据图片或另一类附件冒充）；
 * - 新行转正并写入 field_code，不在列表里的旧行删除（物理文件交给孤儿清理）。
 * 任一 id 不合法整笔抛错，由调用方的事务回滚。
 */
async function syncRecordSlot(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  actorUserId: string,
  slot: string,
  fieldCode: string | null,
  ids: readonly string[],
  maxCount: number,
  label: string,
  unit: '个' | '张',
): Promise<readonly string[]> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length > maxCount) {
    throw new DataError(
      DATA_ERROR_CODES.recordAttachmentLimitExceeded,
      `${label}最多 ${maxCount} ${unit}`,
    );
  }
  if (uniqueIds.length === 0) {
    if (fieldCode === null) {
      await db.query(
        `DELETE FROM record_attachments
         WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = $3 AND slot = $4`,
        [scope.tenantId, scope.projectId, recordId, slot],
      );
    } else {
      await db.query(
        `DELETE FROM record_attachments
         WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = $3 AND slot = $4
           AND field_code = $5`,
        [scope.tenantId, scope.projectId, recordId, slot, fieldCode],
      );
    }
    return [];
  }

  const rows = await db.query<LockedSlotAttachmentRow>(
    `SELECT id, slot, field_code, claimed_at, uploaded_by_user_id, daily_record_id,
            notice_contact_form_id
     FROM record_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])
     FOR UPDATE`,
    [scope.tenantId, scope.projectId, uniqueIds],
  );
  if (rows.rows.length !== uniqueIds.length) {
    throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, `${label}不存在或不属于本项目`);
  }
  for (const row of rows.rows) {
    if (row.slot !== slot) {
      throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, `${label}类型不符`);
    }
    const stagedOwn = row.claimed_at === null && row.uploaded_by_user_id === actorUserId;
    const belongsToRecord = row.claimed_at !== null
      && row.daily_record_id === recordId
      && row.notice_contact_form_id === null
      && (fieldCode === null || row.field_code === fieldCode);
    if (!stagedOwn && !belongsToRecord) {
      throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, `${label}不可用于这张记录`);
    }
  }

  const claimed = await db.query<{ id: string }>(
    `UPDATE record_attachments
     SET claimed_at = NOW(), daily_record_id = $3, notice_contact_form_id = NULL, field_code = $5
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($4::uuid[])
       AND claimed_at IS NULL
     RETURNING id`,
    [scope.tenantId, scope.projectId, recordId, uniqueIds, fieldCode],
  );
  if (fieldCode === null) {
    await db.query(
      `DELETE FROM record_attachments
       WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = $3 AND slot = $4
         AND NOT (id = ANY($5::uuid[]))`,
      [scope.tenantId, scope.projectId, recordId, slot, uniqueIds],
    );
  } else {
    await db.query(
      `DELETE FROM record_attachments
       WHERE tenant_id = $1 AND project_id = $2 AND daily_record_id = $3 AND slot = $4
         AND field_code = $5 AND NOT (id = ANY($6::uuid[]))`,
      [scope.tenantId, scope.projectId, recordId, slot, fieldCode, uniqueIds],
    );
  }
  return claimed.rows.map((row) => row.id);
}

async function syncRecordTailSlot(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  actorUserId: string,
  slot: typeof RECORD_TAIL_FILE_SLOT | typeof RECORD_TAIL_IMAGE_SLOT,
  ids: readonly string[],
  maxCount: number,
  label: string,
): Promise<readonly string[]> {
  return syncRecordSlot(
    db,
    scope,
    recordId,
    actorUserId,
    slot,
    null,
    ids,
    maxCount,
    label,
    slot === RECORD_TAIL_FILE_SLOT ? '个' : '张',
  );
}

export interface RecordTailAttachmentChanges {
  /** 本次保存新转正的记录尾部文件 id（用于提交时归档）。 */
  readonly claimedFileIds: readonly string[];
  /** 本次保存新转正的记录尾部图片 id（用于提交时归档）。 */
  readonly claimedImageIds: readonly string[];
}

/** 在记录保存的同一事务内转正/删除尾部文件与图片；缺省的一类不动。 */
export async function syncRecordTailAttachments(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  actorUserId: string,
  input: RecordTailAttachmentWriteInput,
): Promise<RecordTailAttachmentChanges> {
  const claimedFileIds = input.fileIds === undefined
    ? []
    : await syncRecordTailSlot(
      db,
      scope,
      recordId,
      actorUserId,
      RECORD_TAIL_FILE_SLOT,
      input.fileIds,
      RECORD_ATTACHMENT_MAX_FILES,
      '文件',
    );
  const claimedImageIds = input.imageIds === undefined
    ? []
    : await syncRecordTailSlot(
      db,
      scope,
      recordId,
      actorUserId,
      RECORD_TAIL_IMAGE_SLOT,
      input.imageIds,
      Number.POSITIVE_INFINITY,
      '图片',
    );
  return { claimedFileIds, claimedImageIds };
}

/** F-71 表单专用上传：字段代码 → 已保存附件（按字段顺序，未上传的字段为空数组）。 */
export type RecordFormUploadAttachments = Readonly<
  Record<string, readonly RecordTailAttachmentSummary[]>
>;

/** F-71 保存时携带的专用上传字段；缺省的键表示保持该字段既有附件。 */
export type RecordFormUploadWriteInput = Readonly<Record<string, readonly string[]>>;

interface FormAttachmentRow extends TailAttachmentRow {
  field_code: string | null;
}

/**
 * F-71 详情里的表单专用上传；只返回已转正行，按字段顺序分组，跨项目、跨公司查不到。
 * 历史数据里已不存在的字段代码也照常返回，避免内容「消失」。
 */
export async function listRecordFormUploads(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  groupCode: string,
  subType: string,
): Promise<RecordFormUploadAttachments> {
  const grouped: Record<string, RecordTailAttachmentSummary[]> = {};
  for (const field of dailyRecordUploadFields(groupCode, subType)) {
    grouped[field.code] = [];
  }
  const result = await db.query<FormAttachmentRow>(
    `SELECT ra.id, ra.tenant_id, ra.project_id, ra.daily_record_id, ra.notice_contact_form_id,
            ra.slot, ra.field_code, ra.file_name, ra.storage_key, ra.size_bytes, ra.sha256,
            ra.mime_type, ra.uploaded_by_user_id, ra.created_at, ra.claimed_at,
            df.folder_code AS archive_folder_code
     FROM record_attachments ra
     LEFT JOIN document_files df ON df.source_record_attachment_id = ra.id
     WHERE ra.tenant_id = $1 AND ra.project_id = $2 AND ra.daily_record_id = $3
       AND ra.payment_inactive IS NULL AND ra.slot IN ($4, $5)
       AND ra.claimed_at IS NOT NULL
     ORDER BY ra.created_at ASC, ra.id ASC`,
    [scope.tenantId, scope.projectId, recordId, RECORD_FORM_FILE_SLOT, RECORD_FORM_IMAGE_SLOT],
  );
  for (const row of result.rows) {
    if (row.field_code === null) continue;
    const item: RecordTailAttachmentSummary = {
      ...toSummary(row),
      archiveFolderName:
        row.archive_folder_code === null ? null : archiveFolderNameOf(row.archive_folder_code),
    };
    (grouped[row.field_code] ??= []).push(item);
  }
  return grouped;
}

export interface RecordFormUploadChanges {
  /** 本次保存新转正的表单专用上传附件 id（用于提交时归档）。 */
  readonly claimedIds: readonly string[];
}

/**
 * F-71 在记录保存的同一事务内同步表单专用上传字段。
 * - 键必须是该子表单配置的字段代码，否则 400 RECORD_FORM_UPLOAD_NOT_ALLOWED；
 * - 缺省（undefined）表示全部保持；给了某个键表示用新列表替换该字段；
 * - 同一附件不能出现在两个字段；每个字段数量由目录上限约束。
 */
export async function syncRecordFormUploads(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  actorUserId: string,
  groupCode: string,
  subType: string,
  input: RecordFormUploadWriteInput | undefined,
): Promise<RecordFormUploadChanges> {
  if (input === undefined) return { claimedIds: [] };
  const fields = dailyRecordUploadFields(groupCode, subType);
  const requestedCodes = Object.keys(input);
  if (requestedCodes.length === 0) return { claimedIds: [] };
  const fieldByCode = new Map(fields.map((field) => [field.code, field] as const));
  const unknown = requestedCodes.filter((code) => !fieldByCode.has(code));
  if (unknown.length > 0) {
    throw new DataError(
      DATA_ERROR_CODES.recordFormUploadNotAllowed,
      `该记录表单不支持上传字段：${unknown.join('、')}`,
    );
  }

  const seen = new Set<string>();
  for (const ids of Object.values(input)) {
    for (const id of ids) {
      if (seen.has(id)) {
        throw new DataError(
          DATA_ERROR_CODES.recordAttachmentInvalid,
          '同一附件不能出现在多个上传字段',
        );
      }
      seen.add(id);
    }
  }

  const claimedIds: string[] = [];
  for (const [code, ids] of Object.entries(input)) {
    const field = fieldByCode.get(code);
    if (field === undefined) continue;
    const claimed = await syncRecordSlot(
      db,
      scope,
      recordId,
      actorUserId,
      RECORD_FORM_SLOT_OF_KIND[field.kind],
      field.code,
      ids,
      field.max,
      field.label,
      field.kind === 'file' ? '个' : '张',
    );
    claimedIds.push(...claimed);
  }
  return { claimedIds };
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

type ReportAttachmentColumn = 'weekly_report_id' | 'monthly_report_id';

/** 在列表与详情使用同一投影，不返回存储路径。 */
export function reportFilesSql(column: ReportAttachmentColumn, alias: 'wr' | 'mr'): string {
  return `COALESCE((
    SELECT json_agg(json_build_object(
      'id', a.id, 'fileName', a.file_name, 'sizeBytes', a.size_bytes, 'createdAt', a.created_at
    ) ORDER BY a.created_at, a.id)
    FROM record_attachments a
    WHERE a.tenant_id = ${alias}.tenant_id AND a.project_id = ${alias}.project_id
      AND a.${column} = ${alias}.id
  ), '[]'::json) AS files`;
}

/** 只接受本人暂存文件或已属于本报表的附件，和报表保存共用事务。 */
export async function syncReportFiles(
  tx: Db,
  scope: ProjectScope,
  column: ReportAttachmentColumn,
  reportId: string,
  actorUserId: string,
  fileIds: readonly string[] | undefined,
): Promise<void> {
  if (fileIds === undefined) return;
  const updated = await tx.query(
    `UPDATE record_attachments
     SET ${column} = $3, claimed_at = COALESCE(claimed_at, NOW())
     WHERE tenant_id = $1 AND project_id = $2 AND slot = 'record_file'
       AND id = ANY($4::uuid[])
       AND (${column} = $3 OR (claimed_at IS NULL AND uploaded_by_user_id = $5))`,
    [scope.tenantId, scope.projectId, reportId, fileIds, actorUserId],
  );
  if (updated.rowCount !== fileIds.length) {
    throw new RecordAttachmentError(RECORD_ATTACHMENT_ERROR_CODES.invalid, '报告附件无效，请检查后重新上传');
  }
  await tx.query(
    `DELETE FROM record_attachments
     WHERE tenant_id = $1 AND project_id = $2 AND ${column} = $3 AND NOT (id = ANY($4::uuid[]))`,
    [scope.tenantId, scope.projectId, reportId, fileIds],
  );
}
