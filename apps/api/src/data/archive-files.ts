/** 项目资料的读写、单位授权和目录计数。 */
import { PARTY_ACCESS_ARCHIVE, PARTY_ACCESS_HOME } from '@mengine/shared';
import type { RequestAccess } from '../permissions/request-access.ts';
import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { dailyRecordVisibility } from './daily-record-visibility.ts';

const PARTY_MEMBERS = `FROM project_members pm
  JOIN project_parties pp ON pp.tenant_id=pm.tenant_id AND pp.project_id=pm.project_id AND pp.party_id=pm.party_id
  JOIN parties p ON p.tenant_id=pm.tenant_id AND p.id=pm.party_id
  JOIN tenant_members tm ON tm.tenant_id=pm.tenant_id AND tm.id=pm.tenant_member_id AND tm.party_id=p.id
  JOIN users recipient ON recipient.id=tm.user_id
  WHERE pm.is_active AND pm.position='external' AND tm.kind='external' AND tm.is_active AND tm.deleted_at IS NULL
    AND p.is_active AND p.deleted_at IS NULL AND recipient.is_active
    AND ((p.type IN ('authority','owner') AND (tm.party_access IS NULL OR (tm.party_access & ${PARTY_ACCESS_ARCHIVE})<>0))
      OR (p.type='contractor' AND (tm.party_access IS NULL OR (tm.party_access & ${PARTY_ACCESS_HOME})<>0)))`;

export const ARCHIVE_PUBLICATIONS = ['public', 'internal', 'specific'] as const;
export type ArchivePublication = (typeof ARCHIVE_PUBLICATIONS)[number];

export const ARCHIVE_VISIBILITY = {
  /** 允许查看内部文件的成员能看到本项目所有公开范围。 */
  internalPermission: 'project.record.view',
  /** 路由守卫要求的查看权限。 */
  viewPermission: 'project.archive.view',
  /** 上传与删除本人文件要求的权限。 */
  uploadPermission: 'project.archive.upload',
} as const;

/** true 是可见内部资料的项目人员。外部账号按实际成员关系校验，施工单位只收指定文件。 */
export type ArchiveViewer = boolean | { userId: string } | { memberId: string; inbox?: boolean };

export function archiveViewer(access: RequestAccess | undefined): ArchiveViewer {
  if (access?.permissions.includes(ARCHIVE_VISIBILITY.internalPermission)) {
    return access.permissions.includes('project.approval.view') ? true : { userId: access.userId };
  }
  if (access?.memberId && access.permissions.includes(ARCHIVE_VISIBILITY.viewPermission)) {
    return { memberId: access.memberId };
  }
  return false;
}

export async function archiveParties(db: Db, scope: ProjectScope) {
  const result = await db.query<{ id: string; name: string; type: string }>(
    `SELECT DISTINCT p.id, p.name, p.type ${PARTY_MEMBERS}
     AND pm.tenant_id=$1 AND pm.project_id=$2 ORDER BY p.type,p.name,p.id`,
    [scope.tenantId, scope.projectId]);
  return result.rows;
}

/** 所有资料读路径统一使用此条件，收件箱不授予资料库浏览权限。 */
export function archiveVisibilitySql(
  alias: string,
  scope: ProjectScope | TenantScope,
  placeholder: string,
  viewer: ArchiveViewer,
): { sql: string; value: boolean | string } {
  if (!scope.tenantId || (scope.kind === 'project' && !scope.projectId)) {
    throw new Error('资料可见性校验缺少公司或项目范围');
  }
  if (typeof viewer === 'boolean') {
    return {
      sql: `(${alias}.publication = 'public' OR (${placeholder}::boolean AND ${alias}.publication IN ('internal','specific')))`,
      value: viewer,
    };
  }
  if ('userId' in viewer) {
    // 自动归档的记录附件也必须核对来源，不能从资料检索或下载入口绕过记录权限。
    return {
      sql: `(${alias}.publication IN ('public','internal','specific') AND NOT EXISTS (
        SELECT 1 FROM record_attachments a
        JOIN daily_records d ON d.tenant_id=a.tenant_id AND d.project_id=a.project_id AND d.id=a.daily_record_id
        WHERE a.id=${alias}.source_record_attachment_id AND a.tenant_id=${alias}.tenant_id
          AND a.project_id=${alias}.project_id AND NOT ${dailyRecordVisibility(placeholder, false)}
      ))`,
      value: viewer.userId,
    };
  }
  const specific = `(${alias}.publication='specific' AND EXISTS (
    SELECT 1 ${PARTY_MEMBERS}
      AND pm.tenant_id=${alias}.tenant_id AND pm.project_id=${alias}.project_id AND tm.id=${placeholder}::uuid
      AND pm.party_id=ANY(${alias}.shared_party_ids)
      AND ${viewer.inbox ? "p.type='contractor'" : "p.type<>'contractor'"}))`;
  return { sql: viewer.inbox ? specific : `(${alias}.publication='public' OR ${specific})`, value: viewer.memberId };
}

