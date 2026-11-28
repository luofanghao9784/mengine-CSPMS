import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';

import './request-access.ts';

import type { TokenService } from '../auth/token.ts';
import type { Db } from '../data/db.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { authenticateRequest } from '../session/authenticate.ts';
import {
  type RouteAccessDeclaration,
  isAuthenticatedAccess,
  isProjectPermissionAccess,
  isPublicAccess,
  isTenantPermissionAccess,
} from './access-config.ts';
import { assertPermissionScopeMatches } from './permission-scope.ts';
import { resolveProjectAccess, resolveTenantAccess } from './resolve.ts';

export const TENANT_ID_HEADER = 'x-tenant-id';

const FORBIDDEN_MESSAGE = '无权访问';

/** 与任务说明一致：仅此三条路由可为 `public: true`。 */
const PUBLIC_ROUTE_KEYS = new Set<string>([
  'GET /healthz',
  'GET /readyz',
  'POST /auth/login',
]);

function routeKey(method: string | readonly string[], url: string): string {
  const m = Array.isArray(method) ? method[0] : method;
  return `${String(m).toUpperCase()} ${url}`;
}

function routeMethod(method: string | readonly string[] | undefined): string {
  const m = method === undefined ? 'GET' : Array.isArray(method) ? method[0] : method;
  return String(m).toUpperCase();
}

/** Fastify 会为 `GET` 自动注册 `HEAD`；公开白名单以 `GET`/`POST` 为准。 */
function isAllowedPublicRoute(method: string, url: string): boolean {
  const key = routeKey(method, url);
  if (PUBLIC_ROUTE_KEYS.has(key)) {
    return true;
  }
  if (method === 'HEAD') {
    return PUBLIC_ROUTE_KEYS.has(routeKey('GET', url));
  }
  return false;
}

function getAccessConfig(route: RouteOptions): RouteAccessDeclaration | undefined {
  const config = route.config as { access?: RouteAccessDeclaration } | undefined;
  return config?.access;
}

export class AccessGuardStartupError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`路由权限声明校验失败：\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'AccessGuardStartupError';
    this.problems = problems;
  }
}

export interface PermissionGuardDeps {
  readonly db: Db | null;
  readonly tokenService: TokenService;
  readonly logger: AppLogger;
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

function validateRoutes(routes: readonly RouteOptions[]): string[] {
  const problems: string[] = [];
  const seenPublic = new Set<string>();

  for (const route of routes) {
    const key = routeKey(route.method ?? 'GET', route.url ?? '');
    const access = getAccessConfig(route);
    if (access === undefined) {
      problems.push(`未声明 config.access：${key}`);
      continue;
    }

    if (isPublicAccess(access)) {
      const method = routeMethod(route.method);
      if (!isAllowedPublicRoute(method, route.url ?? '')) {
        problems.push(`public 路由不在白名单：${key}`);
      } else if (PUBLIC_ROUTE_KEYS.has(key)) {
        seenPublic.add(key);
      }
      continue;
    }

    if (isAuthenticatedAccess(access)) {
      continue;
    }

    if (isTenantPermissionAccess(access) || isProjectPermissionAccess(access)) {
      const scopeProblem = assertPermissionScopeMatches(access.permission, access.scope);
      if (scopeProblem !== null) {
        problems.push(`${key}：${scopeProblem}`);
      }
      if (isProjectPermissionAccess(access) && access.projectParam.trim().length === 0) {
        problems.push(`${key}：projectParam 不能为空`);
      }
    }
  }

  for (const required of PUBLIC_ROUTE_KEYS) {
    if (!seenPublic.has(required)) {
      problems.push(`白名单 public 路由未以 public 声明：${required}`);
    }
  }

  return problems;
}

async function enforceAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  access: RouteAccessDeclaration,
  deps: PermissionGuardDeps,
): Promise<boolean> {
  if (isPublicAccess(access)) {
    return true;
  }

  if (deps.db === null) {
    databaseUnavailable(reply, request.id);
    return false;
  }

  const authed = await authenticateRequest(request, reply, {
    tokenService: deps.tokenService,
    db: deps.db,
    logger: deps.logger,
  });
  if (!authed || request.session === undefined) {
    return false;
  }

  const userId = request.session.userId;

  if (isAuthenticatedAccess(access)) {
    request.access = { userId, permissions: [] };
    return true;
  }

  if (isTenantPermissionAccess(access)) {
    const rawTenant = request.headers[TENANT_ID_HEADER];
    const tenantId = typeof rawTenant === 'string' ? rawTenant.trim() : '';
    if (tenantId.length === 0) {
      forbidden(reply, request.id);
      return false;
    }

    const resolved = await resolveTenantAccess(deps.db, userId, tenantId);
    if (resolved === null) {
      forbidden(reply, request.id);
      return false;
    }

    if (!resolved.permissions.includes(access.permission)) {
      forbidden(reply, request.id);
      return false;
    }

    request.access = {
      userId,
      tenantId: resolved.tenantId,
      permissions: resolved.permissions,
    };
    return true;
  }

  if (isProjectPermissionAccess(access)) {
    const params = request.params as Record<string, unknown> | undefined;
    const rawId = params?.[access.projectParam];
    const projectId = typeof rawId === 'string' ? rawId : '';
    if (projectId.length === 0) {
      forbidden(reply, request.id);
      return false;
    }

    const resolved = await resolveProjectAccess(deps.db, userId, projectId);
    if (resolved === null) {
      forbidden(reply, request.id);
      return false;
    }

    if (!resolved.permissions.includes(access.permission)) {
      forbidden(reply, request.id);
      return false;
    }

    request.access = {
      userId,
      tenantId: resolved.tenantId,
      projectId: resolved.projectId,
      permissions: resolved.permissions,
      via: resolved.via,
    };
    return true;
  }

  forbidden(reply, request.id);
  return false;
}

/**
 * 注册全局权限守卫：`onRoute` 收集声明并在 `ready` 时校验；`preHandler` 执行默认拒绝策略。
 */
export function registerPermissionGuard(app: FastifyInstance, deps: PermissionGuardDeps): void {
  const collected: RouteOptions[] = [];

  app.addHook('onRoute', (routeOptions) => {
    collected.push(routeOptions);
  });

  app.addHook('onReady', async () => {
    const problems = validateRoutes(collected);
    if (problems.length > 0) {
      throw new AccessGuardStartupError(problems);
    }
  });

  app.addHook('preHandler', async (request, reply) => {
    const route = request.routeOptions;
    const access = getAccessConfig(route as RouteOptions);
    if (access === undefined) {
      return;
    }
    await enforceAccess(request, reply, access, deps);
  });
}

/** 测试用：仅校验给定路由列表，不挂 hook。 */
export function validateAccessDeclarationsForRoutes(routes: readonly RouteOptions[]): void {
  const problems = validateRoutes(routes);
  if (problems.length > 0) {
    throw new AccessGuardStartupError(problems);
  }
}