import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { redactPhone } from '@mengine/shared';
import { z } from 'zod';

import '../session/session-types.ts';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import {
  findPartyAccount,
  findPartyContactForState,
  openPartyAccount,
  resetPartyAccountPassword,
  updatePartyAccount,
  type PartyAccountRecord,
} from '../data/party-accounts.ts';
import { revokePartyAccountSessions } from '../data/party-account-sessions.ts';
import {
  activatePartyContact,
  deactivatePartyContact,
  deletePartyContact,
} from '../data/party-state.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ApiEnv } from '../env.ts';
import { scopeFromAccess, type TenantScope } from '../permissions/scope.ts';

/**
 * F-97-9 联系人开户、资料编辑与重置口令接口。
 *
 * 入口沿用 F-97-6 的「类型进路径（`?type=`）、严格校验」约定与 `company.party.manage`
 * 守卫：给已有单位加第二个联系人 / 旧文字联系人由管理员显式提交姓名与手机号开户
 * 共用 `POST …/contacts`；编辑白名单资料走 `PATCH`；重置口令复用 F-94 服务。
 *
 * 一次性口令只在开户/重置成功的当次响应展示一次，响应带 `Cache-Control: no-store`；
 * 响应与日志一律不含明文手机号（统一用公共 `redactPhone`）、口令或口令摘要。
 * 联系人级停用/删除仍无 HTTP 入口（F-97-7 / PC-57）。
 */

const partyTypeSchema = z.enum(['authority', 'owner', 'contractor']);

/**
 * #339：联系电话即登录号，上限必须能通过登录页校验。
 * 与 apps/web/src/lib/login-validation.ts 的 `PHONE_MAX_LENGTH` 保持一致。
 */
export const ACCOUNT_PHONE_MAX_LENGTH = 20;
export const ACCOUNT_PHONE_MIN_LENGTH = 5;

/**
 * 可打印的座机/手机号字符集：数字、`+`、`-`、`(`、`)`，且至少包含 1 位数字。
 * 掩码 `*` 与空白不在字符集内（下方仍单独给出更明确的错误文案）。
 */
const ACCOUNT_PHONE_PATTERN = /^(?=.*[0-9])[0-9+\-()]{5,20}$/u;

const accountPhoneSchema = z
  .string()
  .trim()
  .min(ACCOUNT_PHONE_MIN_LENGTH)
  .max(ACCOUNT_PHONE_MAX_LENGTH)
  .refine((value) => !value.includes('*'), '联系电话不能是掩码')
  .refine((value) => !/\s/u.test(value), '联系电话不能包含空白')
  .refine((value) => ACCOUNT_PHONE_PATTERN.test(value), '联系电话格式不正确');

/** 开户/编辑联系人共用的联系电话字段；创建单位携带首联系人时复用同一校验。 */
export const accountContactPhoneSchema = accountPhoneSchema;

const contactNameSchema = z.string().trim().min(1).max(50);
const projectIdsSchema = z
  .array(z.string().uuid().transform((value) => value.toLowerCase()))
  .max(200);

export const partyIdParamSchema = z.object({
  partyId: z.string().uuid().transform((value) => value.toLowerCase()),
});
export const memberIdParamSchema = z.object({
  partyId: z.string().uuid().transform((value) => value.toLowerCase()),
  memberId: z.string().uuid().transform((value) => value.toLowerCase()),
});
/** 单资源账号接口必须显式带单位类型，缺/非法/重复一律 400（先于查库）。 */
export const partyTypeQuerySchema = z.object({ type: partyTypeSchema });

export const openAccountBodySchema = z
  .object({
    name: contactNameSchema,
    phone: accountPhoneSchema,
    projectIds: projectIdsSchema.optional(),
    partyAccess: z.number().int().min(0).max(7).optional(),
  })
  .strict();

export const updateAccountBodySchema = z
  .object({
    name: contactNameSchema.optional(),
    phone: accountPhoneSchema.optional(),
    projectIds: projectIdsSchema.optional(),
    partyAccess: z.number().int().min(0).max(7).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined ||
      value.phone !== undefined ||
      value.projectIds !== undefined ||
      value.partyAccess !== undefined,
    { message: '至少提交一项可编辑字段' },
  );

/** 联系人启停只接受严格 `{ isActive: boolean }`，多余字段 400；平台单位启停入口复用同一 schema。 */
export const contactStatusBodySchema = z.object({ isActive: z.boolean() }).strict();

export interface PartyAccountRoutesDeps {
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

function invalidRequest(reply: FastifyReply, requestId: string, message?: string): void {
  sendError(
    reply,
    requestId,
    400,
    ERROR_CODES.invalidRequest,
    message ?? '有字段未填写或格式错误！',
  );
}

/** 对外账号白名单：电话一律脱敏，不返回 userId、租户列或凭据。 */
export function presentAccount(account: PartyAccountRecord) {
  return {
    memberId: account.memberId,
    name: account.name,
    phoneMasked: redactPhone(account.phone) ?? null,
    isActive: account.isActive,
    partyAccess: account.partyAccess,
    projectIds: [...account.projectIds],
    accountStatus: 'opened' as const,
  };
}

function parseOrReply<T>(
  schema: z.ZodType<T>,
  value: unknown,
  reply: FastifyReply,
  requestId: string,
  message?: string,
): T | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    invalidRequest(reply, requestId, message);
    return undefined;
  }
  return parsed.data;
}

