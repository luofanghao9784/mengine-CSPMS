import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';

import './request-access.ts';

import type { TokenService } from '../auth/token.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { findUserById } from '../data/users.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { authenticateRequest } from '../session/authenticate.ts';
import {
  type RouteAccessDeclaration,
  isAuthenticatedAccess,
  isPlatformAdminAccess,
  isProjectPermissionAccess,
  isPublicAccess,
  isTenantPermissionAccess,
} from './access-config.ts';
import { classifyAccessDeclaration, isUuidString } from './access-declaration.ts';
import { resolveProjectAccess, resolveTenantAccess } from './resolve.ts';

export const TENANT_ID_HEADER = 'x-tenant-id';

const FORBIDDEN_MESSAGE = '无权访问';

/** 与任务说明一致：仅此三条路由可为 `public: true`。 */
const PUBLIC_ROUTE_KEYS = new Set<string>([
  'GET /healthz',
  'GET /readyz',
  'POST /auth/login',
]);

function routeKey(method: string, url: string): string {
  return `${method.toUpperCase()} ${url}`;
}

function routeMethods(route: RouteOptions): readonly string[] {
  const raw = route.method ?? 'GET';
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).toUpperCase());
  }
  return [String(raw).toUpperCase()];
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

/**
 * F-94：未完成强制改密时仅放行这三条路由，其余一律 403 PASSWORD_CHANGE_REQUIRED。
 * 判断用路由声明（不含查询串），避免 `?next=` 之类的参数绕过。
 */
const PASSWORD_CHANGE_ALLOWED_ROUTE_KEYS = new Set<string>([
  'GET /auth/me',
  'POST /auth/change_password',
  'POST /auth/logout',
]);

function passwordChangeRequired(reply: FastifyReply, requestId: string): void {
  reply
    .code(403)
    .type('application/json; charset=utf-8')
    .send(
      buildErrorBody(
        ERROR_CODES.passwordChangeRequired,
        '首次登录或密码已被重置，请先修改密码',
        requestId,
      ),
    );
}

function parseTenantIdHeader(header: string | string[] | undefined): string | null {
  if (header === undefined) {
    return null;
  }
  if (Array.isArray(header)) {
    return null;
  }
  const trimmed = header.trim();
  if (trimmed.length === 0 || !isUuidString(trimmed)) {
    return null;
  }
  return trimmed;
}

function validateRoutes(routes: readonly RouteOptions[]): string[] {
  const problems: string[] = [];
  const seenPublic = new Set<string>();

  for (const route of routes) {
    const url = route.url ?? '';
    const rawAccess = (route.config as { access?: unknown } | undefined)?.access;
    const classified = classifyAccessDeclaration(rawAccess);

    for (const method of routeMethods(route)) {
      const key = routeKey(method, url);
      if (classified.kind === 'invalid') {
        problems.push(`${key}：${classified.reason}`);
        continue;
      }

      const access = classified.access;

      if (isPublicAccess(access)) {
        if (!isAllowedPublicRoute(method, url)) {
          problems.push(`public 路由不在白名单：${key}`);
        } else if (PUBLIC_ROUTE_KEYS.has(key)) {
          seenPublic.add(key);
        }
        continue;
      }

      if (isAuthenticatedAccess(access)) {
        continue;
      }

      if (isPlatformAdminAccess(access)) {
        continue;
      }

      if (isTenantPermissionAccess(access) || isProjectPermissionAccess(access)) {
        continue;
      }

      problems.push(`${key}：无法识别的 access 声明`);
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

  if (request.session.mustChangePassword) {
    const routeUrl = request.routeOptions.url ?? '';
    if (!PASSWORD_CHANGE_ALLOWED_ROUTE_KEYS.has(routeKey(request.method, routeUrl))) {
      passwordChangeRequired(reply, request.id);
      return false;
    }
  }

  if (isAuthenticatedAccess(access)) {
    request.access = { userId, permissions: [] };
    return true;
  }

  if (isPlatformAdminAccess(access)) {
    let user;
    try {
      user = await findUserById(deps.db, userId);
    } catch (error) {
      if (isDbUnavailableError(error)) {
        databaseUnavailable(reply, request.id);
        return false;
      }
      throw error;
    }

    if (user === null || !user.isActive || !user.isPlatformAdmin) {
      forbidden(reply, request.id);
      return false;
    }

    request.access = { userId, permissions: [] };
    return true;
  }

  if (isTenantPermissionAccess(access)) {
    const tenantId = parseTenantIdHeader(request.headers[TENANT_ID_HEADER]);
    if (tenantId === null) {
      forbidden(reply, request.id);
      return false;
    }

    let resolved;
    try {
      resolved = await resolveTenantAccess(deps.db, userId, tenantId);
    } catch (error) {
      if (isDbUnavailableError(error)) {
        databaseUnavailable(reply, request.id);
        return false;
      }
      throw error;
    }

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
      memberId: resolved.memberId,
      permissions: resolved.permissions,
    };
    return true;
  }

  if (isProjectPermissionAccess(access)) {
    const params = request.params as Record<string, unknown> | undefined;
    const rawId = params?.[access.projectParam];
    const projectId = typeof rawId === 'string' ? rawId.trim() : '';
    if (projectId.length === 0 || !isUuidString(projectId)) {
      forbidden(reply, request.id);
      return false;
    }

    let resolved;
    try {
      resolved = await resolveProjectAccess(deps.db, userId, projectId);
    } catch (error) {
      if (isDbUnavailableError(error)) {
        databaseUnavailable(reply, request.id);
        return false;
      }
      throw error;
    }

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
      memberId: resolved.tenantMemberId,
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
  const registeredRouteKeys = new Set<string>();

  app.addHook('onRoute', (routeOptions) => {
    collected.push(routeOptions);
    const url = routeOptions.url ?? '';
    for (const method of routeMethods(routeOptions)) {
      registeredRouteKeys.add(routeKey(method, url));
    }
  });

  app.addHook('onReady', async () => {
    const problems = validateRoutes(collected);
    if (problems.length > 0) {
      throw new AccessGuardStartupError(problems);
    }
  });

  app.addHook('preHandler', async (request, reply) => {
    const route = request.routeOptions;
    const rawAccess = (route.config as { access?: unknown } | undefined)?.access;
    if (rawAccess === undefined) {
      const currentKey = routeKey(request.method, route.url ?? '');
      if (registeredRouteKeys.has(currentKey)) {
        forbidden(reply, request.id);
        return;
      }
      return;
    }

    const classified = classifyAccessDeclaration(rawAccess);
    if (classified.kind === 'invalid') {
      forbidden(reply, request.id);
      return;
    }

    await enforceAccess(request, reply, classified.access, deps);
  });
}

/** 测试用：仅校验给定路由列表，不挂 hook。 */
export function validateAccessDeclarationsForRoutes(routes: readonly RouteOptions[]): void {
  const problems = validateRoutes(routes);
  if (problems.length > 0) {
    throw new AccessGuardStartupError(problems);
  }
}