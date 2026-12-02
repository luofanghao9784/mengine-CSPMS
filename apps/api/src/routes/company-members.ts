import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { TENANT_ROLE_CODES, type TenantRoleCode } from '@mengine/shared';

import '../session/session-types.ts';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import { MAX_PASSWORD_BYTES } from '../auth/constants.ts';
import { PasswordError } from '../auth/errors.ts';
import { hashPassword } from '../auth/password.ts';
import {
  findCompanyMemberByUser,
  findCompanyMemberDetail,
  findCompanyMemberProfile,
  listCompanyMembers,
  setCompanyMemberActive,
  setCompanyMemberRole,
  updateCompanyMemberProfile,
  type CompanyMemberSummary,
} from '../data/company-members.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  findTenantMemberById,
} from '../data/tenant-members.ts';
import {
  createUser,
  findUserByPhone,
} from '../data/users.ts';
import type { ApiEnv } from '../env.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { TenantScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const MEMBER_MANAGEABLE_ROLE_CODES = ['company_special', 'company_user', 'company_readonly'] as const;
const MEMBER_ROLE_CODES = [...MEMBER_MANAGEABLE_ROLE_CODES, 'company_admin'] as const;

type MemberManageableRoleCode = (typeof MEMBER_MANAGEABLE_ROLE_CODES)[number];

const phoneSchema = z.string().trim().min(3).max(20);
const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  name: z.string().trim().max(50).optional(),
  role: z.enum(TENANT_ROLE_CODES).optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

const createBodySchema = z.object({
  phone: phoneSchema,
  name: z.string().trim().min(1).max(50),
  password: z.string().min(6).max(128),
  roleCode: z.enum(MEMBER_ROLE_CODES),
  isActive: z.boolean().default(true),
});

const roleBodySchema = z.object({
  roleCode: z.enum(MEMBER_ROLE_CODES),
});

const idCardLast6Schema = z.union([z.string().trim().regex(/^[0-9]{6}$/u), z.null()]);

const updateProfileBodySchema = z
  .object({
    name: z.string().trim().min(1).max(50).optional(),
    phone: phoneSchema.optional(),
    idCardLast6: idCardLast6Schema.optional(),
    updatedAt: z
      .string()
      .trim()
      .refine((value) => !Number.isNaN(Date.parse(value)), 'updatedAt 必须是合法时间')
      .optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined || value.phone !== undefined || value.idCardLast6 !== undefined,
    { message: '至少提交一项可编辑字段' },
  );

export interface CompanyMembersRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
}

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
  reply.code(status).type('application/json; charset=utf-8').send(buildErrorBody(code, message, requestId));
}

function invalidRequest(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
}

function memberNotFound(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 404, ERROR_CODES.notFound, '成员不存在');
}

function getScope(request: FastifyRequest, reply: FastifyReply): TenantScope | null {
  const access = request.access;
  if (access === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const scope = scopeFromAccess(access);
  if (scope.kind !== 'tenant') {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return scope;
}

function memberAlreadyExists(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 409, ERROR_CODES.memberAlreadyExists, '该用户已是本公司成员');
}

function memberPhoneExists(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 409, ERROR_CODES.memberPhoneExists, '手机号已存在');
}

function memberUpdateConflict(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 409, ERROR_CODES.memberUpdateConflict, '成员资料已被修改，请刷新后重试');
}

function isUniqueViolationError(error: unknown): error is {
  readonly code: '23505';
  readonly constraint?: unknown;
  readonly message?: unknown;
} {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === '23505'
  );
}

/** 仅按约束名判断是否手机号全局唯一冲突；不读取 pg DETAIL（可能含电话明文）。 */
function isUsersPhoneUniqueViolation(error: { readonly constraint?: unknown; readonly message?: unknown }): boolean {
  if (error.constraint === 'users_phone_key') {
    return true;
  }
  return typeof error.message === 'string' && error.message.includes('users_phone_key');
}

interface HandleDbErrorOptions {
  /** 资料编辑路径把 users_phone_key 映射为「手机号已存在」；创建路径保持原口径。 */
  readonly phoneConstraint?: boolean;
}