function tenantScopeOf(request: FastifyRequest): TenantScope {
  if (request.access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(request.access);
  if (scope.kind !== 'tenant') {
    throw new Error('联系人账号接口须在公司租户范围上下文执行');
  }
  return scope;
}

/** 只按约束名判断 `users.phone` 唯一冲突；不读 pg DETAIL，避免把电话明文带进错误链。 */
function isUsersPhoneError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { readonly code?: unknown; readonly constraint?: unknown; readonly message?: unknown };
  if (candidate.code !== '23505') {
    return false;
  }
  return (
    candidate.constraint === 'users_phone_key' ||
    (typeof candidate.message === 'string' && candidate.message.includes('users_phone_key'))
  );
}

export type AccountErrorContext = 'open' | 'edit' | 'edit-name' | 'edit-name-phone' | 'reset';

/** 编辑联系人的错误上下文：区分仅改姓名、姓名与电话同改，使 409 文案与实际被拒的修改一致。 */
export function editErrorContextOf(body: {
  readonly name?: string | undefined;
  readonly phone?: string | undefined;
}): AccountErrorContext {
  if (body.name === undefined) {
    return 'edit';
  }
  return body.phone === undefined ? 'edit-name' : 'edit-name-phone';
}

/**
 * 账号接口的已知错误映射。受保护/多归属身份在编辑手机号与重置口令时都是 409；
 * 不区分具体原因，也不回传占用者、归属公司或内部标识。
 */
function permissionDeniedMessage(context: AccountErrorContext): string {
  switch (context) {
    case 'edit':
      return '该账号不能修改联系电话，请联系平台管理员';
    case 'edit-name':
      return '该账号不能修改姓名，请联系平台管理员';
    case 'edit-name-phone':
      return '该账号不能修改姓名或联系电话，请联系平台管理员';
    default:
      return '该账号不能由公司管理员重置，请联系平台管理员';
  }
}

export function handleKnownAccountError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
  context: AccountErrorContext,
): boolean {
  if (error instanceof DataError) {
    switch (error.code) {
      case DATA_ERROR_CODES.memberNotFound:
        sendError(
          reply,
          requestId,
          404,
          ERROR_CODES.notFound,
          context === 'open' ? '该单位不存在' : '联系人不存在',
        );
        return true;
      case DATA_ERROR_CODES.memberPhoneExists:
        sendError(reply, requestId, 409, ERROR_CODES.memberPhoneExists, '联系电话已存在');
        return true;
      case DATA_ERROR_CODES.memberInactive:
        sendError(
          reply,
          requestId,
          409,
          ERROR_CODES.accountDisabled,
          context === 'open' ? '该单位当前不可用' : '该联系人当前不可用',
        );
        return true;
      case DATA_ERROR_CODES.permissionDenied:
        sendError(
          reply,
          requestId,
          409,
          ERROR_CODES.partyAccountProtected,
          permissionDeniedMessage(context),
        );
        return true;
      case DATA_ERROR_CODES.projectNotFound:
        sendError(reply, requestId, 404, ERROR_CODES.partyProjectInvalid, error.message);
        return true;
      case DATA_ERROR_CODES.invalidPartyAccess:
        invalidRequest(reply, requestId, '访问位必须是 0–7 的整数；施工单位不能提交访问位');
        return true;
      default:
        return false;
    }
  }
  if (isUsersPhoneError(error)) {
    sendError(reply, requestId, 409, ERROR_CODES.memberPhoneExists, '联系电话已存在');
    return true;
  }
  return false;
}

