/**
 * 危大表单上传附件暂存（F-52）。
 *
 * 危大附件上传先写入资料域 document_files，同时在同一个事务里写本表登记；
 * 保存危大记录时删 staging 行（转正）。取消、关闭、替换时删除未保存文件；
 * staging 超过 24 小时（我方口径）仍未转正的视为孤儿，由上传请求与
 * `hazard:cleanup-uploads` 命令清理。
 *
 * 全部查询带 tenant_id 与 project_id；整体清理只用于运维命令。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import {
  ArchiveFileError,
  ARCHIVE_FILE_ERROR_CODES,
  deleteArchiveFileWithPolicy,
  type ArchiveFileActor,
} from './archive-files.ts';
import type { Db } from './db.ts';

/** 运维命令清理全部租户/项目的范围；不是用户访问范围，不能从请求构造。 */
export const HAZARD_UPLOAD_CLEANUP_SCOPE = Object.freeze({ kind: 'all-tenants' as const });

export type HazardUploadCleanupScope = typeof HAZARD_UPLOAD_CLEANUP_SCOPE;

export interface ExpiredHazardUpload {
  readonly documentFileId: string;
  readonly storageKey: string;
}

/** 上传后在同一个事务里登记 staging；随 document_files 删除级联清理。 */
export async function markHazardUploadStaging(
  tx: Db,
  scope: ProjectScope,
  documentFileId: string,
  uploadedByUserId: string,
): Promise<void> {
  await tx.query(
    `INSERT INTO hazard_upload_staging
       (document_file_id, tenant_id, project_id, uploaded_by_user_id)
     VALUES ($1, $2, $3, $4)`,
    [documentFileId, scope.tenantId, scope.projectId, uploadedByUserId],
  );
}

/** 危大记录保存后把本次关联的文件转正：删除这些文件的 staging 行。 */
export async function promoteHazardUploads(
  tx: Db,
  scope: ProjectScope,
  documentFileIds: readonly string[],
): Promise<void> {
  if (documentFileIds.length === 0) return;
  await tx.query(
    `DELETE FROM hazard_upload_staging
     WHERE tenant_id = $1 AND project_id = $2 AND document_file_id = ANY($3::uuid[])`,
    [scope.tenantId, scope.projectId, documentFileIds],
  );
}

/**
 * 删除本次弹窗里上传、尚未保存的附件。
 *
 * 复用资料域删除仓储：本人上传、文件可见、项目可写由 deleteArchiveFileWithPolicy 校验；
 * 这里只追加「仍在 staging 且未被任何危大记录引用」两个条件。
 * 任一条件不满足一律 404（调用方统一映射），不泄露文件是否存在。
 */
export async function deleteHazardStagedUpload(
  db: Db,
  scope: ProjectScope,
  documentFileId: string,
  actor: ArchiveFileActor,
): Promise<{ readonly storageKey: string }> {
  return deleteArchiveFileWithPolicy(db, scope, documentFileId, actor, true, {
    requiredPermission: 'project.hazard.manage',
    assertDeletable: async (tx) => {
      const result = await tx.query<{ document_file_id: string }>(
        `SELECT s.document_file_id
         FROM hazard_upload_staging s
         WHERE s.tenant_id = $1 AND s.project_id = $2 AND s.document_file_id = $3
           AND NOT EXISTS (
             SELECT 1
             FROM hazard_attachments a
             WHERE a.tenant_id = s.tenant_id
               AND a.project_id = s.project_id
               AND a.document_file_id = s.document_file_id
           )
         FOR UPDATE OF s`,
        [scope.tenantId, scope.projectId, documentFileId],
      );
      if (result.rows.length === 0) {
        throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.notFound, '资料文件不存在');
      }
    },
  });
}

interface ExpiredRow {
  document_file_id: string;
  storage_key: string;
}

/**
 * 取出并删除过期 staging 对应的 document_files 行（同一事务，先提交库行），
 * 返回 storage_key 供调用方在提交后删存储文件。
 */
async function takeExpiredUploads(
  db: Db,
  tenantId: string | null,
  projectId: string | null,
): Promise<readonly ExpiredHazardUpload[]> {
  return db.transaction(async (tx) => {
    const result = await tx.query<ExpiredRow>(
      `SELECT s.document_file_id, df.storage_key
       FROM hazard_upload_staging s
       INNER JOIN document_files df
         ON df.id = s.document_file_id
        AND df.tenant_id = s.tenant_id
        AND df.project_id = s.project_id
       WHERE s.created_at < NOW() - INTERVAL '24 hours'
         AND ($1::uuid IS NULL OR s.tenant_id = $1::uuid)
         AND ($2::uuid IS NULL OR s.project_id = $2::uuid)
         AND NOT EXISTS (
           SELECT 1
           FROM hazard_attachments a
           WHERE a.tenant_id = s.tenant_id
             AND a.project_id = s.project_id
             AND a.document_file_id = s.document_file_id
         )
       FOR UPDATE OF s, df`,
      [tenantId, projectId],
    );
    if (result.rows.length === 0) return [];

    await tx.query(
      `DELETE FROM document_files WHERE id = ANY($1::uuid[])`,
      [result.rows.map((row) => row.document_file_id)],
    );
    return result.rows.map((row) => ({
      documentFileId: row.document_file_id,
      storageKey: row.storage_key,
    }));
  });
}

/** 清理本项目超过 24 小时的危大未保存附件；只删库行，存储文件由调用方删。 */
export async function takeExpiredProjectHazardUploads(
  db: Db,
  scope: ProjectScope,
): Promise<readonly ExpiredHazardUpload[]> {
  return takeExpiredUploads(db, scope.tenantId, scope.projectId);
}

/** 运维命令：清理全部租户/项目的过期危大未保存附件。 */
export async function takeAllExpiredHazardUploads(
  db: Db,
  scope: HazardUploadCleanupScope,
): Promise<readonly ExpiredHazardUpload[]> {
  if (scope.kind !== 'all-tenants') {
    throw new Error('危大附件清理范围不合法');
  }
  return takeExpiredUploads(db, null, null);
}