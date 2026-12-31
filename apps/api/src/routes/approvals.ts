/**
 * F-39 总监审批接口（项目级）。
 *
 * 查看待审批列表与审批记录需 `project.approval.view`，
 * 通过/退回需 `project.approval.decide`；服务端按项目范围独立校验。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import {
  APPROVAL_ERROR_CODES,
  ApprovalError,
  approveApprovals,
  listApprovalLogs,
  listPendingApprovals,
  returnApproval,
  returnApprovals,
} from '../data/approvals.ts';
import { DAILY_RECORD_GROUP_CODES } from '../data/daily-records-catalog.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const targetTypeSchema = z.enum(['daily_record', 'weekly_report', 'monthly_report']);
const expectedStatusSchema = z.literal('submitted');

const projectParamSchema = z.object({ pid: z.string().uuid() });

const pendingQuerySchema = z
  .object({
    targetType: targetTypeSchema,
    groupCode: z.enum(DAILY_RECORD_GROUP_CODES).optional(),
    periodic: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict()
  .refine((value) => value.groupCode === undefined || value.targetType === 'daily_record', {
    message: '只有每日记录可以按分组筛选',
  })
  .refine((value) => value.periodic === undefined || value.targetType === 'monthly_report', {
    message: '只有月报和期报可以按报告类型筛选',
  });

const pageQuerySchema = z
  .object({
    view: z.literal('myField').optional(),
    eventId: z.string().uuid().optional(),
    recordId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

const approveBodySchema = z
  .object({
    targetType: targetTypeSchema,
    ids: z
      .array(z.string().uuid())
      .min(1)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, 'ids 不能重复'),
    expectedStatus: expectedStatusSchema,
    expectedUpdatedAt: z.iso.datetime().optional(),
  })
  .strict();

const singleReturnSchema = z
  .object({
    targetType: targetTypeSchema,
    id: z.string().uuid(),
    reason: z.string().trim().min(1).max(500),
    expectedStatus: expectedStatusSchema,
    expectedUpdatedAt: z.iso.datetime().optional(),
  })
  .strict();

const returnBodySchema = z.union([
  singleReturnSchema,
  approveBodySchema.omit({ expectedUpdatedAt: true }).extend({ reason: singleReturnSchema.shape.reason }),
]);

export interface ApprovalRoutesDeps {
  readonly fileStorageDir: string;
  readonly fileMaxBytes: number;
  readonly db: Db | null;
  readonly logger: AppLogger;
}

interface RequestContext {
  readonly scope: ProjectScope;
  readonly userId: string;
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
  reply
    .code(status)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(code, message, requestId));
}

function parseOrReply<T>(
  schema: z.ZodType<T>,
  value: unknown,
  reply: FastifyReply,
  requestId: string,
): T | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return undefined;
  }
  return parsed.data;
}

function requestContextOf(
  request: FastifyRequest,
  reply: FastifyReply,
): RequestContext | null {
  const access = request.access;
  if (access === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const scope = scopeFromAccess(access);
  if (scope.kind !== 'project') {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return { scope, userId: access.userId };
}

function handleApprovalError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (!(error instanceof ApprovalError)) {
    return false;
  }
  switch (error.code) {
    case APPROVAL_ERROR_CODES.targetNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.approvalTargetNotFound, error.message);
      return true;
    case APPROVAL_ERROR_CODES.stateConflict:
      sendError(reply, requestId, 409, ERROR_CODES.approvalStateConflict, error.message);
      return true;
    case APPROVAL_ERROR_CODES.projectNotWritable:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotWritable, '当前项目状态不允许审批');
      return true;
    case APPROVAL_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case APPROVAL_ERROR_CODES.invalidReason:
      sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, error.message);
      return true;
    default:
      return false;
  }
}

export function registerApprovalRoutes(
  app: FastifyInstance,
  deps: ApprovalRoutesDeps,
): void {
  async function runWithDb<T>(
    request: FastifyRequest,
    reply: FastifyReply,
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
      if (handleApprovalError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/approvals/pending',
    {
      config: {
        access: {
          permission: 'project.approval.view',
          scope: 'project',
          projectParam: 'pid',
        },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const query = parseOrReply(pendingQuerySchema, request.query, reply, request.id);
      if (params === undefined || query === undefined) return;

      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listPendingApprovals(db, context.scope, {
          targetType: query.targetType,
          groupCode: query.groupCode,
          periodic: query.periodic,
          page: query.page,
          pageSize: query.pageSize,
        }));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        items: result.items,
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );

  app.post(
    '/projects/:pid/approvals/approve',
    {
      config: {
        access: {
          permission: 'project.approval.decide',
          scope: 'project',
          projectParam: 'pid',
        },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const body = parseOrReply(approveBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) return;

      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        approveApprovals(db, context.scope, {
          targetType: body.targetType,
          ids: body.ids,
          fileStorageDir: deps.fileStorageDir,
          fileMaxBytes: deps.fileMaxBytes,
          expectedStatus: body.expectedStatus,
          expectedUpdatedAt: body.expectedUpdatedAt,
          actorUserId: context.userId,
        }));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        approvedCount: result.approvedCount,
        archiveCount: result.archiveCount,
        batchId: result.batchId,
      });
    },
  );

  app.post(
    '/projects/:pid/approvals/return',
    {
      config: {
        access: {
          permission: 'project.approval.decide',
          scope: 'project',
          projectParam: 'pid',
        },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const body = parseOrReply(returnBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) return;

      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) => {
        if ('ids' in body) {
          return returnApprovals(db, context.scope, { ...body, actorUserId: context.userId });
        }
        return returnApproval(db, context.scope, { ...body, actorUserId: context.userId });
      });
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({ ...result, decision: 'returned' });
    },
  );

  app.get(
    '/projects/:pid/approvals/logs',
    {
      config: {
        access: {
          permission: 'project.approval.view',
          scope: 'project',
          projectParam: 'pid',
        },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const query = parseOrReply(pageQuerySchema, request.query, reply, request.id);
      if (params === undefined || query === undefined) return;

      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listApprovalLogs(db, context.scope, {
          fieldReviewerId: query.view === 'myField' ? context.userId : undefined,
          eventId: query.eventId,
          recordId: query.recordId,
          page: query.page,
          pageSize: query.pageSize,
        }));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        items: result.items,
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );
}