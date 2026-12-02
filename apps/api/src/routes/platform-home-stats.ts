/**
 * F-87 平台首页统计接口（只读）。
 *
 * 两条路由都声明 `{ platformAdmin: true }`，由权限守卫在服务端强制校验
 * `users.is_platform_admin`；处理函数再按 `routes/platform.ts` 的写法复核
 * `isActive` 与 `isPlatformAdmin`，公司管理员 / 普通 / 特殊 / 只读 / 外部账号一律 403。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { getPlatformPriceStats, getPlatformUserStats } from '../data/platform-home-stats.ts';
import { platformAdminScopeOf, type PlatformAdminScope } from '../data/platform-scope.ts';
import { findUserById } from '../data/users.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

export interface PlatformHomeStatsRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const priceQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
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
        const stats = await getPlatformPriceStats(deps.db, scope, {
          page: parsed.data.page,
          pageSize: parsed.data.pageSize,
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