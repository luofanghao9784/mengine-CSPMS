/**
 * 全域搜索（项目资料范围，F-46）。
 *
 * 只查本项目 `document_files`，可见性复用 data/archive-files.ts 的同一个判断：
 * 列表看不到的文件，搜索结果里也不能出现。公司知识库、平台知识库不在本任务范围。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import { archiveVisibilitySql, type ArchivePublication } from './archive-files.ts';
import type { Db } from './db.ts';

/** 检索词最多 5 个（按空白切分）。 */
export const SEARCH_MAX_TERMS = 5;

export interface ArchiveSearchRecord {
  readonly id: string;
  readonly folderCode: string;
  readonly fileName: string;
  readonly extension: string;
  readonly publication: ArchivePublication;
  readonly uploadedByName: string;
  readonly downloadCount: number;
  readonly createdAt: Date;
}

interface ArchiveSearchRow {
  id: string;
  folder_code: string;
  file_name: string;
  extension: string;
  publication: ArchivePublication;
  uploaded_by_display_name: string;
  download_count: number;
  created_at: Date;
}

export interface SearchArchiveFilesFilter {
  /** 已切分并去空的检索词，调用方保证 1～5 个。 */
  readonly terms: readonly string[];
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
 * 每个检索词须命中文件名或任一关键词（多词 AND）；结果按上传时间倒序。
 * 文件名与关键词都只做字面 ILIKE，`%`、`_`、`\` 由 `escapeLikeTerm` 转义。
 */
export async function searchArchiveFiles(
  db: Db,
  scope: ProjectScope,
  filter: SearchArchiveFilesFilter,
  canSeeInternal: boolean,
): Promise<SearchArchiveFilesResult> {
  const visibility = archiveVisibilitySql('df', '$3', canSeeInternal);
  const params: unknown[] = [scope.tenantId, scope.projectId, visibility.value];
  const termConditions = filter.terms.map((term) => {
    params.push(containsLikePattern(term));
    const placeholder = `$${params.length}`;
    return `(df.file_name ILIKE ${placeholder} ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM unnest(df.keywords) AS keyword
          WHERE keyword ILIKE ${placeholder} ESCAPE '\\'
        ))`;
  });
  const where = [
    'df.tenant_id = $1',
    'df.project_id = $2',
    visibility.sql,
    ...termConditions,
  ].join(' AND ');

  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM document_files df
     WHERE ${where}`,
    params,
  );

  const offset = (filter.page - 1) * filter.pageSize;
  const listParams = [...params, filter.pageSize, offset];
  const result = await db.query<ArchiveSearchRow>(
    `SELECT df.id, df.folder_code, df.file_name, df.extension, df.publication,
            u.display_name AS uploaded_by_display_name, df.download_count, df.created_at
     FROM document_files df
     INNER JOIN users u ON u.id = df.uploaded_by_user_id
     WHERE ${where}
     ORDER BY df.created_at DESC, df.id
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: result.rows.map(toArchiveSearchRecord),
    total: countResult.rows[0]?.total ?? 0,
  };
}