import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { redactPhone } from '@mengine/shared';
import { z } from 'zod';

import '../session/session-types.ts';

import { recordProjectFee } from '../data/project-fees.ts';
import { PROJECT_COST_MAX_CENTS } from '../data/projects.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  findPlatformProjectDetail,
  listPlatformProjects,
  type PlatformProjectListItem,
} from '../data/platform-project-approvals.ts';
import type { PlatformWriteScope } from '../data/platform-system.ts';
import { platformAdminScopeOf } from '../data/platform-scope.ts';
import {
  ProjectStatusError,
  PROJECT_STATUS_ERROR_CODES,
} from '../data/project-status.ts';
import { findUserById } from '../data/users.ts';
import type { ProjectStatus } from '../data/types.ts';
import { ERROR_CODES, type ErrorCode, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

export interface PlatformProjectBillingRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const STATUS_VALUES = [
  'in_progress',
  'closing',
  'closed',
] as const satisfies readonly ProjectStatus[];

const listQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  tenantId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

const projectsQuerySchema = listQuerySchema.extend({
  status: z.enum(STATUS_VALUES).optional(),
});

const amount = z.number().int().min(0).max(PROJECT_COST_MAX_CENTS);
const entryFields = {
  reviewVersion: z.string().uuid(),
  note: z.string().trim().min(1).max(300),
};
const calendarDate = z.iso.date().refine((date) => !date.startsWith('0000'));
const movementFields = {
  ...entryFields,
  amount: amount.positive(),
  occurredOn: calendarDate,
};
const feeBody = z.discriminatedUnion('kind', [
  z.object({
    ...entryFields,
    kind: z.literal('billing'),
    approvedCost: amount.optional(),
    amount: amount.nullable().optional(),
    feePerDay: amount.nullable().optional(),
    terms: z.array(z.object({ dueDate: calendarDate, amount: amount.positive() }).strict()).max(120).optional(),
  }).strict(),
  z.object({
    ...entryFields,
    kind: z.literal('contact'),
    revision: z.uuid().nullable(),
    asOf: calendarDate,
    reviewOn: calendarDate.optional(),
    promise: z.object({ on: calendarDate, amount: amount.positive() }).strict().optional(),
    withdrawPromise: z.literal(true).optional(),
  }).strict(),
  z.object({ ...movementFields, kind: z.literal('receipt') }).strict(),
  z.object({ ...movementFields, kind: z.literal('refund'), refundOf: z.string().uuid().nullable() }).strict(),
]);

const projectIdParamSchema = z.object({ projectId: z.string().uuid() });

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
  reply
    .code(status)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(code, message, requestId));
}

function serializeListItem(item: PlatformProjectListItem) {
  return {
    id: item.id,
    tenantId: item.tenantId,
    tenantName: item.tenantName,
    tenantActive: item.tenantActive,
    canSettle: item.canSettle,
    priceReviewRequired: item.priceReviewRequired,
    approvedCost: item.approvedCost,
    feePerDay: item.feePerDay,
    collectedFee: item.collectedFee,
    reviewVersion: item.reviewVersion,
    code: item.code,
    name: item.name,
    status: item.status,
    startDate: item.startDate,
    endDate: item.endDate,
    createdAt: item.createdAt.toISOString(),
    cost: item.cost,
    applyCost: item.applyCost,
    applyRemark: item.applyRemark,
    contactName: item.contactName,
    // 手机号统一走项目公共脱敏函数，不在本模块自写掩码。
    contactPhone: redactPhone(item.contactPhone) ?? null,
  };
}

/**
 * 所有平台接口共同的前置复核：`{ platformAdmin: true }` 已由权限守卫强制，
 * 这里再查一次用户是否在职且 `is_platform_admin`，并用 `platformAdminScopeOf`
 * 构造平台范围；范围构造不出来（含数据库不可用）时返回 null，调用方直接结束。
 */
async function resolvePlatformAdminScope(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: PlatformProjectBillingRoutesDeps,
): Promise<PlatformWriteScope | null> {
  if (request.session === undefined) {
    return null;
  }
  if (deps.db === null) {
    databaseUnavailable(reply, request.id);
    return null;
  }

  let user;
  try {
    user = await findUserById(deps.db, request.session.userId);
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

  const scope = user === null ? null : platformAdminScopeOf(user);
  if (scope === null) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return { ...scope, tokenVersion: request.session.tokenVersion };
}

function handleFeeError(error: unknown, reply: FastifyReply, requestId: string): boolean {
  if (!(error instanceof ProjectStatusError)) {
    return false;
  }
  switch (error.code) {
    case PROJECT_STATUS_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case PROJECT_STATUS_ERROR_CODES.staleStatus:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.projectTransitionNotAllowed,
        error.message,
      );
      return true;
    case PROJECT_STATUS_ERROR_CODES.permissionDenied:
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
      return true;
    default:
      return false;
  }
}

/** 平台只查看收费所需的项目信息和登记费用，状态操作由公司端办理。 */
export function registerPlatformProjectBillingRoutes(
  app: FastifyInstance,
  deps: PlatformProjectBillingRoutesDeps,
): void {
  app.post(
    '/platform/projects/:projectId/fees',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await resolvePlatformAdminScope(request, reply, deps);
      if (!scope || !deps.db) return;
      const param = projectIdParamSchema.safeParse(request.params);
      const body = feeBody.safeParse(request.body);
      if (!param.success || !body.success ||
          (body.data.kind === 'contact' && (body.data.promise || body.data.withdrawPromise) &&
            (!body.data.reviewOn || (body.data.promise && body.data.withdrawPromise))) ||
          (body.data.kind === 'billing' && body.data.terms === undefined &&
           body.data.approvedCost === undefined && body.data.amount == null && body.data.feePerDay == null)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请核对费用和登记说明');
        return;
      }
      try {
        await recordProjectFee(deps.db, scope, param.data.projectId, body.data);
        reply.send({ saved: true });
      } catch (error) {
        if (handleFeeError(error, reply, request.id)) return;
        if (isDbUnavailableError(error)) {
          databaseUnavailable(reply, request.id);
          return;
        }
        throw error;
      }
    },
  );

  app.get('/platform/projects', { config: { access: { platformAdmin: true } } }, async (request, reply) => {
    const scope = await resolvePlatformAdminScope(request, reply, deps);
      if (scope === null) return;
    const db = deps.db;
    if (db === null) return;

    const parsed = projectsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
      return;
    }

    try {
      const result = await listPlatformProjects(db, scope, {
        ...parsed.data,
      });
      reply.type('application/json; charset=utf-8').send({
        items: result.items.map(serializeListItem),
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
  });

  app.get(
    '/platform/projects/:projectId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await resolvePlatformAdminScope(request, reply, deps);
      if (scope === null) return;
      const db = deps.db;
      if (db === null) return;

      const parsed = projectIdParamSchema.safeParse(request.params);
      if (!parsed.success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }

      try {
        const detail = await db.transaction(async (tx) => {
          await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
          return findPlatformProjectDetail(tx, scope, parsed.data.projectId);
        });
        if (detail === null) {
          sendError(reply, request.id, 404, ERROR_CODES.projectNotFound, '项目不存在');
          return;
        }
        reply.type('application/json; charset=utf-8').send({
          ...serializeListItem(detail),
          fees: detail.fees,
          account: detail.account,
          events: detail.events.map((event) => ({
            id: event.id,
            fromStatus: event.fromStatus,
            toStatus: event.toStatus,
            actorName: event.actorName,
            actorScope: event.actorScope,
            reason: event.reason,
            at: event.at.toISOString(),
          })),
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