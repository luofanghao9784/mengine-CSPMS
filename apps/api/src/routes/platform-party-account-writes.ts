import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import { resolveRegionPath } from '../data/authority-regions.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  createPlatformParty,
  openPlatformPartyContact,
  updatePlatformPartyContact,
  type CreatePlatformPartyInput,
} from '../data/platform-party-account-writes.ts';
import { ERROR_CODES } from '../errors.ts';
import type { ApiEnv } from '../env.ts';
import type { AppLogger } from '../logging.ts';
import {
  editErrorContextOf,
  handleKnownAccountError,
  memberIdParamSchema,
  openAccountBodySchema,
  partyIdParamSchema,
  partyTypeQuerySchema,
  presentAccount,
  updateAccountBodySchema,
} from './party-accounts.ts';
import {
  createPartyBodySchema,
  handleKnownError,
  hasDerivedRegionField,
  normalized,
  presentParty,
  rawBodyHasKey,
  validateCreditCode,
  validatePhone,
} from './parties.ts';
import {
  databaseUnavailable,
  requirePlatformAdmin,
  sendError,
} from './platform-users.ts';

/**
 * F-90-2 平台越租户开户与编辑参建单位联系人 API。
 *
 * 平台管理员在请求显式指定的目标公司（查询串 `tenantId`，UUID）下执行三个写动作：
 *   1. `POST /platform/parties?tenantId=`：新建单位，可带首联系人并同一事务开户；
 *   2. `POST /platform/parties/:partyId/contacts?type=&tenantId=`：给已有单位加联系人；
 *   3. `PATCH /platform/parties/:partyId/contacts/:memberId?type=&tenantId=`：编辑联系人。
 *
 * 三个入口全部复用公司侧 F-97-8/9 的既有服务与 zod schema，不复制业务逻辑：
 * 字段校验、电话全局唯一 409「联系电话已存在」、一次性口令 + `Cache-Control: no-store`、
 * 首登强制改密、项目授权（建设/施工限已关联项目、主管部门补建关联）与公司侧一致。
 *
 * 目标公司只来自查询串 `tenantId`，不读取 `X-Tenant-Id`；公司不存在或已停用、
 * 单位/联系人不属于该公司一律 404，不泄露存在性。路由声明 `platformAdmin` 后，
 * 处理函数内再调用 `requirePlatformAdmin` 复核，公司管理员/外部联系人/普通员工 403，
 * 未登录 401。响应与日志不含明文手机号、口令或口令摘要。
 */

export interface PlatformPartyAccountWriteRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
}

/** 新建单位：查询串只接受显式目标公司；缺失或非法 UUID 一律 400（先于查库）。 */
const createPartyQuerySchema = z.object({
  tenantId: z.string().uuid().transform((value) => value.toLowerCase()),
});

/** 单资源账号写接口：沿用公司侧 `?type=` 严格校验，并额外要求显式 `tenantId`。 */
const platformPartyAccountQuerySchema = partyTypeQuerySchema.extend({
  tenantId: z.string().uuid().transform((value) => value.toLowerCase()),
});

/**
 * 公司侧新建单位 body 不是 strict；平台入口在此克隆为 strict，拒绝口令等多余字段，
 * 且不改变公司侧原 schema 行为。联系电话仍复用公司侧同一校验。
 */
const platformCreatePartyBodySchema = createPartyBodySchema.strict();

function invalidRequest(
  reply: FastifyReply,
  requestId: string,
  message = '有字段未填写或格式错误！',
): void {
  sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, message);
}

/** 不存在与停用同一安全文案：不回显公司 ID/名称，不泄露是否曾经存在。 */
export function targetTenantUnavailable(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 404, ERROR_CODES.tenantNotFound, '公司不存在或已停用');
}

/** F-90-3 状态入口复用同一严格解析与 400 文案，避免两侧校验口径分叉。 */
export function parseOrReply<T>(
  schema: z.ZodType<T>,
  value: unknown,
  reply: FastifyReply,
  requestId: string,
): T | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    invalidRequest(reply, requestId);
    return undefined;
  }
  return parsed.data;
}

type KnownErrorMapper = (
  error: unknown,
  reply: FastifyReply,
  requestId: string,
) => boolean;

/**
 * 与公司侧一致：数据库不可用 503；已知业务错误交给公司侧导出的同一映射函数；
 * 其他异常照常抛出，由全局错误处理记录（不在此吞异常）。
 *
 * F-90-3 状态入口复用同一 503 / 已知错误映射，不另写一套异常处理。
 */
export async function runWithDb<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: PlatformPartyAccountWriteRoutesDeps,
  mapKnownError: KnownErrorMapper,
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
    if (mapKnownError(error, reply, request.id)) {
      return undefined;
    }
    throw error;
  }
}

