import type { FastifyInstance } from 'fastify';

import '../session/session-types.ts';

import {
  listRegionChildren,
  regionDirectoryMeta,
} from '../data/authority-regions.ts';
import type { Db } from '../data/db.ts';
import { ERROR_CODES } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { REGION_PARENT_PATTERN } from './parties.ts';
import { requirePlatformAdmin, sendError } from './platform-users.ts';

/**
 * F-90-4 平台侧主管部门地区级联选项（复用 F-97-10 目录）。
 *
 * 路由声明 `{ access: { platformAdmin: true } }` 由权限守卫强制平台标记；
 * 处理函数再调用 `requirePlatformAdmin` 复核 `users.is_platform_admin` 与启用状态。
 * 公司管理员令牌即使带有效 `X-Tenant-Id` 也只有 403，租户头不参与目录构造。
 *
 * 目录来源、响应形状与非法/不存在 parent 的 400/404 文案与公司侧
 * `GET /company/party-regions` 保持一致：parent 省略返回省级；格式非法
 * （非 2/4 位纯数字）400；格式合法但目录中没有 404。本接口只读，不落库。
 */

export interface PlatformPartyRegionRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

export function registerPlatformPartyRegionRoutes(
  app: FastifyInstance,
  deps: PlatformPartyRegionRoutesDeps,
): void {
  app.get(
    '/platform/party-regions',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      if ((await requirePlatformAdmin(request, reply, deps)) === null) {
        return;
      }

      // parent 只接受单个字符串；重复参数会成数组，按格式非法处理。
      const rawParent = (request.query as { readonly parent?: unknown } | undefined)?.parent;
      let parent: string | undefined;
      if (rawParent !== undefined) {
        if (typeof rawParent !== 'string' || !REGION_PARENT_PATTERN.test(rawParent)) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '地区代码格式不正确');
          return;
        }
        parent = rawParent;
      }

      const items = listRegionChildren(parent);
      if (items === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该地区不存在');
        return;
      }
      reply.type('application/json; charset=utf-8').send({
        meta: {
          version: regionDirectoryMeta.version,
          source: regionDirectoryMeta.source,
        },
        items,
      });
    },
  );
}