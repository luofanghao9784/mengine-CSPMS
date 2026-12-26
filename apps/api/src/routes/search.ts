/** 全域搜索需要搜索权限，检索公司和平台知识库还须有规范查询权限。 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { archiveFolderNameOf } from '../data/archive-catalog.ts';
import { knowledgeFolderName } from '../data/knowledge-catalog.ts';
import { archiveViewer } from '../data/archive-files.ts';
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
    scope: z.enum(['all', 'project', 'company', 'platform']).default('project'),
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

      const canReadKnowledge = request.access?.permissions.includes('project.standard.view');
      const selected = query.data.scope;
      if ((selected === 'company' || selected === 'platform') && !canReadKnowledge) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权查看知识库');
        return;
      }
      const scope = selected === 'all' && !canReadKnowledge ? 'project' : selected;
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
          {
            terms, scope, page: query.data.page, pageSize: query.data.pageSize,
            searchContent: request.access?.permissions.includes('project.archive.view') ?? false,
          },
          archiveViewer(request.access),
        );
        reply.type('application/json; charset=utf-8').send({
          items: result.items.map((item) => ({
            id: item.id,
            source: item.source,
            fileName: item.fileName,
            extension: item.extension,
            folderCode: item.folderCode,
            folderName: item.source === 'project'
              ? archiveFolderNameOf(item.folderCode)
              : knowledgeFolderName(item.folderCode),
            publication: item.publication,
            excerpt: item.excerpt,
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