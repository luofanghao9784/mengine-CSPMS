/**
 * 资料文件仓储（F-44）。
 *
 * 可见性口径（我方口径，立达「公开/内部/特定」的可见对象未获取）：
 * - public 公开：有 project.archive.view 即可见；
 * - internal 内部：还需有 project.record.view。
 * 列表、目录计数、下载、预览、删除全部走同一个判断，不能只在列表里过滤。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';

export const ARCHIVE_PUBLICATIONS = ['public', 'internal'] as const;
export type ArchivePublication = (typeof ARCHIVE_PUBLICATIONS)[number];

export const ARCHIVE_VISIBILITY = {
  /** 有该权限的项目成员能看到 public 与 internal。 */
  internalPermission: 'project.record.view',
  /** 路由守卫要求的查看权限。 */
  viewPermission: 'project.archive.view',
  /** 上传与删除本人文件要求的权限。 */
  uploadPermission: 'project.archive.upload',
} as const;

/**
 * 可见性判断的唯一实现：返回 SQL 条件，由列表、目录计数、下载/预览、删除共用。
 * `canSeeInternal` 由路由按当前用户是否有 `project.record.view` 计算。
 */
export function archiveVisibilitySql(
  alias: string,
  placeholder: string,
  canSeeInternal: boolean,
): { readonly sql: string; readonly value: boolean } {
  return {
    sql: `(${alias}.publication = 'public' OR (${placeholder}::boolean AND ${alias}.publication = 'internal'))`,
    value: canSeeInternal,
  };
}

export function canDeleteArchiveFile(
  record: Pick<ArchiveFileRecord, 'uploadedByUserId'>,
  actor: ArchiveFileActor,
): boolean {
  return (
    record.uploadedByUserId === actor.userId &&
    actor.permissions.includes(ARCHIVE_VISIBILITY.uploadPermission)
  );
}

export interface ArchiveFileActor {
  readonly userId: string;
  readonly permissions: readonly string[];
}

export const ARCHIVE_FILE_ERROR_CODES = {
  notFound: 'ARCHIVE_FILE_NOT_FOUND',
  forbidden: 'ARCHIVE_FILE_FORBIDDEN',
  projectNotFound: 'ARCHIVE_FILE_PROJECT_NOT_FOUND',
  projectNotWritable: 'ARCHIVE_FILE_PROJECT_NOT_WRITABLE',
} as const;

export type ArchiveFileErrorCode =
  (typeof ARCHIVE_FILE_ERROR_CODES)[keyof typeof ARCHIVE_FILE_ERROR_CODES];

export class ArchiveFileError extends Error {
  readonly code: ArchiveFileErrorCode;

  constructor(code: ArchiveFileErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ArchiveFileError';
    this.code = code;
  }
}

export interface ArchiveFileRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly folderCode: string;
  readonly fileName: string;
  readonly originalName: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly publication: ArchivePublication;
  readonly keywords: readonly string[];
  readonly uploadedByUserId: string;
  readonly uploadedByName: string;
  readonly downloadCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface ArchiveFileRow {
  id: string;
  tenant_id: string;
  project_id: string;
  folder_code: string;
  file_name: string;
  original_name: string;
  extension: string;
  mime_type: string;
  size_bytes: string;
  sha256: string;
  storage_key: string;
  publication: ArchivePublication;
  keywords: string[];
  uploaded_by_user_id: string;
  uploaded_by_display_name: string;
  download_count: number;
  created_at: Date;
  updated_at: Date;
}

const FILE_SELECT = `
  SELECT df.id, df.tenant_id, df.project_id, df.folder_code, df.file_name,
         df.original_name, df.extension, df.mime_type, df.size_bytes, df.sha256,
         df.storage_key, df.publication, df.keywords, df.uploaded_by_user_id,
         u.display_name AS uploaded_by_display_name, df.download_count,
         df.created_at, df.updated_at
  FROM document_files df
  INNER JOIN users u ON u.id = df.uploaded_by_user_id`;

