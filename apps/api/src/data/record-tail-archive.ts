/**
 * F-68 每日记录尾部「上传文件 / 上传图片」按立达目录归档。
 *
 * 立达各子表单「保存」时把尾部上传文件带到 `file_bank/file_upload?id=<目录 id>`，
 * 部分表单的图片也带目录 id；目录代码即 `f<立达目录 id>`（F-48）。本模块只保存
 * 立达源码核对出的结构信息，不含任何真实数据。
 *
 * 我方口径：
 * - 只在记录保存为 submitted（提交）时归档，暂存 draft 不归档；
 * - 归档是复制一份物理文件到新的 `storage_key`，并写 `document_files` 副本；
 *   副本 publication=internal、keywords 为空、uploaded_by 取原附件上传人；
 * - 调用方只传本次新转正的附件 id（见 `syncRecordTailAttachments` 返回值），
 *   已归档的附件不重复归档；归档页手工删掉副本后，再次保存记录不会补回。
 *
 * 归档写入与记录保存在同一个事务（调用方的事务）里；文件先复制到 `tmp/`，
 * 全部复制、写库成功后，在事务提交前统一 rename 到正式路径。任一步失败都删掉
 * 本次产生的临时/正式文件并抛出，由外层事务整体回滚。
 */

import { randomUUID } from 'node:crypto';
import { archiveText } from '../files/archive-text.ts';
import { copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import {
  defaultArchiveFileName,
  normalizeArchiveExtension,
} from '../files/file-types.ts';
import { createStorageKey, resolveStoragePath } from '../files/storage.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { dailyRecordUploadFields } from './daily-records-catalog.ts';
import type { Db } from './db.ts';
import {
  RECORD_FORM_FILE_SLOT,
  RECORD_FORM_IMAGE_SLOT,
  RECORD_TAIL_FILE_SLOT,
  RECORD_TAIL_IMAGE_SLOT,
} from './record-attachments.ts';

export interface RecordTailArchiveTarget {
  readonly groupCode: string;
  readonly subType: string;
  /** 尾部「上传文件」要进的目录代码；null 表示不归档。 */
  readonly fileFolderCode: string | null;
  /** 尾部「上传图片」要进的目录代码；null 表示不归档。 */
  readonly imageFolderCode: string | null;
}

/** 子表单 → 立达目录对照表（与任务说明表格逐条一致）。 */
export const RECORD_TAIL_ARCHIVE_TARGETS: readonly RecordTailArchiveTarget[] = [
  { groupCode: 'sampling', subType: 'witness', fileFolderCode: 'f92', imageFolderCode: null },
  { groupCode: 'sampling', subType: 'parallel', fileFolderCode: 'f94', imageFolderCode: null },
  {
    groupCode: 'payment_claim',
    subType: 'construction_payment',
    fileFolderCode: 'f81',
    imageFolderCode: null,
  },
  {
    groupCode: 'payment_claim',
    subType: 'other_payment',
    fileFolderCode: 'f82',
    imageFolderCode: null,
  },
  {
    groupCode: 'payment_claim',
    subType: 'cost_claim',
    fileFolderCode: 'f84',
    imageFolderCode: null,
  },
  {
    groupCode: 'payment_claim',
    subType: 'schedule_claim',
    fileFolderCode: 'f83',
    imageFolderCode: null,
  },
  { groupCode: 'meeting', subType: 'first_site', fileFolderCode: 'f104', imageFolderCode: null },
  { groupCode: 'meeting', subType: 'regular', fileFolderCode: 'f107', imageFolderCode: 'f108' },
  { groupCode: 'meeting', subType: 'topic', fileFolderCode: 'f111', imageFolderCode: 'f112' },
  {
    groupCode: 'material_inspection',
    subType: 'entry',
    fileFolderCode: 'f75',
    imageFolderCode: null,
  },
  {
    groupCode: 'acceptance',
    subType: 'inspection_lot',
    fileFolderCode: 'f76',
    imageFolderCode: null,
  },
  { groupCode: 'acceptance', subType: 'hazard', fileFolderCode: 'f234', imageFolderCode: null },
  {
    groupCode: 'acceptance',
    subType: 'equipment_entry',
    fileFolderCode: 'f73',
    imageFolderCode: null,
  },
  { groupCode: 'acceptance', subType: 'division', fileFolderCode: null, imageFolderCode: 'f34' },
  { groupCode: 'acceptance', subType: 'unit', fileFolderCode: null, imageFolderCode: 'f41' },
  {
    groupCode: 'document',
    subType: 'design_change',
    fileFolderCode: 'f54',
    imageFolderCode: null,
  },
  { groupCode: 'document', subType: 'site_visa', fileFolderCode: 'f54', imageFolderCode: null },
  { groupCode: 'document', subType: 'price_inquiry', fileFolderCode: 'f77', imageFolderCode: null },
  {
    groupCode: 'review',
    subType: 'company_qualification',
    fileFolderCode: 'f70',
    imageFolderCode: null,
  },
] as const;

const ARCHIVE_TARGET_BY_KEY = new Map(
  RECORD_TAIL_ARCHIVE_TARGETS.map(
    (target) => [`${target.groupCode}.${target.subType}`, target] as const,
  ),
);

/** 查子表单的归档目录；其余子表单一律「不归档」（两项都为 null）。 */
export function findRecordTailArchiveTarget(
  groupCode: string,
  subType: string,
): { readonly fileFolderCode: string | null; readonly imageFolderCode: string | null } {
  const target = ARCHIVE_TARGET_BY_KEY.get(`${groupCode}.${subType}`);
  return {
    fileFolderCode: target?.fileFolderCode ?? null,
    imageFolderCode: target?.imageFolderCode ?? null,
  };
}

export interface RecordTailArchiveOptions {
  readonly storageDir: string;
  /** 本次新转正的附件 id；缺省表示扫描该记录全部未归档附件。 */
  readonly attachmentIds?: readonly string[];
  /** 测试注入：复制单个文件（源绝对路径 → 临时绝对路径），默认用 fs.copyFile。 */
  readonly copyFile?: (sourceAbsolutePath: string, tempAbsolutePath: string) => Promise<void>;
}

interface TailAttachmentRow {
  id: string;
  slot: string;
  file_name: string;
  storage_key: string;
  size_bytes: string;
  sha256: string;
  mime_type: string;
  uploaded_by_user_id: string;
}

interface PendingCopy {
  readonly attachment: TailAttachmentRow;
  readonly storageKey: string;
  readonly tempPath: string;
  readonly finalPath: string;
  readonly folderCode: string;
}

/**
 * 归档副本的 file_name：与归档页手工上传口径一致，去掉最终扩展名后按 120
 * 字符截断；扩展名单独存 `extension` 列，`original_name` 保留原文件名。
 */
export function archiveFileName(originalName: string): string {
  const baseName = defaultArchiveFileName(originalName);
  return [...baseName].slice(0, 120).join('');
}

/**
 * 归档副本的 extension：沿用记录附件上传时的归一规则，`jpeg` 存为 `jpg`
 * （归档页已有 jpg 预览），`png` 等其余已校验扩展名小写存。
 */
function archiveExtension(fileName: string): string {
  const normalized = normalizeArchiveExtension(fileName);
  if (normalized !== null) return normalized;
  const index = fileName.lastIndexOf('.');
  return index > 0 ? fileName.slice(index + 1).toLowerCase() : '';
}

async function listNewTailAttachments(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  attachmentIds: readonly string[] | undefined,
  slots: readonly string[],
): Promise<readonly TailAttachmentRow[]> {
  const params: unknown[] = [scope.tenantId, scope.projectId, recordId, slots];
  let idCondition = '';
  if (attachmentIds !== undefined) {
    params.push([...attachmentIds]);
    idCondition = `AND ra.id = ANY($${params.length}::uuid[])`;
  }
  const result = await db.query<TailAttachmentRow>(
    `SELECT ra.id, ra.slot, ra.file_name, ra.storage_key, ra.size_bytes, ra.sha256,
            ra.mime_type, ra.uploaded_by_user_id
     FROM record_attachments ra
     WHERE ra.tenant_id = $1 AND ra.project_id = $2 AND ra.daily_record_id = $3
       AND ra.payment_inactive IS NULL AND ra.slot = ANY($4::text[])
       AND ra.claimed_at IS NOT NULL
       ${idCondition}
       AND NOT EXISTS (
         SELECT 1 FROM document_files df WHERE df.source_record_attachment_id = ra.id
       )
     ORDER BY ra.created_at ASC, ra.id ASC
     FOR UPDATE`,
    params,
  );
  return result.rows;
}

/**
 * 把记录尾部本次新转正的附件归档到立达目录。调用方必须已在事务中，
 * 且记录状态已是 submitted（或不打算再回滚）。没有任何可归档附件时直接返回。
 */
export async function archiveRecordTailAttachments(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  options: RecordTailArchiveOptions,
): Promise<void> {
  const record = await db.query<{ group_code: string; sub_type: string }>(
    `SELECT group_code, sub_type FROM daily_records
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, recordId],
  );
  const row = record.rows[0];
  if (row === undefined) return;

  const target = findRecordTailArchiveTarget(row.group_code, row.sub_type);
  const slots: string[] = [];
  if (target.fileFolderCode !== null) slots.push(RECORD_TAIL_FILE_SLOT);
  if (target.imageFolderCode !== null) slots.push(RECORD_TAIL_IMAGE_SLOT);
  if (slots.length === 0) return;

  const attachments = await listNewTailAttachments(
    db,
    scope,
    recordId,
    options.attachmentIds,
    slots,
  );
  if (attachments.length === 0) return;

  const entries: ArchiveAttachmentEntry[] = [];
  for (const attachment of attachments) {
    const folderCode =
      attachment.slot === RECORD_TAIL_FILE_SLOT
        ? target.fileFolderCode
        : target.imageFolderCode;
    if (folderCode !== null) entries.push({ attachment, folderCode });
  }
  if (entries.length === 0) return;
  await archiveAttachmentEntries(
    db,
    scope,
    options.storageDir,
    entries,
    options.copyFile ?? copyFile,
  );
}

interface ArchiveAttachmentEntry {
  readonly attachment: TailAttachmentRow;
  readonly folderCode: string;
}

interface NewFormAttachmentRow extends TailAttachmentRow {
  field_code: string | null;
}

async function listNewFormAttachments(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  attachmentIds: readonly string[] | undefined,
): Promise<readonly NewFormAttachmentRow[]> {
  const params: unknown[] = [
    scope.tenantId,
    scope.projectId,
    recordId,
    [RECORD_FORM_FILE_SLOT, RECORD_FORM_IMAGE_SLOT],
  ];
  let idCondition = '';
  if (attachmentIds !== undefined) {
    params.push([...attachmentIds]);
    idCondition = `AND ra.id = ANY($${params.length}::uuid[])`;
  }
  const result = await db.query<NewFormAttachmentRow>(
    `SELECT ra.id, ra.slot, ra.field_code, ra.file_name, ra.storage_key, ra.size_bytes,
            ra.sha256, ra.mime_type, ra.uploaded_by_user_id
     FROM record_attachments ra
     WHERE ra.tenant_id = $1 AND ra.project_id = $2 AND ra.daily_record_id = $3
       AND ra.payment_inactive IS NULL AND ra.slot = ANY($4::text[])
       AND ra.field_code IS NOT NULL
       AND ra.claimed_at IS NOT NULL
       ${idCondition}
       AND NOT EXISTS (
         SELECT 1 FROM document_files df WHERE df.source_record_attachment_id = ra.id
       )
     ORDER BY ra.created_at ASC, ra.id ASC
     FOR UPDATE`,
    params,
  );
  return result.rows;
}

/**
 * F-71：把表单专用上传按字段 `archiveFolderCode` 归档到立达目录。
 * 目录为 null 的字段跳过；与 F-68 共用复制、写 document_files 与回滚逻辑。
 */
export async function archiveRecordFormUploads(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  options: RecordTailArchiveOptions,
): Promise<void> {
  const record = await db.query<{ group_code: string; sub_type: string }>(
    `SELECT group_code, sub_type FROM daily_records
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, recordId],
  );
  const row = record.rows[0];
  if (row === undefined) return;
  const uploads = dailyRecordUploadFields(row.group_code, row.sub_type);
  if (uploads.length === 0) return;
  const folderByCode = new Map(
    uploads.map((field) => [field.code, field.archiveFolderCode] as const),
  );
  const attachments = await listNewFormAttachments(
    db,
    scope,
    recordId,
    options.attachmentIds,
  );
  const entries: ArchiveAttachmentEntry[] = [];
  for (const attachment of attachments) {
    if (attachment.field_code === null) continue;
    const folderCode = folderByCode.get(attachment.field_code);
    if (folderCode === undefined || folderCode === null) continue;
    entries.push({ attachment, folderCode });
  }
  if (entries.length === 0) return;
  await archiveAttachmentEntries(
    db,
    scope,
    options.storageDir,
    entries,
    options.copyFile ?? copyFile,
  );
}

