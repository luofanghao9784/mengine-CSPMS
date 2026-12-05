import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import type { PlatformAdminScope } from '../data/platform-scope.ts';
import {
  PlatformUserStateError,
  activatePlatformUserMember,
  deactivatePlatformUserMember,
  deletePlatformUserMember,
} from '../data/platform-user-state.ts';
import {
  findPlatformUserDetail,
  type PlatformUserDetail,
  type PlatformUserSummary,
} from '../data/platform-users.ts';
import { ERROR_CODES } from '../errors.ts';
import {
  databaseUnavailable,
  invalidRequest,
  memberNotFound,
  requirePlatformAdmin,
  sendError,
  type PlatformUsersRoutesDeps,
} from './platform-users.ts';

/**
 * F-91-4 平台成员启停与软删除接口。
 *
 * 三个路由都声明 `{ access: { platformAdmin: true } }`，并在处理函数里复核平台标记；
 * 目标资格与写入在同一事务内重读复核（见 `data/platform-user-state.ts`）。
 * 公司管理员令牌即使带有效 `X-Tenant-Id` 也只有 403，租户头不参与平台范围构造。
 */

export type PlatformUserStateRoutesDeps = PlatformUsersRoutesDeps;

const memberIdSchema = z.object({ memberId: z.string().uuid() });

/** 空体也接受；未知字段一律 400，避免把拼错的确认字段当成已确认。 */
const activateBodySchema = z
  .object({ confirmEnableAccount: z.boolean().optional() })
  .strict();

function capabilitiesResponse(item: PlatformUserSummary) {
  return {
    canEdit: item.capabilities.canEdit,
    canEditGlobalProfile: item.capabilities.canEditGlobalProfile,
    canToggle: item.capabilities.canToggle,
    canDelete: item.capabilities.canDelete,
    canResetPassword: item.capabilities.canResetPassword,
  };
}

/**
 * 详情字段白名单：与 F-91-1 的详情响应保持一致，额外只增加只读 `memberActive`
 * 与 `accountDisabled`（该用户账号当前是否被全局停用）。
 * 不返回手机号明文、凭据版本或其他公司资料。
 */
function detailResponse(item: PlatformUserDetail, accountDisabled: boolean) {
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
    memberActive: item.memberActive,
    createdAt: item.createdAt,
    capabilities: capabilitiesResponse(item),
    idCardLast6: item.idCardLast6,
    updatedAt: item.updatedAt,
    companyCount: item.companyCount,
    accountDisabled,
  };
}

function handleStateError(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: PlatformUserStateRoutesDeps,
  error: unknown,
): boolean {
  if (isDbUnavailableError(error)) {
    deps.logger.warn(
      { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
      'database query failed',
    );
    databaseUnavailable(reply, request.id);
    return true;
  }
  if (!(error instanceof PlatformUserStateError)) {
    return false;
  }

  switch (error.code) {
    case 'memberNotFound':
      memberNotFound(reply, request.id);
      return true;
    case 'targetForbidden':
      sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权操作');
      return true;
    case 'memberInactive':
      sendError(reply, request.id, 409, ERROR_CODES.memberAlreadyInactive, '该成员已停用或已删除');
      return true;
    case 'memberActive':
      sendError(reply, request.id, 409, ERROR_CODES.memberAlreadyExists, '该成员已启用');
      return true;
    case 'accountActivationRequiresConfirmation':
      sendError(
        reply,
        request.id,
        409,
        ERROR_CODES.accountDisabled,
        '账号已被全局停用，确需启用请确认后重试',
      );
      return true;
  }
}

function parseMemberId(
  request: FastifyRequest,
  reply: FastifyReply,
): string | null {
  const params = memberIdSchema.safeParse(request.params);
  if (!params.success) {
    invalidRequest(reply, request.id);
    return null;
  }
  return params.data.memberId;
}

async function readBackDetail(
  request: FastifyRequest,
  reply: FastifyReply,
  db: Db,
  scope: PlatformAdminScope,
  memberId: string,
  accountDisabled: boolean,
): Promise<void> {
  const detail = await findPlatformUserDetail(db, scope, memberId);
  if (detail === null) {
    memberNotFound(reply, request.id);
    return;
  }
  reply.type('application/json; charset=utf-8').send(detailResponse(detail, accountDisabled));
}

export function registerPlatformUserStateRoutes(
  app: FastifyInstance,
  deps: PlatformUserStateRoutesDeps,
): void {
  app.post(
    '/platform/users/:memberId/activate',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const memberId = parseMemberId(request, reply);
      if (memberId === null) {
        return;
      }
      const body = activateBodySchema.safeParse(request.body ?? {});
      if (!body.success) {
        invalidRequest(reply, request.id);
        return;
      }
      try {
        const result = await activatePlatformUserMember(deps.db, scope, memberId, {
          confirmEnableAccount: body.data.confirmEnableAccount === true,
        });
        await readBackDetail(request, reply, deps.db, scope, memberId, result.accountDisabled);
      } catch (error) {
        if (handleStateError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.post(
    '/platform/users/:memberId/deactivate',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const memberId = parseMemberId(request, reply);
      if (memberId === null) {
        return;
      }
      try {
        const result = await deactivatePlatformUserMember(deps.db, scope, memberId);
        await readBackDetail(request, reply, deps.db, scope, memberId, result.accountDisabled);
      } catch (error) {
        if (handleStateError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.delete(
    '/platform/users/:memberId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const memberId = parseMemberId(request, reply);
      if (memberId === null) {
        return;
      }
      try {
        await deletePlatformUserMember(deps.db, scope, memberId);
        reply.code(204).send();
      } catch (error) {
        if (handleStateError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );
}