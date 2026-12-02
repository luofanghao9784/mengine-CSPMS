import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { redactPhone } from '@mengine/shared';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  PLATFORM_APPROVAL_QUEUES,
  PLATFORM_QUEUE_STATUS,
  findPlatformProjectDetail,
  listPlatformProjects,
  type PlatformApprovalQueue,
  type PlatformProjectListItem,
} from '../data/platform-project-approvals.ts';
import { platformAdminScopeOf, type PlatformAdminScope } from '../data/platform-scope.ts';
import {
  ProjectStatusError,
  PROJECT_STATUS_ERROR_CODES,
  transitionProjectStatusAsPlatform,
} from '../data/project-status.ts';
import { findUserById } from '../data/users.ts';
import type { ProjectStatus } from '../data/types.ts';
import { ERROR_CODES, type ErrorCode, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

export interface PlatformProjectApprovalRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const STATUS_VALUES = [
  'pending_approval',
  'negotiating',
  'in_progress',
  'closing',
  'closed',
] as const satisfies readonly ProjectStatus[];

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

const queueQuerySchema = listQuerySchema.extend({
  queue: z.enum(PLATFORM_APPROVAL_QUEUES),
});

const projectsQuerySchema = listQuerySchema.extend({
  status: z.enum(STATUS_VALUES).optional(),
});

const decisionBodySchema = z
  .object({
    queue: z.enum(PLATFORM_APPROVAL_QUEUES),
    action: z.enum(['approve', 'negotiate']),
  })
  .strict();

const projectIdParamSchema = z.object({ projectId: z.string().uuid() });

/** 队列 + 动作 → 目标状态；`null` 表示该组合暂不支持（保持占位，见 PC-7）。 */
const QUEUE_ACTIONS: Readonly<
  Record<PlatformApprovalQueue, Readonly<Partial<Record<'approve' | 'negotiate', ProjectStatus | null>>>>
> = {
  new: { approve: 'in_progress', negotiate: 'negotiating' },
  price: { approve: 'in_progress', negotiate: null },
  close: { approve: 'closed' },
};

const DECISION_REASONS: Readonly<Record<PlatformApprovalQueue, Readonly<Record<string, string>>>> = {
  new: { approve: '平台审批：同意新增项目申请', negotiate: '平台审批：新增项目申请转商议' },
  price: { approve: '平台审批：同意价格商议申请' },
  close: { approve: '平台审批：同意项目结束申请' },
};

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
  deps: PlatformProjectApprovalRoutesDeps,
): Promise<PlatformAdminScope | null> {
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
  return scope;
}

function handleTransitionError(error: unknown, reply: FastifyReply, requestId: string): boolean {
  if (!(error instanceof ProjectStatusError)) {
    return false;
  }
  switch (error.code) {
    case PROJECT_STATUS_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case PROJECT_STATUS_ERROR_CODES.transitionNotAllowed:
      sendError(reply, requestId, 409, ERROR_CODES.projectTransitionNotAllowed, '不允许的状态转换');
      return true;
    case PROJECT_STATUS_ERROR_CODES.staleStatus:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.projectTransitionNotAllowed,
        '项目当前状态已变化，请刷新后重试',
      );
      return true;
    case PROJECT_STATUS_ERROR_CODES.permissionDenied:
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
      return true;
    default:
      return false;
  }
}

/**
 * F-89 平台项目审批队列与全系统项目管理。
 *
 * 全部接口服务端强制 `users.is_platform_admin`（声明 + 处理函数复核）；
 * 审批动作统一走 `transitionProjectStatusAsPlatform`，状态与事件只按
 * `project_status_transitions` 转换表写入，不硬改 status。
 */
export function registerPlatformProjectApprovalRoutes(
  app: FastifyInstance,
  deps: PlatformProjectApprovalRoutesDeps,
): void {
  app.get(
    '/platform/project-approvals',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await resolvePlatformAdminScope(request, reply, deps);
      if (scope === null) return;
      const db = deps.db;
      if (db === null) return;

      const parsed = queueQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }
      const queue = parsed.data.queue;

      try {
        const result = await listPlatformProjects(db, scope, {
          page: parsed.data.page,
          pageSize: parsed.data.pageSize,
          status: PLATFORM_QUEUE_STATUS[queue],
        });
        reply.type('application/json; charset=utf-8').send({
          queue,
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
    },
  );

  app.post(
    '/platform/project-approvals/:projectId/decision',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await resolvePlatformAdminScope(request, reply, deps);
      if (scope === null) return;
      const db = deps.db;
      if (db === null) return;

      const parsedParam = projectIdParamSchema.safeParse(request.params);
      const parsedBody = decisionBodySchema.safeParse(request.body);
      if (!parsedParam.success || !parsedBody.success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }

      const { queue, action } = parsedBody.data;
      const target = QUEUE_ACTIONS[queue][action];
      if (target === undefined) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '该队列不支持此操作');
        return;
      }
      if (target === null) {
        // 立达价格商议队列的「商议」在商议中阶段如何流转未采集（PC-7），不自创状态机。
        sendError(
          reply,
          request.id,
          409,
          ERROR_CODES.projectTransitionNotAllowed,
          '「商议」在商议中阶段的流转规格待核（PC-7），当前不改变项目状态',
        );
        return;
      }

      const reason = DECISION_REASONS[queue][action];
      if (reason === undefined) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '该队列不支持此操作');
        return;
      }
      try {
        const { project, event } = await transitionProjectStatusAsPlatform(db, scope, {
          projectId: parsedParam.data.projectId,
          toStatus: target,
          expectedFromStatus: PLATFORM_QUEUE_STATUS[queue],
          reason,
        });
        reply.type('application/json; charset=utf-8').send({
          project: {
            id: project.id,
            tenantId: project.tenantId,
            code: project.code,
            name: project.name,
            status: project.status,
          },
          event: {
            id: event.id,
            fromStatus: event.fromStatus,
            toStatus: event.toStatus,
            actorUserId: event.actorUserId,
            actorScope: event.actorScope,
            reason: event.reason,
            at: event.at.toISOString(),
          },
        });
      } catch (error) {
        if (handleTransitionError(error, reply, request.id)) return;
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
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        status: parsed.data.status,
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
        const detail = await findPlatformProjectDetail(db, scope, parsed.data.projectId);
        if (detail === null) {
          sendError(reply, request.id, 404, ERROR_CODES.projectNotFound, '项目不存在');
          return;
        }
        reply.type('application/json; charset=utf-8').send({
          ...serializeListItem(detail),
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