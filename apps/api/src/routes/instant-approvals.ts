/**
 * F-59 总监审批「通知单-即时审批」接口（项目级）。
 *
 * 查看待审批单据需 `project.approval.view`，通过/不通过需
 * `project.approval.decide`；服务端按项目范围独立校验。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  INSTANT_APPROVAL_ERROR_CODES,
  InstantApprovalError,
  decideInstantApproval,
  listInstantApprovals,
} from '../data/instant-approvals.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const paramsSchema = z.object({ pid: z.string().uuid() });
const decisionParamsSchema = z.object({
  pid: z.string().uuid(),
  id: z.string().uuid(),
});
const decisionBodySchema = z
  .object({ decision: z.enum(['approved', 'rejected']), expectedUpdatedAt: z.iso.datetime().optional() })
  .strict();

export interface InstantApprovalRoutesDeps {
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

function handleInstantApprovalError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (!(error instanceof InstantApprovalError)) {
    return false;
  }
  switch (error.code) {
    case INSTANT_APPROVAL_ERROR_CODES.targetNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.approvalTargetNotFound, error.message);
      return true;
    case INSTANT_APPROVAL_ERROR_CODES.alreadyDecided:
      sendError(reply, requestId, 409, ERROR_CODES.noticeAlreadyDecided, error.message);
      return true;
    case INSTANT_APPROVAL_ERROR_CODES.projectNotWritable:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotWritable, '当前项目状态不允许审批');
      return true;
    case INSTANT_APPROVAL_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    default:
      return false;
  }
}

export function registerInstantApprovalRoutes(
  app: FastifyInstance,
  deps: InstantApprovalRoutesDeps,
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
      if (handleInstantApprovalError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/approvals/instant',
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
      const params = parseOrReply(paramsSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const items = await runWithDb(request, reply, async (db) =>
        listInstantApprovals(db, context.scope));
      if (items === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        items,
        total: items.length,
      });
    },
  );

  app.post(
    '/projects/:pid/approvals/instant/:id/decision',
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
      const params = parseOrReply(decisionParamsSchema, request.params, reply, request.id);
      const body = parseOrReply(decisionBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        decideInstantApproval(db, context.scope, {
          id: params.id,
          decision: body.decision,
          expectedUpdatedAt: body.expectedUpdatedAt,
          actorUserId: context.userId,
          storageDir: deps.fileStorageDir,
          maxBytes: deps.fileMaxBytes,
        }));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        id: result.id,
        decision: result.decision,
        eventId: result.eventId,
      });
    },
  );
}