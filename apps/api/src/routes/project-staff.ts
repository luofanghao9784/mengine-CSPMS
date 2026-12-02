/**
 * F-96b 公司侧项目「普通人员」写接口（专业监理工程师 / 安全监理工程师 / 监理员）。
 *
 * 全部挂 `company.project.manage`（scope: tenant），沿用公司项目管理权限，不新增权限点。
 * 总监（`chief_supervisor`）仍走项目编辑接口，外部单位联系人不在本接口范围。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import {
  PROJECT_STAFF_POSITIONS,
  addProjectStaffMember,
  listProjectStaff,
  removeProjectStaffMember,
  updateProjectStaffPosition,
} from '../data/project-members.ts';
import { ERROR_CODES, type ErrorCode, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

export interface ProjectStaffRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const staffPositionSchema = z.enum(PROJECT_STAFF_POSITIONS);

const staffCreateBodySchema = z
  .object({
    tenantMemberId: z.string().uuid(),
    position: staffPositionSchema,
  })
  .strict();

const staffUpdateBodySchema = z
  .object({
    position: staffPositionSchema,
  })
  .strict();

const projectStaffParamSchema = z.object({
  projectId: z.string().uuid(),
  projectMemberId: z.string().uuid(),
});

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

function isDatabaseUnavailable(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
  deps: ProjectStaffRoutesDeps,
): boolean {
  if (!isDbUnavailableError(error)) return false;
  deps.logger.warn(
    { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
    'database query failed',
  );
  databaseUnavailable(reply, request.id);
  return true;
}

/** 普通人员接口的错误映射：复用项目状态/项目不存在等既有错误码。 */
function handleStaffError(error: unknown, reply: FastifyReply, requestId: string): boolean {
  if (!(error instanceof DataError)) return false;
  switch (error.code) {
    case DATA_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case DATA_ERROR_CODES.projectClosed:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotEditable, '已结束项目不可编辑');
      return true;
    case DATA_ERROR_CODES.staffPositionFull:
      sendError(reply, requestId, 409, ERROR_CODES.projectStaffPositionFull, '该岗位在册人数已满');
      return true;
    case DATA_ERROR_CODES.staffAlreadyActive:
      sendError(reply, requestId, 409, ERROR_CODES.projectStaffAlreadyExists, '该成员已在本项目在册');
      return true;
    case DATA_ERROR_CODES.staffTargetNotAllowed:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.projectStaffTargetNotAllowed,
        '总监与外部单位成员不能经普通人员接口调整',
      );
      return true;
    case DATA_ERROR_CODES.staffMemberNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.notFound, '项目成员不存在');
      return true;
    case DATA_ERROR_CODES.memberNotFound:
    case DATA_ERROR_CODES.memberInactive:
    case DATA_ERROR_CODES.userNotFound:
    case DATA_ERROR_CODES.userInactive:
    case DATA_ERROR_CODES.memberKindPositionMismatch:
    case DATA_ERROR_CODES.invalidPositionRole:
      sendError(
        reply,
        requestId,
        422,
        ERROR_CODES.projectStaffInvalid,
        '普通人员必须是本公司在职内部员工',
      );
      return true;
    default:
      return false;
  }
}

function parseBody<T>(
  schema: z.ZodType<T>,
  body: unknown,
): { readonly ok: true; readonly data: T } | { readonly ok: false } {
  const parsed = schema.safeParse(body);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false };
}

function tenantScopeFrom(request: FastifyRequest, reply: FastifyReply) {
  const access = request.access;
  if (access === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const scope = scopeFromAccess(access);
  if (scope.kind !== 'tenant') {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return scope;
}

function parseProjectId(request: FastifyRequest, reply: FastifyReply): string | null {
  const parsed = z.object({ projectId: z.string().uuid() }).safeParse(request.params);
  if (!parsed.success) {
    sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return null;
  }
  return parsed.data.projectId;
}

function parseStaffParam(
  request: FastifyRequest,
  reply: FastifyReply,
): { readonly projectId: string; readonly projectMemberId: string } | null {
  const parsed = projectStaffParamSchema.safeParse(request.params);
  if (!parsed.success) {
    sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return null;
  }
  return parsed.data;
}

export function registerProjectStaffRoutes(
  app: FastifyInstance,
  deps: ProjectStaffRoutesDeps,
): void {
  const requireDb = (request: FastifyRequest, reply: FastifyReply): Db | null => {
    if (deps.db === null) {
      databaseUnavailable(reply, request.id);
      return null;
    }
    return deps.db;
  };

  app.get(
    '/company/projects/:projectId/staff',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseProjectId(request, reply);
      if (db === null || scope === null || projectId === null) return;

      try {
        const staff = await listProjectStaff(db, scope, projectId);
        reply.type('application/json; charset=utf-8').send({ staff });
      } catch (error) {
        if (handleStaffError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.post(
    '/company/projects/:projectId/staff',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseProjectId(request, reply);
      if (db === null || scope === null || projectId === null) return;

      const parsed = parseBody(staffCreateBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }

      try {
        const member = await addProjectStaffMember(db, scope, projectId, {
          tenantMemberId: parsed.data.tenantMemberId,
          position: parsed.data.position,
        });
        reply.code(201).type('application/json; charset=utf-8').send(member);
      } catch (error) {
        if (handleStaffError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.patch(
    '/company/projects/:projectId/staff/:projectMemberId',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const params = parseStaffParam(request, reply);
      if (db === null || scope === null || params === null) return;

      const parsed = parseBody(staffUpdateBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }

      try {
        const member = await updateProjectStaffPosition(
          db,
          scope,
          params.projectId,
          params.projectMemberId,
          parsed.data.position,
        );
        reply.type('application/json; charset=utf-8').send(member);
      } catch (error) {
        if (handleStaffError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.delete(
    '/company/projects/:projectId/staff/:projectMemberId',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const params = parseStaffParam(request, reply);
      if (db === null || scope === null || params === null) return;

      try {
        await removeProjectStaffMember(db, scope, params.projectId, params.projectMemberId);
        reply.code(204).send();
      } catch (error) {
        if (handleStaffError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );
}