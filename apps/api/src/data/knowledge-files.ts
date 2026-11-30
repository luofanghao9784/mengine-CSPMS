/**
 * 公司知识库文件仓储（F-49）。
 *
 * 与项目资料共用 `document_files`，用 `scope_kind = 'tenant'` 区分，`project_id` 为空；
 * 项目「规范查询」上传时额外记录 `source_project_id`（来源项目）。
 *
 * 可见范围（我方口径，立达公开方式的可见性语义未获取）：
 * - 本公司内部成员看本公司全部知识库文件；
 * - 公开方式（普通/内部/公开/公司公开）只做展示与选择，不参与可见性过滤；
 * - 外部联系人与跨公司一律看不到。
 */

import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import { tenantScopeOf } from '../permissions/scope.ts';
import { containsLikePattern } from './archive-search.ts';
import type { Db } from './db.ts';

export const KNOWLEDGE_PUBLICATIONS = [
  'kb_normal',
  'kb_internal',
  'kb_public',
  'kb_company',
] as const;
export type KnowledgePublication = (typeof KNOWLEDGE_PUBLICATIONS)[number];

/** 立达存储值 0/1/2/3 依次对应普通/内部/公开/公司公开。 */
export const KNOWLEDGE_PUBLICATION_LABELS: Readonly<Record<KnowledgePublication, string>> = {
  kb_normal: '普通',
  kb_internal: '内部',
  kb_public: '公开',
  kb_company: '公司公开',
};

export const KNOWLEDGE_FILE_ERROR_CODES = {
  notFound: 'KNOWLEDGE_FILE_NOT_FOUND',
  forbidden: 'KNOWLEDGE_FILE_FORBIDDEN',
} as const;

export type KnowledgeFileErrorCode =
  (typeof KNOWLEDGE_FILE_ERROR_CODES)[keyof typeof KNOWLEDGE_FILE_ERROR_CODES];

export class KnowledgeFileError extends Error {
  readonly code: KnowledgeFileErrorCode;

  constructor(code: KnowledgeFileErrorCode, message: string) {
    super(message);
    this.name = 'KnowledgeFileError';
    this.code = code;
  }
}

export interface KnowledgeFileRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly folderCode: string;
  readonly fileName: string;
  readonly originalName: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly publication: KnowledgePublication;
  readonly keywords: readonly string[];
  readonly uploadedByUserId: string;
  readonly uploadedByName: string;
  readonly sourceProjectId: string | null;
  readonly downloadCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface KnowledgeFileRow {
  id: string;
  tenant_id: string;
  folder_code: string;
  file_name: string;
  original_name: string;
  extension: string;
  mime_type: string;
  size_bytes: string;
  sha256: string;
  storage_key: string;
  publication: KnowledgePublication;
  keywords: string[];
  uploaded_by_user_id: string;
  uploaded_by_display_name: string;
  source_project_id: string | null;
  download_count: number;
  created_at: Date;
  updated_at: Date;
}

const FILE_SELECT = `
  SELECT df.id, df.tenant_id, df.folder_code, df.file_name, df.original_name,
         df.extension, df.mime_type, df.size_bytes, df.sha256, df.storage_key,
         df.publication, df.keywords, df.uploaded_by_user_id,
         u.display_name AS uploaded_by_display_name, df.source_project_id,
         df.download_count, df.created_at, df.updated_at
  FROM document_files df
  INNER JOIN users u ON u.id = df.uploaded_by_user_id`;

