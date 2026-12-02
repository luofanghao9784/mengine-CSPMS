/**
 * F-92 平台知识库文件仓储。
 *
 * 平台文件独立存放在 `platform_knowledge_files`，不写 `document_files`，
 * 因此与公司知识库、项目资料天然分开；公司端只读展示 kb270 下的平台文件。
 *
 * 文件类型白名单、公开方式取值与公司知识库保持一致（白名单不放宽），
 * 平台上传的公开方式只做展示，不参与可见性过滤。
 */

import type { KnowledgePublication } from './knowledge-files.ts';
import { containsLikePattern } from './archive-search.ts';
import type { Db } from './db.ts';

export interface PlatformKnowledgeFileRecord {
  readonly id: string;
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
  /** 平台文件没有来源项目，仅为与公司知识库的展示结构对齐。 */
  readonly sourceProjectId: null;
  readonly downloadCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface PlatformKnowledgeFileRow {
  id: string;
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
  download_count: number;
  created_at: Date;
  updated_at: Date;
}

const FILE_SELECT = `
  SELECT pf.id, pf.folder_code, pf.file_name, pf.original_name,
         pf.extension, pf.mime_type, pf.size_bytes, pf.sha256, pf.storage_key,
         pf.publication, pf.keywords, pf.uploaded_by_user_id,
         u.display_name AS uploaded_by_display_name,
         pf.download_count, pf.created_at, pf.updated_at
  FROM platform_knowledge_files pf
  INNER JOIN users u ON u.id = pf.uploaded_by_user_id`;

function toPlatformKnowledgeFileRecord(row: PlatformKnowledgeFileRow): PlatformKnowledgeFileRecord {
  return {
    id: row.id,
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
    sourceProjectId: null,
    downloadCount: row.download_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readPlatformKnowledgeFileById(
  db: Db,
  id: string,
): Promise<PlatformKnowledgeFileRecord | null> {
  const result = await db.query<PlatformKnowledgeFileRow>(
    `${FILE_SELECT}
     WHERE pf.id = $1`,
    [id],
  );
  const row = result.rows[0];
  return row === undefined ? null : toPlatformKnowledgeFileRecord(row);
}

export interface CreatePlatformKnowledgeFileInput {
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
}

export async function createPlatformKnowledgeFile(
  db: Db,
  input: CreatePlatformKnowledgeFileInput,
): Promise<PlatformKnowledgeFileRecord> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO platform_knowledge_files
       (folder_code, file_name, original_name, extension, mime_type, size_bytes, sha256,
        storage_key, publication, keywords, uploaded_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id`,
    [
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
    throw new Error('创建平台知识库文件失败：没有返回 id');
  }
  const created = await readPlatformKnowledgeFileById(db, id);
  if (created === null) {
    throw new Error('创建平台知识库文件后未能读回');
  }
  return created;
}

export interface ListPlatformKnowledgeFilesFilter {
  readonly folderCodes: readonly string[];
  readonly from?: string;
  readonly to?: string;
  readonly keyword?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListPlatformKnowledgeFilesResult {
  readonly items: readonly PlatformKnowledgeFileRecord[];
  readonly total: number;
}

/** 平台知识库列表：日期按 UTC+8 上传日期筛选；关键词按文件名做字面 ILIKE。 */
export async function listPlatformKnowledgeFiles(
  db: Db,
  filter: ListPlatformKnowledgeFilesFilter,
): Promise<ListPlatformKnowledgeFilesResult> {
  const keyword = filter.keyword === undefined ? null : containsLikePattern(filter.keyword);
  const offset = (filter.page - 1) * filter.pageSize;
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM platform_knowledge_files pf
     WHERE pf.folder_code = ANY($1::text[])
       AND ($2::date IS NULL OR (pf.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $2::date)
       AND ($3::date IS NULL OR (pf.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $3::date)
       AND ($4::text IS NULL OR pf.file_name ILIKE $4 ESCAPE '\\')`,
    [filter.folderCodes, filter.from ?? null, filter.to ?? null, keyword],
  );
  const result = await db.query<PlatformKnowledgeFileRow>(
    `${FILE_SELECT}
     WHERE pf.folder_code = ANY($1::text[])
       AND ($2::date IS NULL OR (pf.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $2::date)
       AND ($3::date IS NULL OR (pf.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $3::date)
       AND ($4::text IS NULL OR pf.file_name ILIKE $4 ESCAPE '\\')
     ORDER BY pf.created_at DESC, pf.id
     LIMIT $5 OFFSET $6`,
    [
      filter.folderCodes,
      filter.from ?? null,
      filter.to ?? null,
      keyword,
      filter.pageSize,
      offset,
    ],
  );
  return {
    items: result.rows.map(toPlatformKnowledgeFileRecord),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export interface PlatformKnowledgeFolderCount {
  readonly folderCode: string;
  readonly count: number;
}

/** 平台知识库各目录文件数。 */
export async function listPlatformKnowledgeFolderCounts(
  db: Db,
): Promise<readonly PlatformKnowledgeFolderCount[]> {
  const result = await db.query<{ folder_code: string; count: number }>(
    `SELECT folder_code, count(*)::int AS count
     FROM platform_knowledge_files
     GROUP BY folder_code`,
  );
  return result.rows.map((row) => ({ folderCode: row.folder_code, count: row.count }));
}

/** 单个目录的平台文件数；公司端只用它统计 kb270。 */
export async function countPlatformKnowledgeFilesInFolder(
  db: Db,
  folderCode: string,
): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM platform_knowledge_files
     WHERE folder_code = $1`,
    [folderCode],
  );
  return result.rows[0]?.count ?? 0;
}

export async function findPlatformKnowledgeFileById(
  db: Db,
  id: string,
): Promise<PlatformKnowledgeFileRecord | null> {
  return readPlatformKnowledgeFileById(db, id);
}

/** 成功下载计数 +1。 */
export async function incrementPlatformKnowledgeDownloadCount(
  db: Db,
  id: string,
): Promise<void> {
  await db.query(
    `UPDATE platform_knowledge_files
     SET download_count = download_count + 1
     WHERE id = $1`,
    [id],
  );
}

/** 平台管理员删除平台文件；文件不存在时返回 null。 */
export async function deletePlatformKnowledgeFile(
  db: Db,
  id: string,
): Promise<{ readonly storageKey: string } | null> {
  const result = await db.query<{ storage_key: string }>(
    `DELETE FROM platform_knowledge_files
     WHERE id = $1
     RETURNING storage_key`,
    [id],
  );
  const row = result.rows[0];
  return row === undefined ? null : { storageKey: row.storage_key };
}