/** 把已确定目录的附件复制到正式存储并写 `document_files`；调用方必须在事务中。 */
async function archiveAttachmentEntries(
  db: Db,
  scope: ProjectScope,
  storageDir: string,
  entries: readonly ArchiveAttachmentEntry[],
  copy: (sourceAbsolutePath: string, tempAbsolutePath: string) => Promise<void>,
): Promise<void> {
  const rootDir = storageDir;
  const tempDir = path.join(path.resolve(rootDir), 'tmp');
  await mkdir(tempDir, { recursive: true });
  const copies: PendingCopy[] = [];
  const renamed: string[] = [];

  try {
    // 先全部复制到 tmp/：复制失败时还没有任何正式文件与归档行。
    for (const entry of entries) {
      const attachment = entry.attachment;
      const storageKey = createStorageKey(scope.tenantId, scope.projectId);
      const tempPath = path.join(tempDir, `${randomUUID()}.part`);
      const finalPath = resolveStoragePath(rootDir, storageKey);
      await copy(resolveStoragePath(rootDir, attachment.storage_key), tempPath);
      copies.push({
        attachment,
        storageKey,
        tempPath,
        finalPath,
        folderCode: entry.folderCode,
      });
    }

    // 写归档副本行；唯一索引兜底，重复保存不会重复归档。
    const inserted: PendingCopy[] = [];
    for (const copyItem of copies) {
      const result = await db.query<{ id: string }>(
        `INSERT INTO document_files
           (tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
            extension, mime_type, size_bytes, sha256, storage_key, publication,
            keywords, uploaded_by_user_id, source_record_attachment_id, content_text)
         VALUES ($1, 'project', $2, $3, $4, $5, $6, $7, $8, $9, $10, 'internal',
                 '{}', $11, $12, $13)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
          scope.tenantId,
          scope.projectId,
          copyItem.folderCode,
          archiveFileName(copyItem.attachment.file_name),
          copyItem.attachment.file_name,
          archiveExtension(copyItem.attachment.file_name),
          copyItem.attachment.mime_type,
          Number(copyItem.attachment.size_bytes),
          copyItem.attachment.sha256,
          copyItem.storageKey,
          copyItem.attachment.uploaded_by_user_id,
          copyItem.attachment.id,
          await archiveText(
            archiveExtension(copyItem.attachment.file_name),
            Number(copyItem.attachment.size_bytes),
            () => readFile(copyItem.tempPath),
          ),
        ],
      );
      if (result.rows[0] !== undefined) inserted.push(copyItem);
    }

    // 事务提交前把临时文件转到正式路径；之后外层事务失败留下的正式文件由
    // F-67 孤儿清理按「库中无引用」处理。
    for (const copyItem of inserted) {
      await mkdir(path.dirname(copyItem.finalPath), { recursive: true });
      await rename(copyItem.tempPath, copyItem.finalPath);
      renamed.push(copyItem.finalPath);
    }
    // 未插入（并发/手工已存在）的临时文件直接删掉。
    const insertedKeys = new Set(inserted.map((item) => item.storageKey));
    for (const copyItem of copies) {
      if (!insertedKeys.has(copyItem.storageKey)) {
        await rm(copyItem.tempPath, { force: true });
      }
    }
  } catch (error) {
    // 清理失败不能覆盖原始错误；残留的正式文件由 F-67 孤儿清理兜底。
    await Promise.allSettled([
      ...copies.map((copyItem) => rm(copyItem.tempPath, { force: true })),
      ...renamed.map((finalPath) => rm(finalPath, { force: true })),
    ]);
    throw error;
  }
}
/** 审批通过后把周月报附件复制到与正式报告相同的目录。 */
export async function archiveReportAttachments(
  tx: Db,
  scope: ProjectScope,
  storageDir: string,
  reportType: 'weekly_report' | 'monthly_report',
  ids: readonly string[],
): Promise<void> {
  const weekly = reportType === 'weekly_report';
  const column = weekly ? 'weekly_report_id' : 'monthly_report_id';
  const result = await tx.query<TailAttachmentRow>(
    `SELECT id, slot, file_name, storage_key, size_bytes, sha256, mime_type, uploaded_by_user_id
     FROM record_attachments ra
     WHERE tenant_id = $1 AND project_id = $2 AND ${column} = ANY($3::uuid[])
       AND claimed_at IS NOT NULL AND slot = 'record_file'
       AND NOT EXISTS (SELECT 1 FROM document_files df WHERE df.source_record_attachment_id = ra.id)
     FOR UPDATE`,
    [scope.tenantId, scope.projectId, ids],
  );
  if (result.rows.length === 0) return;
  const folderCode = weekly ? 'f26' : 'f27';
  await archiveAttachmentEntries(tx, scope, storageDir,
    result.rows.map((attachment) => ({ attachment, folderCode })), copyFile);
}