function toKnowledgeFileRecord(row: KnowledgeFileRow): KnowledgeFileRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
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
    sourceProjectId: row.source_project_id,
    downloadCount: row.download_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readKnowledgeFileById(
  db: Db,
  scope: TenantScope,
  id: string,
): Promise<KnowledgeFileRecord | null> {
  const result = await db.query<KnowledgeFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.scope_kind = 'tenant' AND df.id = $2`,
    [scope.tenantId, id],
  );
  const row = result.rows[0];
  return row === undefined ? null : toKnowledgeFileRecord(row);
}

export interface CreateKnowledgeFileInput {
  readonly folderCode: string;
  readonly fileName: string;
  readonly originalName: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly publication: KnowledgePublication;
  readonly keywords: readonly string[];
  readonly uploadedByUserId: string;
  readonly sourceProjectId?: string;
}

async function insertKnowledgeFile(
  db: Db,
  scope: TenantScope,
  input: CreateKnowledgeFileInput,
): Promise<KnowledgeFileRecord> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO document_files
       (tenant_id, scope_kind, project_id, source_project_id, folder_code, file_name,
        original_name, extension, mime_type, size_bytes, sha256, storage_key,
        publication, keywords, uploaded_by_user_id)
     VALUES ($1, 'tenant', NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      scope.tenantId,
      input.sourceProjectId ?? null,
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
    throw new Error('创建知识库文件失败：没有返回 id');
  }
  const created = await readKnowledgeFileById(db, scope, id);
  if (created === null) {
    throw new Error('创建知识库文件后未能读回');
  }
  return created;
}

/** 公司知识库上传：不记录来源项目。 */
export async function createKnowledgeFile(
  db: Db,
  scope: TenantScope,
  input: Omit<CreateKnowledgeFileInput, 'sourceProjectId'>,
): Promise<KnowledgeFileRecord> {
  return insertKnowledgeFile(db, scope, input);
}

/** 项目「规范查询」上传：文件归公司知识库，记录来源项目。 */
export async function createProjectKnowledgeFile(
  db: Db,
  scope: ProjectScope,
  input: Omit<CreateKnowledgeFileInput, 'sourceProjectId'>,
): Promise<KnowledgeFileRecord> {
  return insertKnowledgeFile(
    db,
    tenantScopeOf(scope),
    { ...input, sourceProjectId: scope.projectId },
  );
}

export interface ListKnowledgeFilesFilter {
  readonly folderCodes: readonly string[];
  readonly from?: string;
  readonly to?: string;
  readonly keyword?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListKnowledgeFilesResult {
  readonly items: readonly KnowledgeFileRecord[];
  readonly total: number;
}

/** 知识库列表：日期按 UTC+8 上传日期筛选；关键词按文件名做字面 ILIKE。 */
export async function listKnowledgeFiles(
  db: Db,
  scope: TenantScope,
  filter: ListKnowledgeFilesFilter,
): Promise<ListKnowledgeFilesResult> {
  const keyword = filter.keyword === undefined ? null : containsLikePattern(filter.keyword);
  const offset = (filter.page - 1) * filter.pageSize;
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM document_files df
     WHERE df.tenant_id = $1 AND df.scope_kind = 'tenant'
       AND df.folder_code = ANY($2::text[])
       AND ($3::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $3::date)
       AND ($4::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $4::date)
       AND ($5::text IS NULL OR df.file_name ILIKE $5 ESCAPE '\\')`,
    [scope.tenantId, filter.folderCodes, filter.from ?? null, filter.to ?? null, keyword],
  );
  const result = await db.query<KnowledgeFileRow>(
    `${FILE_SELECT}
     WHERE df.tenant_id = $1 AND df.scope_kind = 'tenant'
       AND df.folder_code = ANY($2::text[])
       AND ($3::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $3::date)
       AND ($4::date IS NULL OR (df.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $4::date)
       AND ($5::text IS NULL OR df.file_name ILIKE $5 ESCAPE '\\')
     ORDER BY df.created_at DESC, df.id
     LIMIT $6 OFFSET $7`,
    [
      scope.tenantId,
      filter.folderCodes,
      filter.from ?? null,
      filter.to ?? null,
      keyword,
      filter.pageSize,
      offset,
    ],
  );
  return {
    items: result.rows.map(toKnowledgeFileRecord),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export interface KnowledgeFolderCount {
  readonly folderCode: string;
  readonly count: number;
}

/** 各知识库目录的文件数（公司内全部成员一致，公开方式不参与过滤）。 */
export async function listKnowledgeFolderCounts(
  db: Db,
  scope: TenantScope,
): Promise<readonly KnowledgeFolderCount[]> {
  const result = await db.query<{ folder_code: string; count: number }>(
    `SELECT df.folder_code, count(*)::int AS count
     FROM document_files df
     WHERE df.tenant_id = $1 AND df.scope_kind = 'tenant'
     GROUP BY df.folder_code`,
    [scope.tenantId],
  );
  return result.rows.map((row) => ({ folderCode: row.folder_code, count: row.count }));
}

/** 单个知识库文件；跨公司或不是知识库文件一律 null。 */
export async function findKnowledgeFileById(
  db: Db,
  scope: TenantScope,
  id: string,
): Promise<KnowledgeFileRecord | null> {
  return readKnowledgeFileById(db, scope, id);
}

/** 成功下载计数 +1。 */
export async function incrementKnowledgeDownloadCount(
  db: Db,
  scope: TenantScope,
  id: string,
): Promise<void> {
  await db.query(
    `UPDATE document_files
     SET download_count = download_count + 1
     WHERE tenant_id = $1 AND scope_kind = 'tenant' AND id = $2`,
    [scope.tenantId, id],
  );
}

export interface KnowledgeDeleteActor {
  readonly userId: string;
  /** 是否有公司级 `company.knowledge.manage`。 */
  readonly canManage: boolean;
  /** 当前项目是否有 `project.archive.upload`；只有该权限才能删本人上传的文件。 */
  readonly canDeleteOwn: boolean;
}

/** 删除知识库文件；公司 manage 可删任意文件，项目页只能删本人上传的。 */
export async function deleteKnowledgeFile(
  db: Db,
  scope: TenantScope,
  id: string,
  actor: KnowledgeDeleteActor,
): Promise<{ readonly storageKey: string }> {
  return db.transaction(async (tx) => {
    const result = await tx.query<{ uploaded_by_user_id: string; storage_key: string }>(
      `SELECT uploaded_by_user_id, storage_key
       FROM document_files
       WHERE tenant_id = $1 AND scope_kind = 'tenant' AND id = $2
       FOR UPDATE`,
      [scope.tenantId, id],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new KnowledgeFileError(KNOWLEDGE_FILE_ERROR_CODES.notFound, '知识库文件不存在');
    }
    if (!actor.canManage && !(actor.canDeleteOwn && row.uploaded_by_user_id === actor.userId)) {
      throw new KnowledgeFileError(
        KNOWLEDGE_FILE_ERROR_CODES.forbidden,
        '只能删除本人上传的知识库文件',
      );
    }
    await tx.query(
      `DELETE FROM document_files
       WHERE tenant_id = $1 AND scope_kind = 'tenant' AND id = $2`,
      [scope.tenantId, id],
    );
    return { storageKey: row.storage_key };
  });
}