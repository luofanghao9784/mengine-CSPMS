import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  PlatformUserResetRefusedError,
  resetPlatformAdminPassword,
} from '../data/platform-user-reset.ts';
import type { ApiEnv } from '../env.ts';
import { ERROR_CODES } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import {
  databaseUnavailable,
  forbidden,
  invalidRequest,
  memberNotFound,
  requirePlatformAdmin,
  sendError,
} from './platform-users.ts';

/**
 * F-91-3 平台级「重置公司管理员密码」写接口。
 *
 * 路由声明 `{ access: { platformAdmin: true } }`，处理函数再按 F-88 的写法复核平台标记；
 * 公司管理员令牌即使带有效 `X-Tenant-Id` 也只有 403，租户头不参与目标归属或平台范围构造。
 */

export interface PlatformUserResetRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
}

const memberIdSchema = z.object({ memberId: z.string().uuid() });

export function registerPlatformUserResetRoutes(
  app: FastifyInstance,
  deps: PlatformUserResetRoutesDeps,
): void {
  app.post(
    '/platform/users/:memberId/reset-password',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const actorUserId = request.session?.userId;
      if (actorUserId === undefined) {
        forbidden(reply, request.id);
        return;
      }
      const params = memberIdSchema.safeParse(request.params);
      if (!params.success) {
        invalidRequest(reply, request.id);
        return;
      }

      try {
        const result = await resetPlatformAdminPassword(deps.db, scope, {
          memberId: params.data.memberId,
          actorUserId,
          passwordPolicy: passwordHashPolicyFrom(deps.env),
          ipAddress: request.ip,
        });
        if (result === null) {
          memberNotFound(reply, request.id);
          return;
        }
        // 一次性临时口令只在本次响应展示一次：不缓存、不进列表、不进日志、不进审计。
        reply
          .header('cache-control', 'no-store')
          .code(200)
          .type('application/json; charset=utf-8')
          .send({
            temporaryPassword: result.temporaryPassword,
            affectsOtherCompanies: result.affectsOtherCompanies,
          });
      } catch (error) {
        if (isDbUnavailableError(error)) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'database query failed',
          );
          databaseUnavailable(reply, request.id);
          return;
        }
        if (error instanceof PlatformUserResetRefusedError) {
          // 角色不符、已停用、复核时已失去资格或目标是操作者本人：统一 409 与固定文案，
          // 不把具体原因回给客户端，也不为不同原因分叉错误码。
          sendError(
            reply,
            request.id,
            409,
            ERROR_CODES.accountDisabled,
            '该账号当前不能重置密码',
          );
          return;
        }
        throw error;
      }
    },
  );
}