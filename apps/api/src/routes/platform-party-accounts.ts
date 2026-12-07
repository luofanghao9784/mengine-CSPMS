import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { describeRegionCodes } from '../data/authority-regions.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  listPlatformPartyAccounts,
  type PlatformPartyAccountListItem,
} from '../data/platform-party-accounts.ts';
import type { AppLogger } from '../logging.ts';
import {
  databaseUnavailable,
  invalidRequest,
  requirePlatformAdmin,
} from './platform-users.ts';

/**
 * F-90-1 平台跨租户参建单位只读名册。
 *
 * 路由声明 `{ access: { platformAdmin: true } }` 由权限守卫强制平台标记；
 * 处理函数再调用 `requirePlatformAdmin` 复核 `users.is_platform_admin` 与启用状态，
 * 与 `platform-users.ts` 的双保险写法一致。公司管理员令牌即使带有效
 * `X-Tenant-Id` 也只有 403，租户头不参与平台范围构造。
 */

export interface PlatformPartyAccountRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const partyTypeSchema = z.enum(['authority', 'owner', 'contractor']);

const listQuerySchema = z.object({
  type: partyTypeSchema,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  tenantId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  name: z.string().trim().max(100).optional(),
  level: z.coerce
    .number()
    .int()
    .min(1)
    .max(3)
    .transform((value) => value as 1 | 2 | 3)
    .optional(),
});

/** 列表字段白名单：只返回只读名册需要的字段，不返回联系电话、口令或平台标记。 */
function listItemResponse(item: PlatformPartyAccountListItem) {
  const regionCodes =
    item.regionCodes === null || item.regionCodes.length === 0 ? null : [...item.regionCodes];
  return {
    id: item.id,
    tenantId: item.tenantId,
    tenantName: item.tenantName,
    type: item.type,
    name: item.name,
    isActive: item.isActive,
    accountStatus: item.accountStatus,
    workerCount: item.workerCount,
    regionCodes,
    regionPath: regionCodes === null ? null : describeRegionCodes(regionCodes),
    level: item.level,
    projectCount: item.projectCount,
    createdAt: item.createdAt,
  };
}

export function registerPlatformPartyAccountRoutes(
  app: FastifyInstance,
  deps: PlatformPartyAccountRoutesDeps,
): void {
  app.get(
    '/platform/party-accounts',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }
      const query = parsed.data;
      // level 只对主管部门有意义：非 authority 传 level 一律 400，不静默忽略。
      if (query.level !== undefined && query.type !== 'authority') {
        invalidRequest(reply, request.id);
        return;
      }

      try {
        const result = await listPlatformPartyAccounts(deps.db, scope, query);
        reply.type('application/json; charset=utf-8').send({
          items: result.items.map(listItemResponse),
          total: result.total,
          page: query.page,
          pageSize: query.pageSize,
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
        throw error;
      }
    },
  );
}