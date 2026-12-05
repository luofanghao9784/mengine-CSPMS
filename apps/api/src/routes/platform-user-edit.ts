import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import type { PlatformAdminScope } from '../data/platform-scope.ts';
import {
  editPlatformUser,
  type PlatformUserEditInput,
  type PlatformUserEditRowSnapshot,
} from '../data/platform-user-edit.ts';
import { PLATFORM_USER_EDITABLE_ROLE_CODES } from '../data/platform-user-policy.ts';
import type { PlatformUserStateErrorCode } from '../data/platform-user-state.ts';
import {
  findPlatformUserDetail,
  type PlatformUserDetail,
  type PlatformUserSummary,
} from '../data/platform-users.ts';
import { ERROR_CODES } from '../errors.ts';
import {
  platformUserCreatePhoneSchema,
  platformUserNameMissing,
} from './platform-user-create.ts';
import {
  databaseUnavailable,
  invalidRequest,
  memberNotFound,
  requirePlatformAdmin,
  sendError,
  type PlatformUsersRoutesDeps,
} from './platform-users.ts';

/**
 * F-91-5 平台编辑用户资料与本公司角色：`PATCH /platform/users/:memberId`。
 *
 * 请求体只接收姓名、手机号、证件后 6 位、三档公司角色、启用状态与并发校验所需的
 * 资料版本/成员关系快照；口令、所属公司、平台标记、owner、company_admin 等一概
 * 不在白名单，多余字段直接 400。手机号去首尾空白、拒内部空白并复用创建同款校验，
 * 提交掩码值（含 `*`）直接 400。
 *
 * 平台管理员正向可写；公司管理员、特殊/普通/只读、外部单位账号与未登录均被门闸拒绝，
 * 带有效公司头也不授予平台能力。
 */

export type PlatformUserEditRoutesDeps = PlatformUsersRoutesDeps;

const memberIdSchema = z.object({ memberId: z.string().uuid() });

/** 并发校验用的成员关系快照：当前角色 + 当前整体可用状态（与详情 `status` 同口径）。 */
export const platformUserEditRowSnapshotSchema = z
  .object({
    roleCode: z.string().max(50),
    active: z.boolean(),
  })
  .strict();

export const platformUserEditBodySchema = z
  .object({
    name: z.string().trim().max(50).optional(),
    phone: platformUserCreatePhoneSchema.optional(),
    idCardLast6: z
      .union([z.string().trim().regex(/^[0-9]{6}$/u), z.null()])
      .optional(),
    roleCode: z.enum(PLATFORM_USER_EDITABLE_ROLE_CODES).optional(),
    active: z.boolean().optional(),
    acknowledgeGlobalEffect: z.boolean().optional(),
    /** `users.updated_at` 的 ISO 时间；必填，旧弹窗不得覆盖新修改。 */
    updatedAt: z.iso.datetime({ offset: true }),
    rowSnapshot: platformUserEditRowSnapshotSchema,
  })
  .strict();

/** 提交的手机号里出现 `*` 就视为掩码值：编辑只接受可保存的真实号码。 */
export function platformUserEditPhoneIsMasked(phone: string): boolean {
  return phone.includes('*');
}

/** 至少一个可编辑字段（不含并发校验字段与确认位）；否则 400。 */
export function platformUserEditHasEditableField(body: {
  readonly name?: unknown;
  readonly phone?: unknown;
  readonly idCardLast6?: unknown;
  readonly roleCode?: unknown;
  readonly active?: unknown;
}): boolean {
  return (
    body.name !== undefined ||
    body.phone !== undefined ||
    body.idCardLast6 !== undefined ||
    body.roleCode !== undefined ||
    body.active !== undefined
  );
}

/** 与 F-91-2 创建保持一致：缺姓名/空白姓名同一条 PC-48 B4 文案。 */
const NAME_MISSING_MESSAGE = '用户添加失败,真实姓名未输入！';

