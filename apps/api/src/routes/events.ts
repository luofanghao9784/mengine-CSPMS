/**
 * F-59 事件提醒接口（项目级）。
 *
 * 列表与详情需 `project.event.view`；改类别与处理事件需 `project.event.manage`。
 * 主管部门/建设单位只有查看权限，施工单位无事件权限；服务端独立校验。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  EVENT_ERROR_CODES,
  EventError,
  PROJECT_EVENT_FILTERS,
  findProjectEventById,
  handleProjectEvent,
  listProjectEvents,
  updateProjectEventType,
} from '../data/events.ts';
import { assignNotice, listRecipients, RectificationError, submitRectification } from '../data/rectifications.ts';
import { findUserById } from '../data/users.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const projectParamSchema = z.object({ pid: z.string().uuid() });
const eventParamSchema = z.object({
  pid: z.string().uuid(),
  id: z.string().uuid(),
});

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const listQuerySchema = z
  .object({
    date: z
      .string()
      .refine(isIsoDate, '日期须为合法的 YYYY-MM-DD')
      .optional(),
    noticeId: z.string().uuid().optional(),
    filter: z.enum(PROJECT_EVENT_FILTERS).default('all'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

const typeBodySchema = z
  .object({ isQuality: z.boolean(), isSafety: z.boolean() })
  .strict();

const handleBodySchema = z
  .object({
    conclusion: z.string().trim().max(2000),
    replyId: z.string().uuid().optional(),
    passed: z.boolean().optional(),
    draft: z.boolean(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.draft) return;
    if (value.conclusion.length === 0) {
      ctx.addIssue({ code: 'custom', message: '复查结论必填' });
    }
    if (value.passed === undefined) {
      ctx.addIssue({ code: 'custom', message: '处理是否通过必填' });
    }
  });

export interface EventRoutesDeps {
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

function handleEventError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof RectificationError) {
    const code = error.status === 403 ? ERROR_CODES.forbidden : ERROR_CODES.invalidRequest;
    sendError(reply, requestId, error.status, code, error.message);
    return true;
  }
  if (!(error instanceof EventError)) {
    return false;
  }
  switch (error.code) {
    case EVENT_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.eventNotFound, error.message);
      return true;
    case EVENT_ERROR_CODES.alreadyCompleted:
      sendError(reply, requestId, 409, ERROR_CODES.eventAlreadyCompleted, error.message);
      return true;
    default:
      return false;
  }
}

export function registerEventRoutes(app: FastifyInstance, deps: EventRoutesDeps): void {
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
      if (handleEventError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/events',
    {
      config: {
        access: { permission: 'project.event.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (params === undefined || query === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listProjectEvents(db, context.scope, {
          ...(query.date === undefined ? {} : { date: query.date }),
          filter: query.filter,
          ...(query.noticeId ? { noticeId: query.noticeId } : {}),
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

  app.get(
    '/projects/:pid/events/:id',
    {
      config: {
        access: { permission: 'project.event.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(eventParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) => {
        const event = await findProjectEventById(db, context.scope, params.id);
        if (event === null) return null;
        const user = await findUserById(db, context.userId);
        const recipients = event.sourceKind === 'notice' && !event.contractor && event.status !== 1
          && request.access?.permissions.includes('project.event.manage') ? await listRecipients(db, context.scope) : [];
        return { event, recipients, currentUserName: user?.displayName ?? '' };
      });
      if (result === undefined) return;
      if (result === null) {
        sendError(reply, request.id, 404, ERROR_CODES.eventNotFound, '事件不存在');
        return;
      }
      reply.type('application/json; charset=utf-8').send({
        ...result.event,
        currentUserName: result.currentUserName,
        recipients: result.recipients,
      });
    },
  );

  app.patch(
    '/projects/:pid/events/:id/type',
    {
      config: {
        access: { permission: 'project.event.manage', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(eventParamSchema, request.params, reply, request.id);
      const body = parseOrReply(typeBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const updated = await runWithDb(request, reply, async (db) =>
        updateProjectEventType(db, context.scope, params.id, {
          isQuality: body.isQuality,
          isSafety: body.isSafety,
        }));
      if (updated === undefined) return;
      if (updated === null) {
        sendError(reply, request.id, 404, ERROR_CODES.eventNotFound, '事件不存在');
        return;
      }
      reply.type('application/json; charset=utf-8').send(updated);
    },
  );

  app.post(
    '/projects/:pid/events/:id/handle',
    {
      config: {
        access: { permission: 'project.event.manage', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(eventParamSchema, request.params, reply, request.id);
      const body = parseOrReply(handleBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        handleProjectEvent(db, context.scope, params.id, {
          conclusion: body.conclusion,
          ...(body.passed === undefined ? {} : { passed: body.passed }),
          draft: body.draft,
          ...(body.replyId ? { replyId: body.replyId } : {}),
          actorUserId: context.userId,
          storageDir: deps.fileStorageDir,
          maxBytes: deps.fileMaxBytes,
        }));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send(result);
    },
  );

  app.post('/projects/:pid/events/:id/assign', {
    config: { access: { permission: 'project.event.manage', scope: 'project', projectParam: 'pid' } },
  }, async (request, reply) => {
    const params = parseOrReply(eventParamSchema, request.params, reply, request.id);
    const body = parseOrReply(z.object({
      contractorId: z.string().uuid(), dueDate: z.string().refine(isIsoDate),
    }).strict(), request.body, reply, request.id);
    const context = requestContextOf(request, reply);
    if (!params || !body || !context) return;
    return runWithDb(request, reply, (db) =>
      assignNotice(db, context.scope, params.id, context.userId, body.contractorId, body.dueDate));
  });

  // 仅凭首页权限不能回复，仓储在事务内再次核实账号与派单单位的关系。
  app.post('/projects/:pid/rectifications/:id/reply', {
    config: { access: { permission: 'project.home.view', scope: 'project', projectParam: 'pid' } },
  }, async (request, reply) => {
    const params = parseOrReply(eventParamSchema, request.params, reply, request.id);
    const body = parseOrReply(z.object({ content: z.string().trim().min(1).max(2000) }).strict(),
      request.body, reply, request.id);
    const context = requestContextOf(request, reply);
    if (!params || !body || !context) return;
    return runWithDb(request, reply, (db) => submitRectification(db, context.scope, params.id, body.content, {
      actorUserId: context.userId, storageDir: deps.fileStorageDir, maxBytes: deps.fileMaxBytes,
    }));
  });
}
