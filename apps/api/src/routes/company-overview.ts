import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { getCompanyOverview, getCompanyStaffPerformance, getCompanyTasks } from '../data/projects.ts';
import { findTenantMemberById } from '../data/tenant-members.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

export interface CompanyOverviewRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const OVERVIEW_STATUS_VALUES = ['in_progress', 'closing'] as const;

const overviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  attention: z.enum(['contract_missing', 'progress_missing', 'over_contract']).optional(),
  member: z.string().trim().max(120).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  q: z.string().trim().max(120).optional(),
  status: z.enum(OVERVIEW_STATUS_VALUES).optional(),
}).refine(({ from, to }) => !from?.startsWith('0000') && !to?.startsWith('0000') && (!from || !to || from <= to));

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
  const routes = [
    { path: '/company/overview', permission: 'company.overview.view' },
    { path: '/company/overview/staff', permission: 'company.member.view' },
    { path: '/company/overview/tasks', permission: 'company.project.manage' },
  ] as const;
  for (const { path, permission } of routes) {
    app.get(
      path,
      { config: { access: { permission, scope: 'tenant' } } },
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
          const visibility = { userId: access.userId, kind: member.kind, roleCode: member.roleCode };
          if (path !== '/company/overview' && member.roleCode !== 'company_admin') {
            sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
            return;
          }
          let result;
          if (path === '/company/overview/staff') {
            result = await getCompanyStaffPerformance(deps.db, scope, query, visibility);
          } else if (path === '/company/overview/tasks') {
            result = await getCompanyTasks(deps.db, scope, query);
          } else {
            result = await getCompanyOverview(deps.db, scope, query, {
              ...visibility,
              canViewStaff: access.permissions.includes('company.member.view'),
            });
          }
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
}
