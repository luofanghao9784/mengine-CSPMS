import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import {
  deletePlatformParty,
  deletePlatformPartyContact,
  updatePlatformPartyContactState,
  updatePlatformPartyState,
} from '../data/platform-party-account-state.ts';
import { ERROR_CODES } from '../errors.ts';
import type { ApiEnv } from '../env.ts';
import type { AppLogger } from '../logging.ts';
import {
  contactStatusBodySchema,
  handleKnownAccountError,
  memberIdParamSchema,
  partyIdParamSchema,
  partyTypeQuerySchema,
  presentAccount,
} from './party-accounts.ts';
import { handleKnownError, presentParty } from './parties.ts';
import {
  parseOrReply,
  runWithDb,
  targetTenantUnavailable,
} from './platform-party-account-writes.ts';
import { requirePlatformAdmin, sendError } from './platform-users.ts';

/**
 * F-90-3 平台越租户启停与软删参建单位及其联系人 API。
 *
 * 平台管理员在请求显式指定的目标公司（查询串 `tenantId`，UUID）下执行四个动作：
 *   1. `PATCH /platform/parties/:partyId/status?type=&tenantId=`：单位启停，只接受
 *      `{ isActive: boolean }`（strict），不接受任何资料字段；
 *   2. `DELETE /platform/parties/:partyId?type=&tenantId=`：单位软删（204）；
 *   3. `PATCH /platform/parties/:partyId/contacts/:memberId/status?type=&tenantId=`：
 *      联系人启停，复用公司侧同一严格 body；
 *   4. `DELETE /platform/parties/:partyId/contacts/:memberId?type=&tenantId=`：
 *      联系人软删（204，重复删除 404）。
 *
 * 四个入口全部复用公司侧 F-97-7 的状态服务与会话吊销口径（不另写吊销逻辑）：
 * 真实状态转换才在同一事务内全局吊销受影响用户会话并让 `token_version` 只加一次；
 * 重复操作不递增版本，启用不复活旧令牌。响应形状与公司侧对应入口一致：单位启停
 * 返回 `presentParty` 之后的单位对象，联系人启停返回 `presentAccount`（电话脱敏）。
 *
 * 目标公司只来自查询串 `tenantId`，不读取 `X-Tenant-Id`；公司不存在或已停用、
 * 单位/联系人不属于该公司、`type` 与单位类型不符一律 404，不泄露存在性。
 * 路由声明 `platformAdmin` 后，处理函数内再调用 `requirePlatformAdmin` 复核，
 * 公司管理员/外部联系人/普通员工 403，未登录 401。响应与日志不含明文手机号、
 * 口令或口令摘要。
 */

export interface PlatformPartyStateRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
}

/** 单资源状态入口：沿用公司侧 `?type=` 严格校验，并额外要求显式 `tenantId`。 */
const platformPartyStateQuerySchema = partyTypeQuerySchema.extend({
  tenantId: z.string().uuid().transform((value) => value.toLowerCase()),
});

export function registerPlatformPartyAccountStateRoutes(
  app: FastifyInstance,
  deps: PlatformPartyStateRoutesDeps,
): void {
  app.patch(
    '/platform/parties/:partyId/status',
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
        platformPartyStateQuerySchema,
        request.query,
        reply,
        request.id,
      );
      if (query === undefined) {
        return;
      }
      // 与公司侧同一严格 body：只接受 isActive，资料字段一律 400（PC-72 ①）。
      const body = parseOrReply(contactStatusBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const result = await runWithDb(
        request,
        reply,
        deps,
        handleKnownError,
        async (db) =>
          updatePlatformPartyState(db, scope, {
            tenantId: query.tenantId,
            partyId: params.partyId,
            type: query.type,
            isActive: body.isActive,
          }),
      );
      if (result === undefined) {
        return;
      }
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }
      if (result.kind === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该单位不存在');
        return;
      }

      reply.type('application/json; charset=utf-8').send(presentParty(result.party));
    },
  );

  app.delete(
    '/platform/parties/:partyId',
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
        platformPartyStateQuerySchema,
        request.query,
        reply,
        request.id,
      );
      if (query === undefined) {
        return;
      }

      const result = await runWithDb(
        request,
        reply,
        deps,
        handleKnownError,
        async (db) =>
          deletePlatformParty(db, scope, {
            tenantId: query.tenantId,
            partyId: params.partyId,
            type: query.type,
          }),
      );
      if (result === undefined) {
        return;
      }
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }
      if (result.kind === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该单位不存在');
        return;
      }
      if (result.kind === 'in-use') {
        // 三类预检原因与文案沿用公司侧 `partyDeleteReasonMessage`（PC-72 ④）。
        sendError(reply, request.id, 409, ERROR_CODES.partyInUse, result.message);
        return;
      }
      reply.code(204).send();
    },
  );

  app.patch(
    '/platform/parties/:partyId/contacts/:memberId/status',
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
        platformPartyStateQuerySchema,
        request.query,
        reply,
        request.id,
      );
      if (query === undefined) {
        return;
      }
      const body = parseOrReply(contactStatusBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const result = await runWithDb(
        request,
        reply,
        deps,
        (error, currentReply, requestId) =>
          handleKnownAccountError(error, currentReply, requestId, 'edit'),
        async (db) =>
          updatePlatformPartyContactState(db, scope, {
            tenantId: query.tenantId,
            partyId: params.partyId,
            type: query.type,
            memberId: params.memberId,
            isActive: body.isActive,
          }),
      );
      if (result === undefined) {
        return;
      }
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }
      if (result.kind === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '联系人不存在');
        return;
      }

      reply.type('application/json; charset=utf-8').send({ account: presentAccount(result.account) });
    },
  );

  app.delete(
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
        platformPartyStateQuerySchema,
        request.query,
        reply,
        request.id,
      );
      if (query === undefined) {
        return;
      }

      const result = await runWithDb(
        request,
        reply,
        deps,
        (error, currentReply, requestId) =>
          handleKnownAccountError(error, currentReply, requestId, 'edit'),
        async (db) =>
          deletePlatformPartyContact(db, scope, {
            tenantId: query.tenantId,
            partyId: params.partyId,
            type: query.type,
            memberId: params.memberId,
          }),
      );
      if (result === undefined) {
        return;
      }
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }
      if (result.kind === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '联系人不存在');
        return;
      }
      reply.code(204).send();
    },
  );
}