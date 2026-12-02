import type { FastifyInstance, FastifyReply } from 'fastify';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { findUserById } from '../data/users.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

export interface PlatformRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

/**
 * F-86 平台级门闸：本 PR 只提供最小入口，后续 F-87～F-92 再接业务页。
 * 声明使用 `{ platformAdmin: true }`，由权限守卫在服务端强制校验 `users.is_platform_admin`；
 * 公司管理员 / 普通用户 / 外部账号 / 只读用户令牌一律 403，不靠前端隐藏菜单。
 */
export function registerPlatformRoutes(app: FastifyInstance, deps: PlatformRoutesDeps): void {
  app.get('/platform/home', { config: { access: { platformAdmin: true } } }, async (request, reply) => {
    if (request.session === undefined) {
      return;
    }

    if (deps.db === null) {
      databaseUnavailable(reply, request.id);
      return;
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
        return;
      }
      throw error;
    }

    if (user === null || !user.isActive || !user.isPlatformAdmin) {
      reply
        .code(403)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.forbidden, '无权访问', request.id));
      return;
    }

    reply.type('application/json; charset=utf-8').send({
      user: {
        id: user.id,
        displayName: user.displayName,
      },
      platform: {
        section: 'home',
      },
    });
  });
}