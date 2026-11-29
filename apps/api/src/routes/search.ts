/**
 * F-46 全域搜索（项目资料范围）。
 *
 * 路由权限点 `project.search.use`；搜索范围当前只有本项目 `document_files`。
 * 「公司知识库」「平台知识库」下一批随公司知识库一起做，本接口不涉及。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { archiveFolderNameOf } from '../data/archive-catalog.ts';
import { ARCHIVE_VISIBILITY } from '../data/archive-files.ts';
import {
  searchArchiveFiles,
  SEARCH_MAX_TERMS,
  splitSearchTerms,
} from '../data/archive-search.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const projectParamSchema = z.object({ pid: z.string().uuid() });

const searchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(50),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

export interface SearchRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

function sendError(
  reply: FastifyReply,
  requestId: string,
  status: number,
  code: ErrorCode,
  message: string,
): void {
  reply
    .code(status)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(code, message, requestId));
}

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

function projectScopeOf(request: FastifyRequest): ProjectScope {
  if (request.access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(request.access);
  if (scope.kind !== 'project') {
    throw new Error('全域搜索接口须在项目范围上下文执行');
  }
  return scope;
}

function canSeeInternal(request: FastifyRequest): boolean {
  return request.access?.permissions.includes(ARCHIVE_VISIBILITY.internalPermission) ?? false;
}

export function registerSearchRoutes(app: FastifyInstance, deps: SearchRoutesDeps): void {
  app.get(
    '/projects/:pid/search/files',
    {
      config: {
        access: { permission: 'project.search.use', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = projectParamSchema.safeParse(request.params);
      const query = searchQuerySchema.safeParse(request.query);
      if (!params.success || !query.success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }

      const terms = splitSearchTerms(query.data.q);
      if (terms.length > SEARCH_MAX_TERMS) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '检索词最多 5 个');
        return;
      }
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }

      try {
        const result = await searchArchiveFiles(
          deps.db,
          projectScopeOf(request),
          { terms, page: query.data.page, pageSize: query.data.pageSize },
          canSeeInternal(request),
        );
        reply.type('application/json; charset=utf-8').send({
          items: result.items.map((item) => ({
            id: item.id,
            fileName: item.fileName,
            extension: item.extension,
            folderCode: item.folderCode,
            folderName: archiveFolderNameOf(item.folderCode),
            publication: item.publication,
            uploadedByName: item.uploadedByName,
            uploadedAt: item.createdAt,
            downloadCount: item.downloadCount,
          })),
          total: result.total,
          page: query.data.page,
          pageSize: query.data.pageSize,
        });
      } catch (error) {
        if (!isDbUnavailableError(error)) throw error;
        deps.logger.warn(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'database query failed',
        );
        databaseUnavailable(reply, request.id);
      }
    },
  );
}