/** 多公司用户改全局资料未确认时的固定文案；不披露其他公司名称或当前值。 */
const GLOBAL_EFFECT_MESSAGE = '该用户属于多个公司，修改全局资料需确认后重试';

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
 * 响应字段白名单：与 F-91-1 详情一致，额外只增加只读 `memberActive` 与 `accountDisabled`。
 * 不返回手机号明文、证件完整号、凭据版本或其他公司资料。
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

function stateErrorResponse(
  reply: FastifyReply,
  requestId: string,
  code: PlatformUserStateErrorCode,
): void {
  switch (code) {
    case 'memberNotFound':
      memberNotFound(reply, requestId);
      return;
    case 'targetForbidden':
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权操作');
      return;
    case 'memberInactive':
      sendError(reply, requestId, 409, ERROR_CODES.memberAlreadyInactive, '该成员已停用或已删除');
      return;
    case 'memberActive':
      sendError(reply, requestId, 409, ERROR_CODES.memberAlreadyExists, '该成员已启用');
      return;
    case 'accountActivationRequiresConfirmation':
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.accountDisabled,
        '账号已被全局停用，确需启用请确认后重试',
      );
      return;
  }
}

function handleEditOutcome(
  reply: FastifyReply,
  requestId: string,
  outcome: Exclude<
    Awaited<ReturnType<typeof editPlatformUser>>,
    { readonly kind: 'updated' }
  >,
): void {
  switch (outcome.kind) {
    case 'memberNotFound':
      memberNotFound(reply, requestId);
      return;
    case 'targetForbidden':
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权操作');
      return;
    case 'conflict':
      sendError(reply, requestId, 409, ERROR_CODES.memberUpdateConflict, '请刷新');
      return;
    case 'globalEffectRequiresConfirmation':
      sendError(reply, requestId, 409, ERROR_CODES.memberUpdateConflict, GLOBAL_EFFECT_MESSAGE);
      return;
    case 'phoneExists':
      sendError(reply, requestId, 409, ERROR_CODES.memberPhoneExists, '手机号已存在');
      return;
    case 'stateRejected':
      stateErrorResponse(reply, requestId, outcome.code);
      return;
  }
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

export function registerPlatformUserEditRoutes(
  app: FastifyInstance,
  deps: PlatformUserEditRoutesDeps,
): void {
  app.patch(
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

      const parsed = platformUserEditBodySchema.safeParse(request.body);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }
      const input = parsed.data;
      if (input.name !== undefined && platformUserNameMissing(input.name)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, NAME_MISSING_MESSAGE);
        return;
      }
      if (input.phone !== undefined && platformUserEditPhoneIsMasked(input.phone)) {
        invalidRequest(reply, request.id);
        return;
      }
      if (!platformUserEditHasEditableField(input)) {
        invalidRequest(reply, request.id);
        return;
      }

      const rowSnapshot: PlatformUserEditRowSnapshot = input.rowSnapshot;
      const editInput: PlatformUserEditInput = {
        memberId: params.data.memberId,
        expectedUpdatedAt: input.updatedAt,
        rowSnapshot,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.phone === undefined ? {} : { phone: input.phone }),
        ...(input.idCardLast6 === undefined ? {} : { idCardLast6: input.idCardLast6 }),
        ...(input.roleCode === undefined ? {} : { roleCode: input.roleCode }),
        ...(input.active === undefined ? {} : { active: input.active }),
        acknowledgeGlobalEffect: input.acknowledgeGlobalEffect === true,
      };

      try {
        const outcome = await editPlatformUser(deps.db, scope, editInput);
        if (outcome.kind !== 'updated') {
          handleEditOutcome(reply, request.id, outcome);
          return;
        }
        await readBackDetail(
          request,
          reply,
          deps.db,
          scope,
          params.data.memberId,
          outcome.accountDisabled,
        );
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