export async function receivedArchiveFiles(db: Db, scope: ProjectScope, memberId: string) {
  const visible = archiveVisibilitySql('df', scope, '$3', { memberId, inbox: true });
  const result = await db.query(
    `SELECT df.id,df.file_name AS "fileName",df.extension,df.created_at AS "uploadedAt"
     FROM document_files df WHERE df.tenant_id=$1 AND df.project_id=$2 AND ${visible.sql}
     ORDER BY df.created_at DESC,df.id`, [scope.tenantId, scope.projectId, visible.value]);
  return result.rows;
}

export function canDeleteArchiveFile(
  record: Pick<ArchiveFileRecord, 'uploadedByUserId' | 'generated'>,
  actor: ArchiveFileActor,
): boolean {
  return (
    !record.generated && record.uploadedByUserId === actor.userId &&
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
  recipients: 'ARCHIVE_INVALID_RECIPIENTS',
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
  readonly generated?: boolean;
  readonly closedHazard: boolean;
  readonly sharedPartyIds: string[];
  readonly canChangePublication: boolean;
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
  readonly remark?: string;
  readonly keywords: readonly string[];
  readonly uploadedByUserId: string;
  readonly uploadedByName: string;
  readonly downloadCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface ArchiveFileRow {
  generated: boolean;
  closed_hazard: boolean;
  shared_party_ids: string[];
  manual: boolean;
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
  remark: string | null;
  keywords: string[];
  uploaded_by_user_id: string;
  uploaded_by_display_name: string;
  download_count: number;
  created_at: Date;
  updated_at: Date;
}

const FILE_SELECT = `
  SELECT df.generated_key IS NOT NULL AS generated, df.shared_party_ids,
         EXISTS (SELECT 1 FROM hazard_attachments ha
           JOIN hazard_projects h ON h.tenant_id=ha.tenant_id AND h.project_id=ha.project_id AND h.id=ha.hazard_id
           WHERE ha.document_file_id=df.id AND h.closed_at IS NOT NULL) AS closed_hazard,
         df.generated_key IS NULL AND df.extension <> 'xlsx' AND df.source_record_attachment_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM hazard_attachments ha WHERE ha.document_file_id=df.id)
           AND NOT EXISTS (SELECT 1 FROM hazard_upload_staging hs WHERE hs.document_file_id=df.id) AS manual,
         df.id, df.tenant_id, df.project_id, df.folder_code, df.file_name,
         df.original_name, df.extension, df.mime_type, df.size_bytes, df.sha256,
         df.storage_key, df.publication, df.remark, df.keywords, df.uploaded_by_user_id,
         u.display_name AS uploaded_by_display_name, df.download_count,
         df.created_at, df.updated_at
  FROM document_files df
  INNER JOIN users u ON u.id = df.uploaded_by_user_id`;

function toArchiveFileRecord(row: ArchiveFileRow): ArchiveFileRecord {
  return {
    id: row.id,
    generated: row.generated,
    closedHazard: row.closed_hazard,
    sharedPartyIds: row.shared_party_ids,
    canChangePublication: row.manual,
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
    ...(row.remark ? { remark: row.remark } : {}),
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
  readonly sharedPartyIds?: readonly string[];
  readonly contentText?: string;
  readonly remark?: string;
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
  readonly ledgerSeries?: string;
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
  return db.transaction(tx => createArchiveFileInTransaction(tx, scope, input, options));
}

export async function createArchiveFileInTransaction(
  tx: Db,
  scope: ProjectScope,
  input: CreateArchiveFileInput,
  options: CreateArchiveFileOptions,
): Promise<ArchiveFileRecord> {
  await lockWritableProject(tx, scope);
  await validateRecipients(tx, scope, input.publication, input.sharedPartyIds ?? []);
  // 持有项目锁后再比对本次筛选的最新版，避免并发重复，也保留内容回退形成的新版本。
  let generatedKey: string | null = null;
  if (options.ledgerSeries) {
    const prefix = `ledger/${options.ledgerSeries}/`;
    const latest = await tx.query<{ id: string; sha256: string }>(
      `SELECT id, sha256 FROM document_files
       WHERE tenant_id = $1 AND project_id = $2 AND folder_code = $3
         AND starts_with(generated_key, $4) AND publication = 'internal'
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [scope.tenantId, scope.projectId, input.folderCode, prefix],
    );
    const previous = latest.rows[0];
    if (previous?.sha256 === input.sha256) {
      const existing = await findArchiveFileById(tx, scope, previous.id, true);
      if (existing) return existing;
    }
    generatedKey = prefix + input.storageKey;
  }
  const created = await insertArchiveFile(tx, scope, input, generatedKey);
  if (options.afterInsert !== undefined) {
    await options.afterInsert(tx, created);
  }
  return created;
}

/* 调用方持有可写项目行锁。日志重生成沿用文件 ID，不覆盖同名手工文件。 */
export async function insertArchiveFile(
  tx: Db,
  scope: ProjectScope,
  input: CreateArchiveFileInput,
  generatedKey: string | null = null,
): Promise<ArchiveFileRecord> {
  const result = await tx.query<{ id: string }>(
    `INSERT INTO document_files
       (tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
        extension, mime_type, size_bytes, sha256, storage_key, publication,
        keywords, uploaded_by_user_id, generated_key, shared_party_ids, content_text, remark)
     VALUES ($1, 'project', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::uuid[], $16, $17)
     ON CONFLICT (tenant_id, project_id, folder_code, generated_key)
       WHERE generated_key IS NOT NULL
     DO UPDATE SET size_bytes = EXCLUDED.size_bytes, sha256 = EXCLUDED.sha256,
                   storage_key = EXCLUDED.storage_key, updated_at = NOW(),
                   content_text = EXCLUDED.content_text, uploaded_by_user_id = EXCLUDED.uploaded_by_user_id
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
      generatedKey,
      input.sharedPartyIds ?? [],
      input.contentText ?? null,
      input.remark ?? null,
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
  return created;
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
  canSeeInternal: ArchiveViewer,
): Promise<ListArchiveFilesResult> {
  const visibility = archiveVisibilitySql('df', scope, '$6', canSeeInternal);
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
  canSeeInternal: ArchiveViewer,
): Promise<readonly ArchiveFolderCount[]> {
  const visibility = archiveVisibilitySql('df', scope, '$3', canSeeInternal);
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
  readonly extensions: readonly string[];
  readonly limit: number;
}

/**
 * 指定目录里符合图片格式的最新文件（F-54 首页现场进度照片用）。
 * 仍走 `archiveVisibilitySql`，列表看不到的内部文件不会出现在首页轮播。
 */
export async function listArchiveImageFiles(
  db: Db,
  scope: ProjectScope,
  input: ListArchiveImageFilesInput,
  canSeeInternal: ArchiveViewer,
): Promise<readonly ArchiveFileRecord[]> {
  const visibility = archiveVisibilitySql('df', scope, '$5', canSeeInternal);
  const result = await db.query<ArchiveFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.project_id = $2
       AND df.folder_code = $3
       AND lower(df.extension) = ANY($4::text[])
       AND ${visibility.sql}
     ORDER BY df.created_at DESC, df.id
     LIMIT $6`,
    [
      scope.tenantId,
      scope.projectId,
      input.folderCode,
      input.extensions,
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
  canSeeInternal: ArchiveViewer,
): Promise<ArchiveFileRecord | null> {
  const visibility = archiveVisibilitySql('df', scope, '$4', canSeeInternal);
  const result = await db.query<ArchiveFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.project_id = $2 AND df.id = $3
       AND ${visibility.sql}`,
    [scope.tenantId, scope.projectId, id, visibility.value],
  );
  const row = result.rows[0];
  return row === undefined ? null : toArchiveFileRecord(row);
}

/** 预览管理只加载当前项目、当前成员可见的原件版本。 */
export async function listArchivePreviewFiles(db: Db, scope: ProjectScope, viewer: ArchiveViewer) {
  const visibility = archiveVisibilitySql('df', scope, '$3', viewer);
  const result = await db.query<Pick<ArchiveFileRecord, 'id' | 'originalName' | 'extension' | 'storageKey' | 'sha256'>>(
    `SELECT df.id, df.original_name AS "originalName", df.extension,
            df.storage_key AS "storageKey", df.sha256
     FROM document_files df
     WHERE df.tenant_id = $1 AND df.project_id = $2 AND ${visibility.sql}
     ORDER BY df.created_at DESC, df.id`,
    [scope.tenantId, scope.projectId, visibility.value],
  );
  return result.rows;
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
  canSeeInternal: ArchiveViewer,
): Promise<readonly ArchiveFileRecord[]> {
  const visibility = archiveVisibilitySql('df', scope, '$4', canSeeInternal);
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
  canSeeInternal: ArchiveViewer,
  policy: DeleteArchiveFilePolicy,
): Promise<{ readonly storageKey: string }> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    const visibility = archiveVisibilitySql('df', scope, '$4', canSeeInternal);
    const result = await tx.query<{ uploaded_by_user_id: string; storage_key: string; generated_key: string | null }>(
      `SELECT df.uploaded_by_user_id, df.storage_key, df.generated_key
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
    const closed = await tx.query(
      `SELECT 1 FROM hazard_attachments a
       JOIN hazard_projects h ON h.tenant_id=a.tenant_id AND h.project_id=a.project_id AND h.id=a.hazard_id
       WHERE a.tenant_id=$1 AND a.project_id=$2 AND a.document_file_id=$3 AND h.closed_at IS NOT NULL`,
      [scope.tenantId, scope.projectId, id],
    );
    if (closed.rows.length) {
      throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.forbidden, '已销项工程的附件不能删除');
    }
    if (row.generated_key !== null) {
      throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.forbidden, '系统生成的审批资料不能手动删除');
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
  canSeeInternal: ArchiveViewer,
): Promise<{ readonly storageKey: string }> {
  return deleteArchiveFileWithPolicy(db, scope, id, actor, canSeeInternal, {
    requiredPermission: ARCHIVE_VISIBILITY.uploadPermission,
  });
}

async function validateRecipients(
  tx: Db, scope: ProjectScope, publication: ArchivePublication, ids: readonly string[],
): Promise<void> {
  if (publication !== 'specific' && ids.length === 0) return;
  if (publication !== 'specific' || ids.length === 0 || ids.length > 50 || new Set(ids).size !== ids.length) {
    throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.recipients, '特定公开须选择 1 至 50 家不同的单位');
  }
  const parties = await archiveParties(tx, scope);
  if (!ids.every((id) => parties.some((party) => party.id === id))) {
    throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.recipients, '所选单位无有效的项目接收账号，请重新选择');
  }
}

/** 仅上传人能变更手工文件的共享范围，业务流程产生的内部文件不能改为公开。 */
export async function changeArchivePublication(
  db: Db, scope: ProjectScope, id: string, actor: ArchiveFileActor, publication: ArchivePublication,
  ids: readonly string[],
): Promise<ArchiveFileRecord> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    const file = await readArchiveFileById(tx, scope, id);
    if (!file) throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.notFound, '资料不存在');
    if (!file.canChangePublication || !canDeleteArchiveFile(file, actor)) {
      throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.forbidden, '无权修改该资料的公开范围');
    }
    await validateRecipients(tx, scope, publication, ids);
    await tx.query(
      `UPDATE document_files SET publication=$4, shared_party_ids=$5::uuid[]
       WHERE tenant_id=$1 AND project_id=$2 AND id=$3`, [scope.tenantId, scope.projectId, id, publication, ids]);
    const updated = await readArchiveFileById(tx, scope, id);
    if (!updated) throw new ArchiveFileError(ARCHIVE_FILE_ERROR_CODES.notFound, '资料不存在');
    return updated;
  });
}
