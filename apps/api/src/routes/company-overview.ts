import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { getCompanyOverview } from '../data/projects.ts';
import { findTenantMemberById } from '../data/tenant-members.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

export interface CompanyOverviewRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const OVERVIEW_STATUS_VALUES = ['negotiating', 'in_progress', 'closing'] as const;

const overviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  q: z.string().trim().max(120).optional(),
  status: z.enum(OVERVIEW_STATUS_VALUES).optional(),
});

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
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

export function registerCompanyOverviewRoutes(
  app: FastifyInstance,
  deps: CompanyOverviewRoutesDeps,
): void {
  app.get(
    '/company/overview',
    { config: { access: { permission: 'company.overview.view', scope: 'tenant' } } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const access = request.access;
      if (access === undefined) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
        return;
      }
      const scope = scopeFromAccess(access);
      if (scope.kind !== 'tenant') {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
        return;
      }

      const parsed = overviewQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }

      try {
        const member =
          access.memberId === undefined
            ? null
            : await findTenantMemberById(deps.db, scope, access.memberId);
        // 外部联系人不属于公司首页的可见范围；守卫通常已拒绝，这里再做一次数据侧兜底。
        if (member === null || member.kind !== 'staff') {
          sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
          return;
        }

        const query = parsed.data;
        const result = await getCompanyOverview(
          deps.db,
          scope,
          {
            page: query.page,
            pageSize: query.pageSize,
            q: query.q,
            status: query.status,
          },
          {
            userId: access.userId,
            kind: member.kind,
            roleCode: member.roleCode,
          },
        );
        reply.type('application/json; charset=utf-8').send(result);
      } catch (error) {
        if (isDbUnavailableError(error)) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'database query failed',
          );
          databaseUnavailable(reply, request.id);
          return;
        }
        throw error;
      }
    },
  );
}