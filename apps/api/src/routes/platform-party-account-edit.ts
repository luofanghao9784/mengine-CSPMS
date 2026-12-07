import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import { resolveRegionPath } from '../data/authority-regions.ts';
import { findPartyWithProjects, syncPartyProjects, updateParty } from '../data/parties.ts';
import {
  lockPartyForEdit,
  resetPlatformPartyContactPassword,
} from '../data/platform-party-account-edit.ts';
import { lockActiveTargetTenantScope } from '../data/platform-party-account-writes.ts';
import { ERROR_CODES } from '../errors.ts';
import {
  handleKnownAccountError,
  memberIdParamSchema,
  partyIdParamSchema,
  partyTypeQuerySchema,
} from './party-accounts.ts';
import {
  handleKnownError,
  hasDerivedRegionField,
  normalized,
  patchPartyBodySchema,
  presentParty,
  rawBodyHasKey,
  validateCreditCode,
  validatePhone,
} from './parties.ts';
import {
  parseOrReply,
  runWithDb,
  targetTenantUnavailable,
  type PlatformPartyAccountWriteRoutesDeps,
} from './platform-party-account-writes.ts';
import { requirePlatformAdmin, sendError } from './platform-users.ts';

const targetQuerySchema = partyTypeQuerySchema.extend({
  tenantId: z.string().uuid().transform((value) => value.toLowerCase()),
});

function invalidEdit(reply: FastifyReply, requestId: string, message: string): void {
  sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, message);
}

export function registerPlatformPartyAccountEditRoutes(
  app: FastifyInstance,
  deps: PlatformPartyAccountWriteRoutesDeps,
): void {
  app.patch(
    '/platform/parties/:partyId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null) return;

      const params = parseOrReply(partyIdParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const query = parseOrReply(targetQuerySchema, request.query, reply, request.id);
      if (query === undefined) return;

      if (rawBodyHasKey(request.body, 'isActive')) {
        invalidEdit(reply, request.id, '参建单位启停请用状态接口');
        return;
      }
      const body = parseOrReply(patchPartyBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      if (body.type !== undefined) {
        invalidEdit(reply, request.id, '参建单位类型不可修改');
        return;
      }
      if (hasDerivedRegionField(request.body)) {
        invalidEdit(reply, request.id, '不接受地区派生字段');
        return;
      }
      if (rawBodyHasKey(request.body, 'regionCodes') && query.type !== 'authority') {
        invalidEdit(reply, request.id, '仅主管部门可设置地区路径');
        return;
      }
      if (body.regionCodes != null && resolveRegionPath(body.regionCodes) === null) {
        invalidEdit(reply, request.id, '地区省市区路径不正确');
        return;
      }

      const { partyId } = params;
      const { tenantId, type } = query;
      const result = await runWithDb(request, reply, deps, handleKnownError, (db) =>
        db.transaction(async (tx) => {
          const tenantScope = await lockActiveTargetTenantScope(tx, scope, tenantId);
          if (tenantScope === null) return { kind: 'tenantNotFound' } as const;
          if (!(await lockPartyForEdit(tx, tenantScope, partyId, type))) {
            return { kind: 'not-found' } as const;
          }

          const creditCode = normalized(body.creditCode);
          const contactPhone = normalized(body.contactPhone);
          if (body.creditCode !== undefined) {
            const error = validateCreditCode(creditCode, type === 'owner');
            if (error !== null) return { kind: 'invalid', error } as const;
          }
          if (body.contactPhone !== undefined) {
            const error = validatePhone(contactPhone);
            if (error !== null) return { kind: 'invalid', error } as const;
          }
          if (type === 'authority' && (body.projectIds?.length ?? 0) > 0) {
            return { kind: 'invalid', error: '主管部门不能关联项目' } as const;
          }

          const saved = await updateParty(tx, tenantScope, partyId, type, {
            name: body.name,
            creditCode: body.creditCode === undefined ? undefined : creditCode,
            region: body.region === undefined ? undefined : normalized(body.region),
            regionCodes: body.regionCodes,
            contactName: body.contactName === undefined ? undefined : normalized(body.contactName),
            contactPhone: body.contactPhone === undefined ? undefined : contactPhone,
            remark: body.remark === undefined ? undefined : normalized(body.remark),
          });
          if (saved === null) return { kind: 'not-found' } as const;
          if (body.projectIds !== undefined) {
            await syncPartyProjects(tx, tenantScope, partyId, body.projectIds);
          }
          const party = await findPartyWithProjects(tx, tenantScope, partyId, type);
          if (party === null) throw new Error('平台编辑参建单位后未能读回');
          return { kind: 'updated', party } as const;
        }),
      );
      if (result === undefined) return;
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }
      if (result.kind === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该单位不存在');
        return;
      }
      if (result.kind === 'invalid') {
        invalidEdit(reply, request.id, result.error);
        return;
      }
      reply.type('application/json; charset=utf-8').send(presentParty(result.party));
    },
  );

  app.post(
    '/platform/parties/:partyId/contacts/:memberId/reset-password',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null) return;

      const params = parseOrReply(memberIdParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const query = parseOrReply(targetQuerySchema, request.query, reply, request.id);
      if (query === undefined) return;

      const result = await runWithDb(
        request,
        reply,
        deps,
        (error, currentReply, requestId) =>
          handleKnownAccountError(error, currentReply, requestId, 'reset'),
        (db) => resetPlatformPartyContactPassword(db, scope, query.tenantId, {
          ...params,
          type: query.type,
          passwordPolicy: passwordHashPolicyFrom(deps.env),
          ipAddress: request.ip,
        }),
      );
      if (result === undefined) return;
      if (result.kind === 'tenantNotFound') {
        targetTenantUnavailable(reply, request.id);
        return;
      }
      if (result.kind === 'not-found') {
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
}
