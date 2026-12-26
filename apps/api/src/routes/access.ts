import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { landingPaths, platformRole } from '../data/platform-system.ts';
import { wechatChiefProjectsByTenant } from '../data/project-access.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { isTenantPermissionAccess } from '../permissions/access-config.ts';
import { buildMeResponse } from '../permissions/me.ts';
import { resolveProjectAccess } from '../permissions/resolve.ts';
import type { AuthenticateDeps } from '../session/authenticate.ts';

const FORBIDDEN_MESSAGE = '无权访问';

export interface AccessRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly authenticateDeps: AuthenticateDeps | null;
}

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

function forbidden(reply: FastifyReply, requestId: string): void {
  reply
    .code(403)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.forbidden, FORBIDDEN_MESSAGE, requestId));
}

async function runWithDb<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: AccessRoutesDeps,
  fn: (db: Db) => Promise<T | 'unavailable'>,
): Promise<T | undefined> {
  if (deps.db === null) {
    databaseUnavailable(reply, request.id);
    return undefined;
  }
  try {
    const result = await fn(deps.db);
    if (result === 'unavailable') {
      databaseUnavailable(reply, request.id);
      return undefined;
    }
    return result;
  } catch (error) {
    if (isDbUnavailableError(error)) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'database query failed',
      );
      databaseUnavailable(reply, request.id);
      return undefined;
    }
    throw error;
  }
}

// 只收窄已有权限，不能用总监身份为账号补授项目权限。
function withinWechatScope(
  assignments: ReadonlyMap<string, ReadonlySet<string>>,
  tenantId: string,
  projectId: string | undefined,
): boolean {
  const responsible = assignments.get(tenantId);
  return !responsible || (projectId !== undefined && responsible.has(projectId));
}

export function registerAccessRoutes(app: FastifyInstance, deps: AccessRoutesDeps): void {
  // 通用守卫已经确认项目成员和操作权限。业务请求也检查小程序范围，不能跳过切换页直达。
  app.addHook('preHandler', async (request, reply) => {
    const { session, access } = request;
    if (!session || !access?.tenantId) return;
    let projectId = access.projectId;
    if (!projectId) {
      const rule = request.routeOptions.config.access;
      if (!rule || !isTenantPermissionAccess(rule)) return;
      if (rule.permission !== 'company.project.view' && rule.permission !== 'company.overview.view') return;
      // 公司端的单项目详情沿用同一范围。未按总监过滤的公司汇总不能替代小程序列表。
      const params = request.params as { projectId?: string };
      projectId = params.projectId;
    }
    const assignments = await runWithDb(request, reply, deps, (db) =>
      wechatChiefProjectsByTenant(db, session.sessionId, session.userId),
    );
    if (assignments && !withinWechatScope(assignments, access.tenantId, projectId)) {
      forbidden(reply, request.id);
    }
  });

  app.get('/auth/me', { config: { access: { authenticated: true } } }, async (request, reply) => {
    if (request.session === undefined) {
      return;
    }

    const { sessionId, userId } = request.session;
    const me = await runWithDb(request, reply, deps, async (db) => {
      const base = await buildMeResponse(db, userId);
      if (!base) return null;
      const role = base.user.isPlatformAdmin ? await platformRole(db, userId, request.session!.tokenVersion) : null;
      if (base.user.isPlatformAdmin && !role) return null;
      const profile = role ? { ...base, platformRole: role, landing: { path: landingPaths[role] } } : base;
      const assignments = await wechatChiefProjectsByTenant(db, sessionId, userId);
      if (assignments.size === 0) return profile;
      const projects = profile.projects.filter((project) =>
        withinWechatScope(assignments, project.tenantId, project.projectId),
      );
      return { ...profile, projects };
    });
    if (me === undefined) {
      return;
    }
    if (me === null) {
      reply
        .code(401)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
      return;
    }

    reply.header('Cache-Control', 'private, no-store').type('application/json; charset=utf-8').send(me);
  });

  const projectIdParamSchema = z.object({
    pid: z.string().uuid(),
  });

  app.get('/projects/:pid/access', { config: { access: { authenticated: true } } }, async (request, reply) => {
    if (request.session === undefined) {
      return;
    }

    const parsed = projectIdParamSchema.safeParse(request.params);
    if (!parsed.success) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.invalidRequest, '请求不合法', request.id));
      return;
    }

    const { sessionId, userId } = request.session;
    const access = await runWithDb(request, reply, deps, async (db) => {
      const resolved = await resolveProjectAccess(db, userId, parsed.data.pid);
      if (!resolved) return null;
      const assignments = await wechatChiefProjectsByTenant(db, sessionId, userId);
      return withinWechatScope(assignments, resolved.tenantId, resolved.projectId) ? resolved : null;
    });
    if (access === undefined) {
      return;
    }
    if (access === null) {
      forbidden(reply, request.id);
      return;
    }

    reply.header('Cache-Control', 'private, no-store').type('application/json; charset=utf-8').send(access);
  });
}
