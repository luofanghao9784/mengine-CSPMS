/**
 * F-87 平台首页统计接口（只读）。
 *
 * 统计路由都声明 `{ platformAdmin: true }`，由权限守卫在服务端强制校验
 * `users.is_platform_admin`；处理函数再按 `routes/platform.ts` 的写法复核
 * `isActive` 与 `isPlatformAdmin`，公司管理员 / 普通 / 特殊 / 只读 / 外部账号一律 403。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { getPlatformOverview, getPlatformTasks, getPlatformPriceStats, getPlatformUserStats } from '../data/platform-home-stats.ts';
import { platformAdminScopeOf, type PlatformAdminScope } from '../data/platform-scope.ts';
import { findUserById } from '../data/users.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

export interface PlatformHomeStatsRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const overviewQuerySchema = z.object({
  period: z.enum(['7','30']).default('7'),
  view: z.enum([
    'all','active','mine','unassigned','risk','watch','technical','callback','open','review',
    'scheduled','unactivated','closed','renewals','appointments','retention',
  ]).default('all'),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
});

const priceQuerySchema = z.object({
  status: z.enum(['serving', 'in_progress', 'closing', 'closed']).optional(),
  billing: z.enum(['overdue', 'review', 'missing', 'below', 'above', 'matched']).optional(),
  collection: z.enum([
    'all', 'outstanding', 'overdue', 'today', 'upcoming', 'month', 'unplanned', 'unverified',
    'review', 'scheduled', 'settled', 'excess', 'checked', 'unchecked',
    'notDue', 'age30', 'age60', 'age90', 'over90', 'nextMonth', 'promised', 'broken', 'chase',
  ]).optional(),
  companyPage: z.coerce.number().int().min(1).optional(),
  historyPage: z.coerce.number().int().min(1).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  tenantId: z.string().uuid().optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
}).refine(({ companyPage, historyPage, from, to }) => {
  if (companyPage && historyPage) return false;
  if (!historyPage && (from || to)) return false;
  if (from?.startsWith('0000') || to?.startsWith('0000')) return false;
  return !from || !to || from <= to;
});

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

function forbidden(reply: FastifyReply, requestId: string): void {
  reply
    .code(403)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.forbidden, '无权访问', requestId));
}

/**
 * 守卫已经校验过一次平台标记；这里按 F-86 的写法在数据侧复核，
 * 复核通过后用 `platformAdminScopeOf` 构造平台跨租户范围；
 * 账号不存在、停用或不是平台管理员时统一 403。
 */
async function requirePlatformAdminScope(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: PlatformHomeStatsRoutesDeps,
): Promise<PlatformAdminScope | null> {
  if (request.session === undefined) {
    return null;
  }
  if (deps.db === null) {
    databaseUnavailable(reply, request.id);
    return null;
  }

  let user;
  try {
    user = await findUserById(deps.db, request.session.userId);
  } catch (error) {
    if (isDbUnavailableError(error)) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'database query failed',
      );
      databaseUnavailable(reply, request.id);
      return null;
    }
    throw error;
  }

  const scope = user === null ? null : platformAdminScopeOf(user);
  if (scope === null) {
    forbidden(reply, request.id);
    return null;
  }
  return scope;
}

export function registerPlatformHomeStatsRoutes(
  app: FastifyInstance,
  deps: PlatformHomeStatsRoutesDeps,
): void {
  app.get(
    '/platform/home/overview',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdminScope(request, reply, deps);
      if (!scope || !deps.db) return;
      const parsed = overviewQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '请求不合法', request.id));
        return;
      }
      try {
        if (request.platformRole === 'operations' && parsed.data.view === 'retention') {
          return forbidden(reply, request.id);
        }
        const role = request.platformRole;
        if (role === 'billing' || role === 'knowledge' || role === 'maintenance') {
          return reply.send(await getPlatformTasks(deps.db, role));
        }
        const data: Record<string, unknown> = await getPlatformOverview(
          deps.db, scope, parsed.data.page, parsed.data.period, parsed.data.view, role === 'operations',
        );
        if (request.platformRole === 'operations') {
          const { page, pageSize, asOf, companies, customerTotal, usage, projects } = data;
          const customers = (data.customers as Record<string, unknown>[]).map((row) => {
            const { id, name, serving, recent, participants, available, idle, signals, work, reviewOn, activated, latest, health, mine, responsible } = row;
            return { id, name, serving, recent, participants, available, idle, signals, work, reviewOn, activated, latest, health, mine, responsible };
          });
          return reply.send({ page, pageSize, asOf, companies, customerTotal, usage, projects, customers, activityOnly: true,
            renewals: data.renewals, deadlines: data.deadlines });
        }
        reply.send(data);
      } catch (error) {
        if (!isDbUnavailableError(error)) throw error;
        databaseUnavailable(reply, request.id);
      }
    },
  );

  app.get(
    '/platform/home/user-stats',
    { config: { access: { platformAdmin: true } } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const scope = await requirePlatformAdminScope(request, reply, deps);
      if (scope === null) {
        return;
      }
      if (deps.db === null) {
        return;
      }

      try {
        const stats = await getPlatformUserStats(deps.db, scope);
        reply.type('application/json; charset=utf-8').send(stats);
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

  app.get(
    '/platform/home/price-stats',
    { config: { access: { platformAdmin: true } } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const scope = await requirePlatformAdminScope(request, reply, deps);
      if (scope === null) {
        return;
      }
      if (deps.db === null) {
        return;
      }

      const parsed = priceQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        reply
          .code(400)
          .type('application/json; charset=utf-8')
          .send(buildErrorBody(ERROR_CODES.invalidRequest, '请求不合法', request.id));
        return;
      }

      try {
        const stats = await deps.db.transaction(async (tx) => {
          await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
          return getPlatformPriceStats(tx, scope, parsed.data);
        });
        reply.type('application/json; charset=utf-8').send(stats);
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