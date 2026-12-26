/** 全域搜索。项目资料沿用归档的可见范围，知识库沿用规范查询的目录范围。 */

import type { ProjectScope } from '../permissions/scope.ts';
import { archiveVisibilitySql, type ArchivePublication, type ArchiveViewer } from './archive-files.ts';
import { KNOWLEDGE_PLATFORM_FOLDER_CODE, KNOWLEDGE_UPLOAD_FOLDER_CODES } from './knowledge-catalog.ts';
import type { KnowledgePublication } from './knowledge-files.ts';
import type { Db } from './db.ts';

/** 检索词最多 5 个（按空白切分）。 */
export const SEARCH_MAX_TERMS = 5;

type SearchSource = 'project' | 'company' | 'platform';

export interface ArchiveSearchRecord {
  readonly excerpt: string | null;
  readonly source: SearchSource;
  readonly id: string;
  readonly folderCode: string;
  readonly fileName: string;
  readonly extension: string;
  readonly publication: ArchivePublication | KnowledgePublication;
  readonly uploadedByName: string;
  readonly downloadCount: number;
  readonly createdAt: Date;
}

interface ArchiveSearchRow {
  excerpt: string | null;
  source: SearchSource;
  id: string;
  folder_code: string;
  file_name: string;
  extension: string;
  publication: ArchivePublication | KnowledgePublication;
  uploaded_by_display_name: string;
  download_count: number;
  created_at: Date;
}

export interface SearchArchiveFilesFilter {
  /** 已切分并去空的检索词，调用方保证 1～5 个。 */
  readonly terms: readonly string[];
  readonly searchContent?: boolean;
  readonly scope?: SearchSource | 'all';
  readonly page: number;
  readonly pageSize: number;
}

export interface SearchArchiveFilesResult {
  readonly items: readonly ArchiveSearchRecord[];
  readonly total: number;
}

/**
 * ILIKE 字面匹配：转义 `%`、`_` 与转义符本身（SQL 里配 `ESCAPE '\'`）。
 * 用户输入不做通配符解释，搜 `%` 只命中真的含 `%` 的文件名/关键词。
 */
export function escapeLikeTerm(term: string): string {
  return term.replace(/\\/gu, '\\\\').replace(/%/gu, '\\%').replace(/_/gu, '\\_');
}

/** 包含匹配的通配模式：`%词%`，词本身已转义。 */
export function containsLikePattern(term: string): string {
  return `%${escapeLikeTerm(term)}%`;
}

/** 按空白切分检索词；空串返回空数组。 */
export function splitSearchTerms(query: string): string[] {
  return query
    .trim()
    .split(/\s+/u)
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
}

function toArchiveSearchRecord(row: ArchiveSearchRow): ArchiveSearchRecord {
  return {
    id: row.id,
    excerpt: row.excerpt,
    source: row.source,
    folderCode: row.folder_code,
    fileName: row.file_name,
    extension: row.extension,
    publication: row.publication,
    uploadedByName: row.uploaded_by_display_name,
    downloadCount: row.download_count,
    createdAt: row.created_at,
  };
}

/**
 * 每个检索词须命中文件名、项目资料正文或任一关键词（多词 AND）；结果按上传时间倒序。
 * 文件名与关键词都只做字面 ILIKE，`%`、`_`、`\` 由 `escapeLikeTerm` 转义。
 */
export async function searchArchiveFiles(
  db: Db,
  scope: ProjectScope,
  filter: SearchArchiveFilesFilter,
  canSeeInternal: ArchiveViewer,
): Promise<SearchArchiveFilesResult> {
  const selected = filter.scope ?? 'project';
  const params: unknown[] = [];
  const sources: string[] = [];
  const columns = `id, folder_code, file_name, extension, publication, keywords,
                   uploaded_by_user_id, download_count, created_at`;
  if (selected === 'project' || selected === 'all') {
    const visibility = archiveVisibilitySql('df', scope, '$3', canSeeInternal);
    params.push(scope.tenantId, scope.projectId, visibility.value);
    const body = filter.searchContent ? 'content_text' : 'NULL::text AS content_text';
    sources.push(`SELECT 'project' AS source, ${columns}, ${body}
      FROM document_files df
      WHERE df.tenant_id = $1 AND df.project_id = $2 AND df.scope_kind = 'project'
        AND ${visibility.sql}`);
  }
  if (selected === 'company' || selected === 'all') {
    params.push(scope.tenantId, KNOWLEDGE_UPLOAD_FOLDER_CODES);
    sources.push(`SELECT 'company' AS source, ${columns}, NULL::text AS content_text
      FROM document_files
      WHERE tenant_id = $${params.length - 1} AND scope_kind = 'tenant'
        AND folder_code = ANY($${params.length}::text[])`);
  }
  if (selected === 'platform' || selected === 'all') {
    params.push(KNOWLEDGE_PLATFORM_FOLDER_CODE);
    sources.push(`SELECT 'platform' AS source, ${columns}, NULL::text AS content_text
      FROM platform_knowledge_files WHERE folder_code = $${params.length}`);
  }
  const from = `FROM (${sources.join(' UNION ALL ')}) df`;
  const termConditions = filter.terms.map((term) => {
    params.push(containsLikePattern(term));
    const placeholder = `$${params.length}`;
    return `(df.file_name ILIKE ${placeholder} ESCAPE '\\'
        OR df.content_text ILIKE ${placeholder} ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM unnest(df.keywords) AS keyword
          WHERE keyword ILIKE ${placeholder} ESCAPE '\\'
        ))`;
  });
  const where = termConditions.join(' AND ');

  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     ${from}
     WHERE ${where}`,
    params,
  );

  const offset = (filter.page - 1) * filter.pageSize;
  const listParams = [...params, filter.terms, filter.pageSize, offset];
  const result = await db.query<ArchiveSearchRow>(
    `SELECT df.source, df.id, df.folder_code, df.file_name, df.extension, df.publication,
            u.display_name AS uploaded_by_display_name, df.download_count, df.created_at,
            (SELECT substring(df.content_text FROM greatest(1, pos - 40) FOR 160)
             FROM (SELECT strpos(lower(df.content_text), lower(term)) AS pos
                   FROM unnest($${params.length + 1}::text[]) term) matches
             WHERE pos > 0 ORDER BY pos LIMIT 1) AS excerpt
     ${from}
     INNER JOIN users u ON u.id = df.uploaded_by_user_id
     WHERE ${where}
     ORDER BY df.created_at DESC, df.id, df.source
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: result.rows.map(toArchiveSearchRecord),
    total: countResult.rows[0]?.total ?? 0,
  };
}