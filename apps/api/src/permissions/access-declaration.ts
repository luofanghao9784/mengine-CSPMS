import { z } from 'zod';

import {
  type RouteAccessDeclaration,
  isAuthenticatedAccess,
  isPlatformAdminAccess,
  isProjectPermissionAccess,
  isPublicAccess,
  isTenantPermissionAccess,
} from './access-config.ts';
import { assertPermissionScopeMatches } from './permission-scope.ts';

const uuidSchema = z.uuid();

export function isUuidString(value: string): boolean {
  return uuidSchema.safeParse(value).success;
}

export type ClassifiedAccess =
  | { readonly kind: 'ok'; readonly access: RouteAccessDeclaration }
  | { readonly kind: 'invalid'; readonly reason: string };

export function classifyAccessDeclaration(raw: unknown): ClassifiedAccess {
  if (raw === undefined) {
    return { kind: 'invalid', reason: '缺失 access 声明' };
  }
  if (raw === null || typeof raw !== 'object') {
    return { kind: 'invalid', reason: 'access 声明不是对象' };
  }

  const keys = Object.keys(raw);
  if (keys.length === 0) {
    return { kind: 'invalid', reason: '空的 access 声明' };
  }

  const access = raw as RouteAccessDeclaration;

  if (isPublicAccess(access)) {
    if (keys.length !== 1 || !('public' in access)) {
      return { kind: 'invalid', reason: 'public 声明格式不合法' };
    }
    return { kind: 'ok', access: { public: true } };
  }

  if (isAuthenticatedAccess(access)) {
    if (keys.length !== 1 || !('authenticated' in access)) {
      return { kind: 'invalid', reason: 'authenticated 声明格式不合法' };
    }
    return { kind: 'ok', access: { authenticated: true } };
  }

  if (isPlatformAdminAccess(access)) {
    if (keys.length !== 1 || !('platformAdmin' in access)) {
      return { kind: 'invalid', reason: 'platformAdmin 声明格式不合法' };
    }
    return { kind: 'ok', access: { platformAdmin: true } };
  }

  if ('permission' in access) {
    if (!('scope' in access)) {
      return { kind: 'invalid', reason: '缺少 scope' };
    }
    if (!isTenantPermissionAccess(access) && !isProjectPermissionAccess(access)) {
      return { kind: 'invalid', reason: 'scope 取值不合法' };
    }
    if (isProjectPermissionAccess(access) && access.projectParam.trim().length === 0) {
      return { kind: 'invalid', reason: 'projectParam 不能为空' };
    }
    const scopeProblem = assertPermissionScopeMatches(access.permission, access.scope);
    if (scopeProblem !== null) {
      return { kind: 'invalid', reason: scopeProblem };
    }
    return { kind: 'ok', access };
  }

  return { kind: 'invalid', reason: '无法识别的 access 声明' };
}