function toArchiveFileRecord(row: ArchiveFileRow): ArchiveFileRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    folderCode: row.folder_code,
    fileName: row.file_name,
    originalName: row.original_name,
    extension: row.extension,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    storageKey: row.storage_key,
    publication: row.publication,
    keywords: row.keywords,
    uploadedByUserId: row.uploaded_by_user_id,
    uploadedByName: row.uploaded_by_display_name,
    downloadCount: row.download_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const WRITABLE_PROJECT_STATUSES = new Set(['in_progress', 'closing']);

async function lockWritableProject(tx: Db, scope: ProjectScope): Promise<void> {
  const result = await tx.query<{ status: string }>(
    `SELECT status FROM projects
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, scope.projectId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.projectNotFound, '项目不存在');
  }
  if (!WRITABLE_PROJECT_STATUSES.has(row.status)) {
    throw new ArchiveFileError(
      ARCHIVE_FILE_ERROR_CODES.projectNotWritable,
      '当前项目状态不允许上传或删除资料',
    );
  }
}

async function readArchiveFileById(
  db: Db,
  scope: ProjectScope,
  id: string,
): Promise<ArchiveFileRecord | null> {
  const result = await db.query<ArchiveFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.project_id = $2 AND df.id = $3`,
    [scope.tenantId, scope.projectId, id],
  );
  const row = result.rows[0];
  return row === undefined ? null : toArchiveFileRecord(row);
}

export interface CreateArchiveFileInput {
  readonly folderCode: string;
  readonly fileName: string;
  readonly originalName: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly publication: ArchivePublication;
  readonly keywords: readonly string[];
  readonly uploadedByUserId: string;
}

export interface CreateArchiveFileOptions {
  /**
   * F-52：在同一个事务内追加写入（例如危大上传暂存行）。
   * 回调抛出时整笔事务回滚，不会留下只有 document_files 的半截数据。
   */
  readonly afterInsert?: (tx: Db, file: ArchiveFileRecord) => Promise<void>;
}

/** 新建文件元数据；项目必须处于进行中/结束申请中，与每日记录写入口径一致。 */
export async function createArchiveFile(
  db: Db,
  scope: ProjectScope,
  input: CreateArchiveFileInput,
  options: CreateArchiveFileOptions = {},
): Promise<ArchiveFileRecord> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    const result = await tx.query<{ id: string }>(
      `INSERT INTO document_files
         (tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
          extension, mime_type, size_bytes, sha256, storage_key, publication,
          keywords, uploaded_by_user_id)
       VALUES ($1, 'project', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id`,
      [
        scope.tenantId,
        scope.projectId,
        input.folderCode,
        input.fileName,
        input.originalName,
        input.extension,
        input.mimeType,
        input.sizeBytes,
        input.sha256,
        input.storageKey,
        input.publication,
        input.keywords,
        input.uploadedByUserId,
      ],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) {
      throw new Error('创建资料文件失败：没有返回 id');
    }
    const created = await readArchiveFileById(tx, scope, id);
    if (created === null) {
      throw new Error('创建资料文件后未能读回');
    }
    if (options.afterInsert !== undefined) {
      await options.afterInsert(tx, created);
    }
    return created;
  });
}

