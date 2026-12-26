/**
 * F-92 平台知识库文件仓储。
 *
 * 平台文件独立存放在 `platform_knowledge_files`，不写 `document_files`，
 * 因此与公司知识库、项目资料天然分开；国标共享和定向发文分别校验。
 *
 * 文件类型白名单、公开方式取值与公司知识库保持一致；
 * 平台上传的公开方式只做展示，不参与可见性过滤。
 */

import type { KnowledgePublication } from './knowledge-files.ts';
import { containsLikePattern } from './archive-search.ts';
import { IssueError } from './knowledge-issues.ts';
import type { Db } from './db.ts';

export interface PlatformKnowledgeFileRecord {
  readonly issue?: { version: number; active: boolean; total: number; read: number; due: number;
    sentAt?: string; confirmed?: boolean | null; dueOn?: string | null; reviewOn?: string | null };
  readonly receipt?: { version: number; readAt: string | null; readerName: string | null; dueOn: string | null; overdue: boolean | null };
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
  issue: PlatformKnowledgeFileRecord['issue'] | null;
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

function fileSelect(delivery = false) {
  return `
  SELECT pf.id, pf.folder_code, pf.file_name, pf.original_name,
         pf.extension, pf.mime_type, pf.size_bytes, pf.sha256, pf.storage_key,
         pf.publication, pf.keywords, pf.uploaded_by_user_id,
         u.display_name AS uploaded_by_display_name,
         pf.download_count, pf.created_at, pf.updated_at,
         (SELECT json_build_object('version',i.version,'active',i.ended_at IS NULL,
                   'total',count(*),'read',count(r.read_at),
                   'due',count(*) FILTER (WHERE d.needs_followup)
                   ${delivery ? `, 'sentAt',delivery.sent_at,'confirmed',delivery.confirmed,
                     'dueOn',delivery.due_on,'reviewOn',delivery.review_on` : ''})
            FROM platform_knowledge_issues i JOIN platform_knowledge_recipients r ON r.issue_id=i.id
            LEFT JOIN platform_knowledge_delivery d ON d.recipient_id=r.id
           WHERE i.file_id=pf.id GROUP BY i.id ORDER BY i.version DESC LIMIT 1) AS issue
  FROM platform_knowledge_files pf
  INNER JOIN users u ON u.id = pf.uploaded_by_user_id`;
}

function toPlatformKnowledgeFileRecord(row: PlatformKnowledgeFileRow): PlatformKnowledgeFileRecord {
  return {
    id: row.id,
    issue: row.issue ?? undefined,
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
    `${fileSelect()}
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

// 只跟进当前有效版本中仍有启用公司未确认的文件，按文件去重。
export const PENDING_ISSUES = `SELECT file_id,bool_or(needs_followup) AS due
  FROM platform_knowledge_delivery WHERE pending GROUP BY file_id`;

export async function deliveryCompanies(db: Db) {
  const result = await db.query<{ id: string; name: string; total: number }>(
    `SELECT DISTINCT t.id,t.name,counts.total FROM platform_knowledge_delivery d JOIN tenants t ON t.id=d.tenant_id
     CROSS JOIN (SELECT count(DISTINCT file_id)::int AS total FROM platform_knowledge_delivery) counts
     ORDER BY t.name,t.id`,
  );
  return { total: result.rows[0]?.total ?? 0, companies: result.rows.map(({ id,name }) => ({ id,name })) };
}

export interface ListPlatformKnowledgeFilesFilter {
  readonly delivery?: 'issued' | 'pending' | 'follow';
  readonly tenantId?: string;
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

/** 平台知识库列表：日期按 UTC+8 上传日期或实际送达日期筛选；关键词按文件名做字面 ILIKE。 */
export async function listPlatformKnowledgeFiles(
  db: Db,
  filter: ListPlatformKnowledgeFilesFilter,
): Promise<ListPlatformKnowledgeFilesResult> {
  const keyword = filter.keyword === undefined ? null : containsLikePattern(filter.keyword);
  const offset = (filter.page - 1) * filter.pageSize;
  const delivery = filter.delivery;
  const match = delivery === 'follow' ? 'AND d.needs_followup' : delivery === 'pending' ? 'AND d.pending' : '';
  const params = [filter.folderCodes, filter.from ?? null, filter.to ?? null, keyword];
  if (delivery) params.push(filter.tenantId ?? null);
  const sent = delivery ? `JOIN LATERAL (
    SELECT max(d.sent_at) AS sent_at, bool_or(d.needs_followup) AS due,
           min(d.due_on) FILTER (WHERE d.pending) AS due_on,
           min(d.review_on) FILTER (WHERE d.pending) AS review_on,
           CASE WHEN $5::uuid IS NOT NULL THEN bool_or(d.read_at IS NOT NULL) END AS confirmed
    FROM platform_knowledge_delivery d
    WHERE d.file_id=pf.id AND ($5::uuid IS NULL OR d.tenant_id=$5) ${match}
      AND ($2::date IS NULL OR (d.sent_at AT TIME ZONE 'Asia/Shanghai')::date >= $2)
      AND ($3::date IS NULL OR (d.sent_at AT TIME ZONE 'Asia/Shanghai')::date <= $3)
    HAVING count(*)>0
  ) delivery ON true` : '';
  const date = delivery ? 'delivery.sent_at' : 'pf.created_at';
  const where = `${sent}
     WHERE pf.folder_code = ANY($1::text[])
       ${delivery ? '' : `AND ($2::date IS NULL OR (pf.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $2::date)
       AND ($3::date IS NULL OR (pf.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $3::date)`}
       AND ($4::text IS NULL OR pf.file_name ILIKE $4 ESCAPE '\\')`;
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM platform_knowledge_files pf ${where}`, params,
  );
  const result = await db.query<PlatformKnowledgeFileRow>(
    `${fileSelect(Boolean(delivery))} ${where}
     ORDER BY ${delivery ? 'delivery.due DESC,' : ''} ${date} DESC, pf.id
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, filter.pageSize, offset],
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
  return db.transaction(async (tx) => {
    const locked = await tx.query('SELECT id FROM platform_knowledge_files WHERE id=$1 FOR UPDATE', [id]);
    if (!locked.rowCount) return null;
    const history = await tx.query('SELECT 1 FROM platform_knowledge_issues WHERE file_id=$1 LIMIT 1', [id]);
    if (history.rowCount) throw new IssueError(409, '该文件有发文记录，不能删除');
    const result = await tx.query<{ storage_key: string }>(
      'DELETE FROM platform_knowledge_files WHERE id=$1 RETURNING storage_key', [id],
    );
    return { storageKey: result.rows[0]!.storage_key };
  });
}