async function handleDbError(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: CompanyMembersRoutesDeps,
  error: unknown,
  options: HandleDbErrorOptions = {},
): Promise<boolean> {
  if (isDbUnavailableError(error)) {
    deps.logger.warn(
      { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
      'database query failed',
    );
    databaseUnavailable(reply, request.id);
    return true;
  }
  if (isUniqueViolationError(error)) {
    // 只记录错误类型与约束码，不写 pg 的 DETAIL（可能含电话等业务值）。
    deps.logger.warn(
      { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown', dbCode: '23505' },
      'unique constraint violation',
    );
    if (options.phoneConstraint === true && isUsersPhoneUniqueViolation(error)) {
      memberPhoneExists(reply, request.id);
      return true;
    }
    memberAlreadyExists(reply, request.id);
    return true;
  }
  if (error instanceof DataError) {
    if (error.code === DATA_ERROR_CODES.memberNotFound) {
      memberNotFound(reply, request.id);
      return true;
    }
    if (error.code === DATA_ERROR_CODES.memberAlreadyExists) {
      memberAlreadyExists(reply, request.id);
      return true;
    }
    if (error.code === DATA_ERROR_CODES.memberPhoneExists) {
      memberPhoneExists(reply, request.id);
      return true;
    }
    if (error.code === DATA_ERROR_CODES.memberUpdateConflict) {
      memberUpdateConflict(reply, request.id);
      return true;
    }
    if (error.code === DATA_ERROR_CODES.cannotDeactivateOwner) {
      sendError(reply, request.id, 409, ERROR_CODES.cannotModifyOwner, '不能停用主管理员');
      return true;
    }
  }
  return false;
}

async function loadActorMember(
  db: Db,
  scope: TenantScope,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const memberId = request.access?.memberId;
  if (memberId === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const actor = await findTenantMemberById(db, scope, memberId);
  if (actor === null || !actor.isActive) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return actor;
}

function memberResponse(member: CompanyMemberSummary) {
  return member;
}

function ensureRoleAssignable(
  reply: FastifyReply,
  requestId: string,
  roleCode: TenantRoleCode,
  actorIsOwner: boolean,
): boolean {
  if (roleCode === 'company_admin' && !actorIsOwner) {
    sendError(reply, requestId, 403, ERROR_CODES.forbidden, '只有主管理员能指定公司管理员');
    return false;
  }
  return true;
}

export function registerCompanyMemberRoutes(app: FastifyInstance, deps: CompanyMembersRoutesDeps): void {
  app.get(
    '/company/members',
    { config: { access: { permission: 'company.member.view', scope: 'tenant' } } },
    async (request, reply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const scope = getScope(request, reply);
      if (scope === null) {
        return;
      }
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }
      const { page, pageSize, name, role, status } = parsed.data;
      try {
        const result = await listCompanyMembers(
          deps.db,
          scope,
          {
            page,
            pageSize,
            ...(name !== undefined && name.length > 0 ? { name } : {}),
            ...(role !== undefined ? { roleCode: role } : {}),
            ...(status !== undefined ? { status } : {}),
          },
          request.access!.userId,
        );
        const actor = await loadActorMember(deps.db, scope, request, reply);
        if (actor === null) {
          return;
        }
        reply.type('application/json; charset=utf-8').send({
          ...result,
          page,
          pageSize,
          viewer: {
            isOwner: actor.isOwner,
            canManage: request.access!.permissions.includes('company.member.manage'),
          },
        });
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.get(
    '/company/members/:memberId',
    { config: { access: { permission: 'company.member.view', scope: 'tenant' } } },
    async (request, reply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const scope = getScope(request, reply);
      if (scope === null) {
        return;
      }
      const params = z.object({ memberId: z.string().uuid() }).safeParse(request.params);
      if (!params.success) {
        invalidRequest(reply, request.id);
        return;
      }
      try {
        const canManage = request.access!.permissions.includes('company.member.manage');
        const member = await findCompanyMemberProfile(
          deps.db,
          scope,
          params.data.memberId,
          request.access!.userId,
          canManage,
        );
        if (member === null) {
          memberNotFound(reply, request.id);
          return;
        }
        reply.type('application/json; charset=utf-8').send(member);
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.post(
    '/company/members',
    { config: { access: { permission: 'company.member.manage', scope: 'tenant' } } },
    async (request, reply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const scope = getScope(request, reply);
      if (scope === null) {
        return;
      }
      const parsed = createBodySchema.safeParse(request.body);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }
      const input = parsed.data;
      try {
        const actor = await loadActorMember(deps.db, scope, request, reply);
        if (actor === null) {
          return;
        }
        if (!ensureRoleAssignable(reply, request.id, input.roleCode, actor.isOwner)) {
          return;
        }

        const outcome = await deps.db.transaction(async (tx) => {
          let user = await findUserByPhone(tx, input.phone);
          if (user === null) {
            if (Buffer.byteLength(input.password, 'utf8') > MAX_PASSWORD_BYTES) {
              return { kind: 'passwordTooLong' } as const;
            }
            let passwordHash: string;
            try {
              passwordHash = await hashPassword(input.password, passwordHashPolicyFrom(deps.env));
            } catch (error) {
              if (error instanceof PasswordError) {
                return { kind: 'invalidPassword' } as const;
              }
              throw error;
            }
            user = await createUser(tx, {
              phone: input.phone,
              displayName: input.name,
              passwordHash,
            });
          } else {
            const existing = await findCompanyMemberByUser(tx, scope, user.id);
            if (existing !== null) {
              throw new DataError(DATA_ERROR_CODES.memberAlreadyExists, '该用户已是本公司成员');
            }
          }

          const effectiveRole: MemberManageableRoleCode =
            input.roleCode === 'company_admin' ? 'company_user' : input.roleCode;
          const roleId = await findRoleIdByCode(tx, effectiveRole);
          const added = await addTenantMember(tx, scope, {
            userId: user.id,
            kind: 'staff',
            roleId,
            isActive: input.isActive,
          });
          if (input.roleCode === 'company_admin') {
            await setCompanyMemberRole(tx, scope, added.id, 'company_admin');
          }
          const member = await findCompanyMemberDetail(tx, scope, added.id, request.access!.userId);
          if (member === null) {
            throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
          }
          return { kind: 'created', member } as const;
        });

        if (outcome.kind === 'passwordTooLong') {
          sendError(reply, request.id, 400, ERROR_CODES.passwordPolicy, '初始密码过长');
          return;
        }
        if (outcome.kind === 'invalidPassword') {
          sendError(reply, request.id, 400, ERROR_CODES.passwordPolicy, '初始密码不合法');
          return;
        }
        reply
          .code(201)
          .type('application/json; charset=utf-8')
          .send(memberResponse(outcome.member));
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.patch(
    '/company/members/:memberId/role',
    { config: { access: { permission: 'company.member.manage', scope: 'tenant' } } },
    async (request, reply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const scope = getScope(request, reply);
      if (scope === null) {
        return;
      }
      const params = z.object({ memberId: z.string().uuid() }).safeParse(request.params);
      const body = roleBodySchema.safeParse(request.body);
      if (!params.success || !body.success) {
        invalidRequest(reply, request.id);
        return;
      }
      try {
        const target = await findCompanyMemberDetail(
          deps.db,
          scope,
          params.data.memberId,
          request.access!.userId,
        );
        if (target === null) {
          memberNotFound(reply, request.id);
          return;
        }
        const actor = await loadActorMember(deps.db, scope, request, reply);
        if (actor === null) {
          return;
        }
        if (target.id === actor.id) {
          sendError(reply, request.id, 409, ERROR_CODES.cannotModifySelf, '不能修改自己的角色');
          return;
        }
        if (target.isOwner) {
          sendError(reply, request.id, 409, ERROR_CODES.cannotModifyOwner, '不能修改主管理员的角色');
          return;
        }
        if (target.roleCode === 'company_admin' && !actor.isOwner) {
          sendError(reply, request.id, 403, ERROR_CODES.forbidden, '只有主管理员能修改公司管理员');
          return;
        }
        if (!ensureRoleAssignable(reply, request.id, body.data.roleCode, actor.isOwner)) {
          return;
        }
        await setCompanyMemberRole(deps.db, scope, target.id, body.data.roleCode);
        const updated = await findCompanyMemberDetail(deps.db, scope, target.id, request.access!.userId);
        if (updated === null) {
          memberNotFound(reply, request.id);
          return;
        }
        reply.type('application/json; charset=utf-8').send(memberResponse(updated));
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.patch(
    '/company/members/:memberId',
    { config: { access: { permission: 'company.member.manage', scope: 'tenant' } } },
    async (request, reply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const scope = getScope(request, reply);
      if (scope === null) {
        return;
      }
      const params = z.object({ memberId: z.string().uuid() }).safeParse(request.params);
      const body = updateProfileBodySchema.safeParse(request.body);
      if (!params.success || !body.success) {
        invalidRequest(reply, request.id);
        return;
      }
      try {
        const target = await findCompanyMemberProfile(
          deps.db,
          scope,
          params.data.memberId,
          request.access!.userId,
          true,
        );
        if (target === null) {
          memberNotFound(reply, request.id);
          return;
        }
        const actor = await loadActorMember(deps.db, scope, request, reply);
        if (actor === null) {
          return;
        }
        if (target.isOwner) {
          sendError(reply, request.id, 409, ERROR_CODES.cannotModifyOwner, '不能编辑主管理员的资料');
          return;
        }
        if (target.roleCode === 'company_admin' && !actor.isOwner) {
          sendError(reply, request.id, 403, ERROR_CODES.forbidden, '只有主管理员能编辑公司管理员');
          return;
        }

        const input = body.data;
        const updated = await updateCompanyMemberProfile(
          deps.db,
          scope,
          target.id,
          {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.phone !== undefined ? { phone: input.phone } : {}),
            ...(input.idCardLast6 !== undefined ? { idCardLast6: input.idCardLast6 } : {}),
            ...(input.updatedAt !== undefined ? { expectedUpdatedAt: input.updatedAt } : {}),
          },
          request.access!.userId,
        );
        reply.type('application/json; charset=utf-8').send(updated);
      } catch (error) {
        if (await handleDbError(request, reply, deps, error, { phoneConstraint: true })) {
          return;
        }
        throw error;
      }
    },
  );

  const setActive = (active: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (deps.db === null) {
      databaseUnavailable(reply, request.id);
      return;
    }
    const scope = getScope(request, reply);
    if (scope === null) {
      return;
    }
    const parsed = z.object({ memberId: z.string().uuid() }).safeParse(request.params);
    if (!parsed.success) {
      invalidRequest(reply, request.id);
      return;
    }
    try {
      const target = await findCompanyMemberDetail(
        deps.db,
        scope,
        parsed.data.memberId,
        request.access!.userId,
      );
      if (target === null) {
        memberNotFound(reply, request.id);
        return;
      }
      const actor = await loadActorMember(deps.db, scope, request, reply);
      if (actor === null) {
        return;
      }
      if (!active && target.id === actor.id) {
        sendError(reply, request.id, 409, ERROR_CODES.cannotModifySelf, '不能停用自己');
        return;
      }
      if (target.isOwner) {
        sendError(reply, request.id, 409, ERROR_CODES.cannotModifyOwner, '不能停用主管理员');
        return;
      }
      if (target.roleCode === 'company_admin' && !actor.isOwner) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '只有主管理员能停用公司管理员');
        return;
      }
      await setCompanyMemberActive(deps.db, scope, target.id, active);
      const updated = await findCompanyMemberDetail(deps.db, scope, target.id, request.access!.userId);
      if (updated === null) {
        memberNotFound(reply, request.id);
        return;
      }
      reply.type('application/json; charset=utf-8').send(memberResponse(updated));
    } catch (error) {
      if (await handleDbError(request, reply, deps, error)) {
        return;
      }
      throw error;
    }
  };

  app.post(
    '/company/members/:memberId/deactivate',
    { config: { access: { permission: 'company.member.manage', scope: 'tenant' } } },
    setActive(false),
  );
  app.post(
    '/company/members/:memberId/activate',
    { config: { access: { permission: 'company.member.manage', scope: 'tenant' } } },
    setActive(true),
  );
}