export interface ListArchiveFilesFilter {
  readonly folderCodes: readonly string[];
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListArchiveFilesResult {
  readonly items: readonly ArchiveFileRecord[];
  readonly total: number;
}

/** 项目资料列表；日期按 UTC+8 的上传日期筛选，一级目录含其子目录文件。 */
export async function listArchiveFiles(
  db: Db,
  scope: ProjectScope,
  filter: ListArchiveFilesFilter,
  canSeeInternal: boolean,
): Promise<ListArchiveFilesResult> {
  const visibility = archiveVisibilitySql('df', '$6', canSeeInternal);
  const offset = (filter.page - 1) * filter.pageSize;
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM document_files df
     WHERE df.tenant_id = $1 AND df.project_id = $2
       AND df.folder_code = ANY($3::text[])
       AND ($4::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $4::date)
       AND ($5::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $5::date)
       AND ${visibility.sql}`,
    [
      scope.tenantId,
      scope.projectId,
      filter.folderCodes,
      filter.from ?? null,
      filter.to ?? null,
      visibility.value,
    ],
  );

  const result = await db.query<ArchiveFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.project_id = $2
       AND df.folder_code = ANY($3::text[])
       AND ($4::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $4::date)
       AND ($5::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $5::date)
       AND ${visibility.sql}
     ORDER BY df.created_at DESC, df.id
     LIMIT $7 OFFSET $8`,
    [
      scope.tenantId,
      scope.projectId,
      filter.folderCodes,
      filter.from ?? null,
      filter.to ?? null,
      visibility.value,
      filter.pageSize,
      offset,
    ],
  );

  return {
    items: result.rows.map(toArchiveFileRecord),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export interface ArchiveFolderCount {
  readonly folderCode: string;
  readonly count: number;
}

/** 目录当前用户可见文件数；调用方按一级目录汇总子目录。 */
export async function listArchiveFolderCounts(
  db: Db,
  scope: ProjectScope,
  canSeeInternal: boolean,
): Promise<readonly ArchiveFolderCount[]> {
  const visibility = archiveVisibilitySql('df', '$3', canSeeInternal);
  const result = await db.query<{ folder_code: string; count: number }>(
    `SELECT df.folder_code, count(*)::int AS count
     FROM document_files df
     WHERE df.tenant_id = $1 AND df.project_id = $2
       AND ${visibility.sql}
     GROUP BY df.folder_code`,
    [scope.tenantId, scope.projectId, visibility.value],
  );
  return result.rows.map((row) => ({ folderCode: row.folder_code, count: row.count }));
}

export interface ListArchiveImageFilesInput {
  readonly folderCode: string;
  readonly extension: string;
  readonly limit: number;
}

/**
 * 指定目录里某扩展名的最新文件（F-54 首页现场进度照片用）。
 * 仍走 `archiveVisibilitySql`，列表看不到的内部文件不会出现在首页轮播。
 */
export async function listArchiveImageFiles(
  db: Db,
  scope: ProjectScope,
  input: ListArchiveImageFilesInput,
  canSeeInternal: boolean,
): Promise<readonly ArchiveFileRecord[]> {
  const visibility = archiveVisibilitySql('df', '$5', canSeeInternal);
  const result = await db.query<ArchiveFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.project_id = $2
       AND df.folder_code = $3
       AND lower(df.extension) = lower($4)
       AND ${visibility.sql}
     ORDER BY df.created_at DESC, df.id
     LIMIT $6`,
    [
      scope.tenantId,
      scope.projectId,
      input.folderCode,
      input.extension,
      visibility.value,
      input.limit,
    ],
  );
  return result.rows.map(toArchiveFileRecord);
}

/** 单个文件；不存在、跨项目/跨公司或当前用户不可见一律 null。 */
export async function findArchiveFileById(
  db: Db,
  scope: ProjectScope,
  id: string,
  canSeeInternal: boolean,
): Promise<ArchiveFileRecord | null> {
  const visibility = archiveVisibilitySql('df', '$4', canSeeInternal);
  const result = await db.query<ArchiveFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.project_id = $2 AND df.id = $3
       AND ${visibility.sql}`,
    [scope.tenantId, scope.projectId, id, visibility.value],
  );
  const row = result.rows[0];
  return row === undefined ? null : toArchiveFileRecord(row);
}

/** 成功下载计数 +1；单条 UPDATE 即原子，计数失败时不发送文件。 */
export async function incrementArchiveDownloadCount(
  db: Db,
  scope: ProjectScope,
  id: string,
): Promise<void> {
  await db.query(
    `UPDATE document_files
     SET download_count = download_count + 1
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, id],
  );
}

/** 批量下载：按 id 取当前用户可见的文件；不可见、跨项目/跨公司的一律不返回（F-46）。 */
export async function findArchiveFilesByIds(
  db: Db,
  scope: ProjectScope,
  ids: readonly string[],
  canSeeInternal: boolean,
): Promise<readonly ArchiveFileRecord[]> {
  const visibility = archiveVisibilitySql('df', '$4', canSeeInternal);
  const result = await db.query<ArchiveFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.project_id = $2 AND df.id = ANY($3::uuid[])
       AND ${visibility.sql}
     ORDER BY df.created_at DESC, df.id`,
    [scope.tenantId, scope.projectId, ids, visibility.value],
  );
  return result.rows.map(toArchiveFileRecord);
}

/** 批量下载计数 +1：开始写 zip 前在同一个事务里一次更新（F-46）。 */
export async function incrementArchiveDownloadCounts(
  db: Db,
  scope: ProjectScope,
  ids: readonly string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query(
      `UPDATE document_files
       SET download_count = download_count + 1
       WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])`,
      [scope.tenantId, scope.projectId, ids],
    );
  });
}