export function registerPlatformPartyAccountWriteRoutes(
  app: FastifyInstance,
  deps: PlatformPartyAccountWriteRoutesDeps,
): void {
  app.post(
    '/platform/parties',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }

      const query = parseOrReply(createPartyQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      if (hasDerivedRegionField(request.body)) {
        invalidRequest(reply, request.id, '不接受地区派生字段');
        return;
      }
      const body = parseOrReply(
        platformCreatePartyBodySchema,
        request.body,
        reply,
        request.id,
      );
      if (body === undefined) {
        return;
      }

      // 以下校验顺序与公司侧 `POST /company/parties` 完全一致，复用同一批纯函数。
      const creditCode = normalized(body.creditCode);
      const contactPhone = normalized(body.contactPhone);
      const projectIds = body.projectIds ?? [];

      const regionCodesProvided = rawBodyHasKey(request.body, 'regionCodes');
      if (regionCodesProvided && body.type !== 'authority') {
        invalidRequest(reply, request.id, '仅主管部门可设置地区路径');
        return;
      }
      let regionCodes: readonly string[] | null = null;
      if (body.regionCodes !== undefined && body.regionCodes !== null) {
        if (resolveRegionPath(body.regionCodes) === null) {
          invalidRequest(reply, request.id, '地区省市区路径不正确');
          return;
        }
        regionCodes = body.regionCodes;
      }
      if (body.type === 'authority' && projectIds.length > 0) {
        invalidRequest(reply, request.id, '主管部门不能关联项目');
        return;
      }
      const creditError = validateCreditCode(creditCode, body.type === 'owner');
      if (creditError !== null) {
        invalidRequest(reply, request.id, creditError);
        return;
      }
      const phoneError = validatePhone(contactPhone);
      if (phoneError !== null) {
        invalidRequest(reply, request.id, phoneError);
        return;
      }

      const input: CreatePlatformPartyInput = {
        tenantId: query.tenantId,
        type: body.type,
        name: body.name,
        creditCode,
        region: normalized(body.region),
        regionCodes,
        contactName: normalized(body.contactName),
        contactPhone,
        remark: normalized(body.remark),
        isActive: body.isActive ?? true,
        projectIds,
        ...(body.firstContact === undefined ? {} : { firstContact: body.firstContact }),
      };

      const result = await runWithDb(
        request,
        reply,
        deps,
        handleKnownError,
        async (db) => createPlatformParty(db, scope, input, passwordHashPolicyFrom(deps.env)),
      );
      if (result === undefined) {
        return;
      }
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }

      const response = presentParty(result.party);
      if (result.account === null || result.temporaryPassword === null) {
        reply.code(201).type('application/json; charset=utf-8').send(response);
        return;
      }
      // 一次性口令只在此次成功响应出现一次；详情/列表/日志/审计均不返回。
      reply
        .header('cache-control', 'no-store')
        .code(201)
        .type('application/json; charset=utf-8')
        .send({
          ...response,
          account: presentAccount(result.account),
          temporaryPassword: result.temporaryPassword,
        });
    },
  );

  app.post(
    '/platform/parties/:partyId/contacts',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }

      const params = parseOrReply(partyIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(
        platformPartyAccountQuerySchema,
        request.query,
        reply,
        request.id,
      );
      if (query === undefined) {
        return;
      }
      const body = parseOrReply(openAccountBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const result = await runWithDb(
        request,
        reply,
        deps,
        (error, currentReply, requestId) =>
          handleKnownAccountError(error, currentReply, requestId, 'open'),
        async (db) =>
          openPlatformPartyContact(
            db,
            scope,
            {
              tenantId: query.tenantId,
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
      if (result === undefined) {
        return;
      }
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }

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
    '/platform/parties/:partyId/contacts/:memberId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }

      const params = parseOrReply(memberIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(
        platformPartyAccountQuerySchema,
        request.query,
        reply,
        request.id,
      );
      if (query === undefined) {
        return;
      }
      const body = parseOrReply(updateAccountBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const result = await runWithDb(
        request,
        reply,
        deps,
        (error, currentReply, requestId) =>
          handleKnownAccountError(error, currentReply, requestId, editErrorContextOf(body)),
        async (db) =>
          updatePlatformPartyContact(db, scope, {
            tenantId: query.tenantId,
            partyId: params.partyId,
            type: query.type,
            memberId: params.memberId,
            ...(body.name === undefined ? {} : { name: body.name }),
            ...(body.phone === undefined ? {} : { phone: body.phone }),
            ...(body.projectIds === undefined ? {} : { projectIds: body.projectIds }),
            ...(body.partyAccess === undefined ? {} : { partyAccess: body.partyAccess }),
          }),
      );
      if (result === undefined) {
        return;
      }
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }

      reply.type('application/json; charset=utf-8').send({
        account: presentAccount(result.account),
      });
    },
  );
}