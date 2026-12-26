import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { platformAdminScopeOf, type PlatformAdminScope } from '../data/platform-scope.ts';
import {
  findPlatformUserDetail,
  listPlatformUsers,
  type PlatformUserDetail,
  type PlatformUserSummary,
} from '../data/platform-users.ts';
import { findUserById } from '../data/users.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

/**
 * F-91-1 平台级「全系统用户管理」只读接口。
 *
 * 列表与详情都声明 `{ access: { platformAdmin: true } }`，由权限守卫强制平台标记；
 * 处理函数再按 F-88 的写法复核 `users.is_platform_admin` 与 `is_active`。
 * 公司管理员令牌即使带有效 `X-Tenant-Id` 也只有 403，租户头不参与平台范围构造。
 */

export interface PlatformUsersRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const listQuerySchema = z.object({
  tenantId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  name: z.string().trim().max(50).optional(),
});

const memberIdSchema = z.object({ memberId: z.string().uuid() });

export function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

export function sendError(
  reply: FastifyReply,
  requestId: string,
  status: number,
  code: ErrorCode,
  message: string,
): void {
  reply.code(status).type('application/json; charset=utf-8').send(buildErrorBody(code, message, requestId));
}

export function forbidden(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
}

export function invalidRequest(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
}

/** 不存在、平台账号、外部单位成员、非 staff 行统一同一个 404，不泄露他公司资料。 */
export function memberNotFound(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 404, ERROR_CODES.notFound, '成员不存在');
}

/**
 * 处理函数内复核平台管理员身份。权限守卫已挡一次，这里再查一次，
 * 避免将来路由声明写漏时把平台只读接口暴露给公司账号。
 */
export async function requirePlatformAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: PlatformUsersRoutesDeps,
): Promise<PlatformAdminScope | null> {
  if (deps.db === null) {
    databaseUnavailable(reply, request.id);
    return null;
  }
  const userId = request.session?.userId;
  if (userId === undefined) {
    forbidden(reply, request.id);
    return null;
  }

  let user;
  try {
    user = await findUserById(deps.db, userId);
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

  if (user === null) {
    forbidden(reply, request.id);
    return null;
  }
  const scope = platformAdminScopeOf(user);
  if (scope === null) {
    forbidden(reply, request.id);
    return null;
  }
  return scope;
}

function capabilitiesResponse(item: PlatformUserSummary) {
  return {
    canEdit: item.capabilities.canEdit,
    canEditGlobalProfile: item.capabilities.canEditGlobalProfile,
    canToggle: item.capabilities.canToggle,
    canDelete: item.capabilities.canDelete,
    canResetPassword: item.capabilities.canResetPassword,
  };
}

/** 列表字段白名单：不返回手机号明文、凭据版本、平台标记或其他公司资料。 */
function summaryResponse(item: PlatformUserSummary) {
  return {
    memberId: item.memberId,
    tenantId: item.tenantId,
    tenantName: item.tenantName,
    name: item.name,
    phoneMasked: item.phoneMasked,
    roleCode: item.roleCode,
    roleName: item.roleName,
    isOwner: item.isOwner,
    status: item.status,
    createdAt: item.createdAt,
    capabilities: capabilitiesResponse(item),
  };
}

/** 详情在列表字段上只增加只读 `memberActive`、idCardLast6、updatedAt、companyCount。 */
function detailResponse(item: PlatformUserDetail) {
  return {
    ...summaryResponse(item),
    memberActive: item.memberActive,
    idCardLast6: item.idCardLast6,
    updatedAt: item.updatedAt,
    companyCount: item.companyCount,
  };
}

export function registerPlatformUserRoutes(
  app: FastifyInstance,
  deps: PlatformUsersRoutesDeps,
): void {
  app.get(
    '/platform/users',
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
      try {
        const result = await listPlatformUsers(deps.db, scope, parsed.data);
        reply.type('application/json; charset=utf-8').send({
          items: result.items.map(summaryResponse),
          total: result.total,
          page: parsed.data.page,
          pageSize: parsed.data.pageSize,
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

  app.get(
    '/platform/users/:memberId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const params = memberIdSchema.safeParse(request.params);
      if (!params.success) {
        invalidRequest(reply, request.id);
        return;
      }
      try {
        const member = await findPlatformUserDetail(deps.db, scope, params.data.memberId);
        if (member === null) {
          memberNotFound(reply, request.id);
          return;
        }
        reply.type('application/json; charset=utf-8').send(detailResponse(member));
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