export function registerPartyAccountRoutes(
  app: FastifyInstance,
  deps: PartyAccountRoutesDeps,
): void {
  async function runWithDb<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    context: AccountErrorContext,
    fn: (db: Db) => Promise<T>,
  ): Promise<T | undefined> {
    if (deps.db === null) {
      databaseUnavailable(reply, request.id);
      return undefined;
    }
    try {
      return await fn(deps.db);
    } catch (error) {
      if (isDbUnavailableError(error)) {
        deps.logger.warn(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'database query failed',
        );
        databaseUnavailable(reply, request.id);
        return undefined;
      }
      if (handleKnownAccountError(error, reply, request.id, context)) {
        return undefined;
      }
      throw error;
    }
  }

  app.post(
    '/company/parties/:partyId/contacts',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(partyIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      const body = parseOrReply(openAccountBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const result = await runWithDb(request, reply, 'open', async (db) => {
        const scope = tenantScopeOf(request);
        return db.transaction(async (tx) =>
          openPartyAccount(
            tx,
            scope,
            {
              partyId: params.partyId,
              type: query.type,
              name: body.name,
              phone: body.phone,
              ...(body.projectIds === undefined ? {} : { projectIds: body.projectIds }),
              ...(body.partyAccess === undefined ? {} : { partyAccess: body.partyAccess }),
            },
            passwordHashPolicyFrom(deps.env),
          ),
        );
      });
      if (result === undefined) {
        return;
      }

      // 一次性口令只在此次响应出现一次；列表/详情/日志/审计均不返回。
      reply
        .header('cache-control', 'no-store')
        .code(201)
        .type('application/json; charset=utf-8')
        .send({
          account: presentAccount(result.account),
          temporaryPassword: result.temporaryPassword,
        });
    },
  );

  app.patch(
    '/company/parties/:partyId/contacts/:memberId',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(memberIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      const body = parseOrReply(updateAccountBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const account = await runWithDb(request, reply, editErrorContextOf(body), async (db) => {
        const scope = tenantScopeOf(request);
        return db.transaction(async (tx) =>
          updatePartyAccount(tx, scope, {
            partyId: params.partyId,
            type: query.type,
            memberId: params.memberId,
            ...(body.name === undefined ? {} : { name: body.name }),
            ...(body.phone === undefined ? {} : { phone: body.phone }),
            ...(body.projectIds === undefined ? {} : { projectIds: body.projectIds }),
            ...(body.partyAccess === undefined ? {} : { partyAccess: body.partyAccess }),
          }),
        );
      });
      if (account === undefined) {
        return;
      }
      reply.type('application/json; charset=utf-8').send({ account: presentAccount(account) });
    },
  );

  app.post(
    '/company/parties/:partyId/contacts/:memberId/reset-password',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(memberIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      const actorUserId = request.access?.userId;
      if (actorUserId === undefined) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
        return;
      }

      const result = await runWithDb(request, reply, 'reset', async (db) => {
        const scope = tenantScopeOf(request);
        return resetPartyAccountPassword(db, scope, {
          partyId: params.partyId,
          type: query.type,
          memberId: params.memberId,
          actorUserId,
          passwordPolicy: passwordHashPolicyFrom(deps.env),
          ipAddress: request.ip,
        });
      });
      if (result === undefined) {
        return;
      }
      if (result === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '联系人不存在');
        return;
      }
      reply
        .header('cache-control', 'no-store')
        .code(200)
        .type('application/json; charset=utf-8')
        .send({ temporaryPassword: result.temporaryPassword });
    },
  );

  /**
   * 联系人级启停（PC-67 ②）：先把「属于该单位且单位类型一致、未软删」核对放在同一事务内，
   * 再调用 F-97-7 状态服务；真实状态转换才吊销会话并递增一次 `token_version`。
   */
  app.patch(
    '/company/parties/:partyId/contacts/:memberId/status',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(memberIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      const body = parseOrReply(contactStatusBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const account = await runWithDb(request, reply, 'edit', async (db) => {
        const scope = tenantScopeOf(request);
        return db.transaction(async (tx) => {
          const target = await findPartyContactForState(
            tx,
            scope,
            params.partyId,
            query.type,
            params.memberId,
          );
          if (target === null) {
            return null;
          }
          const transition = body.isActive
            ? await activatePartyContact(tx, scope, target.memberId)
            : await deactivatePartyContact(tx, scope, target.memberId);
          if (transition === 'not-found') {
            return null;
          }
          if (transition.affectedUserIds.length > 0) {
            await revokePartyAccountSessions(tx, transition.affectedUserIds);
          }
          return findPartyAccount(tx, scope, params.partyId, target.memberId);
        });
      });
      if (account === undefined) {
        return;
      }
      if (account === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '联系人不存在');
        return;
      }
      reply.type('application/json; charset=utf-8').send({ account: presentAccount(account) });
    },
  );

  /** 联系人软删（PC-67 ②）：成功后 204，重复删除按 404。 */
  app.delete(
    '/company/parties/:partyId/contacts/:memberId',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(memberIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }

      const deleted = await runWithDb(request, reply, 'edit', async (db) => {
        const scope = tenantScopeOf(request);
        return db.transaction(async (tx) => {
          const target = await findPartyContactForState(
            tx,
            scope,
            params.partyId,
            query.type,
            params.memberId,
          );
          if (target === null) {
            return false;
          }
          const transition = await deletePartyContact(tx, scope, target.memberId);
          if (transition === 'not-found') {
            return false;
          }
          if (transition.affectedUserIds.length > 0) {
            await revokePartyAccountSessions(tx, transition.affectedUserIds);
          }
          return true;
        });
      });
      if (deleted === undefined) {
        return;
      }
      if (!deleted) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '联系人不存在');
        return;
      }
      reply.code(204).send();
    },
  );
}