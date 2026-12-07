import { redactPhone } from '@mengine/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import {
  findPlatformPartyDetail,
  listPlatformProjectOptions,
} from '../data/platform-party-account-reads.ts';
import { ERROR_CODES } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import {
  partyIdParamSchema,
  partyTypeQuerySchema,
} from './party-accounts.ts';
import { handleKnownError, presentLegacyContact, presentPartyDetail } from './parties.ts';
import {
  parseOrReply,
  runWithDb,
  targetTenantUnavailable,
} from './platform-party-account-writes.ts';
import { requirePlatformAdmin, sendError } from './platform-users.ts';

/**
 * F-90-5 平台越租户参建单位只读详情与项目候选 API（PC-73 ② 的最小补齐）。
 *
 *   1. `GET /platform/parties/:partyId?type=&tenantId=`：返回与公司侧
 *      `GET /company/parties/:partyId` 同形状（party / legacyContact / accounts / projects），
 *      复用 `findPartyDetail` 与公司侧 present 函数；手机号只回脱敏值。
 *   2. `GET /platform/project-options?tenantId=&page=&pageSize=`：返回目标公司的项目候选
 *      `{ items: [{ id, name, code }], total, page, pageSize }`，pageSize 上限 50 与公司侧
 *      参建单位表单候选一致。
 *
 * 两个入口都声明 `{ access: { platformAdmin: true } }` 并处理函数内再调用
 * `requirePlatformAdmin` 双保险；`tenantId` 必填 UUID（缺失/非法 400），不读取
 * `X-Tenant-Id`；公司不存在/停用、单位不属于该公司或类型不符一律 404。
 */

export interface PlatformPartyAccountReadRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: import('../env.ts').ApiEnv;
}

/** 平台项目候选：pageSize 上限与公司侧项目列表/表单候选一致（50）。 */
const projectOptionsQuerySchema = z.object({
  tenantId: z.string().uuid().transform((value) => value.toLowerCase()),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

/** 详情：沿用公司侧 `?type=` 严格校验，并额外要求显式 `tenantId`。 */
const platformPartyDetailQuerySchema = partyTypeQuerySchema.extend({
  tenantId: z.string().uuid().transform((value) => value.toLowerCase()),
});

export function registerPlatformPartyAccountReadRoutes(
  app: FastifyInstance,
  deps: PlatformPartyAccountReadRoutesDeps,
): void {
  app.get(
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
        platformPartyDetailQuerySchema,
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
          findPlatformPartyDetail(db, scope, {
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

      const detail = result.detail;
      reply.type('application/json; charset=utf-8').send({
        party: presentPartyDetail(detail.party),
        legacyContact: presentLegacyContact(detail.party),
        accounts: detail.accounts.map((account) => ({
          memberId: account.memberId,
          name: account.name,
          phoneMasked: redactPhone(account.phone) ?? null,
          isActive: account.isActive,
          partyAccess: account.partyAccess,
          projectIds: [...account.projectIds],
          accountStatus: 'opened' as const,
        })),
        projects: detail.projects.map((project) => ({ id: project.id, name: project.name })),
      });
    },
  );

  app.get(
    '/platform/project-options',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }

      const query = parseOrReply(projectOptionsQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }

      const result = await runWithDb(
        request,
        reply,
        deps,
        handleKnownError,
        async (db) =>
          listPlatformProjectOptions(db, scope, {
            tenantId: query.tenantId,
            page: query.page,
            pageSize: query.pageSize,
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
        items: result.items.map((item) => ({ id: item.id, name: item.name, code: item.code })),
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );
}