/** 补偿删除：正式文件 rename 失败时把刚插入的元数据行删掉，避免留下无文件的记录。 */
export async function discardArchiveFileRecord(
  db: Db,
  scope: ProjectScope,
  id: string,
): Promise<void> {
  await db.query(
    `DELETE FROM document_files
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [scope.tenantId, scope.projectId, id],
  );
}

/** 删除文件的附加策略：权限点与业务前置条件由调用方声明。 */
export interface DeleteArchiveFilePolicy {
  /** 删除所需权限点；资料归档默认 project.archive.upload。 */
  readonly requiredPermission: string;
  /** 在已锁住 document_files 行、校验过上传者之后执行；不满足时抛 ArchiveFileError。 */
  readonly assertDeletable?: (
    tx: Db,
    file: { readonly id: string; readonly storageKey: string },
  ) => Promise<void>;
}

/**
 * 按调用方策略删除文件；先锁库行并校验可见性、上传者与业务前置条件，
 * 再删库行（事务内），提交后由调用方删磁盘文件。
 * F-52 危大暂存上传的取消删除复用这里，避免复制一套删除逻辑。
 */
export async function deleteArchiveFileWithPolicy(
  db: Db,
  scope: ProjectScope,
  id: string,
  actor: ArchiveFileActor,
  canSeeInternal: boolean,
  policy: DeleteArchiveFilePolicy,
): Promise<{ readonly storageKey: string }> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    const visibility = archiveVisibilitySql('df', '$4', canSeeInternal);
    const result = await tx.query<{ uploaded_by_user_id: string; storage_key: string }>(
      `SELECT df.uploaded_by_user_id, df.storage_key
       FROM document_files df
       WHERE df.tenant_id = $1 AND df.project_id = $2 AND df.id = $3
         AND ${visibility.sql}
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, id, visibility.value],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.notFound, '资料文件不存在');
    }
    if (
      row.uploaded_by_user_id !== actor.userId ||
      !actor.permissions.includes(policy.requiredPermission)
    ) {
      throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.forbidden, '只能删除本人上传的资料');
    }
    if (policy.assertDeletable !== undefined) {
      await policy.assertDeletable(tx, {
        id,
        storageKey: row.storage_key,
      });
    }

    await tx.query(
      `DELETE FROM document_files
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
      [scope.tenantId, scope.projectId, id],
    );
    return { storageKey: row.storage_key };
  });
}

/** 删除本人资料归档文件；先删库行（事务内），提交后由调用方删磁盘文件。 */
export async function deleteArchiveFile(
  db: Db,
  scope: ProjectScope,
  id: string,
  actor: ArchiveFileActor,
  canSeeInternal: boolean,
): Promise<{ readonly storageKey: string }> {
  return deleteArchiveFileWithPolicy(db, scope, id, actor, canSeeInternal, {
    requiredPermission: ARCHIVE_VISIBILITY.uploadPermission,
  });
}