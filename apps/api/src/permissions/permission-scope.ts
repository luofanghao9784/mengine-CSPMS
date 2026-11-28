import {
  PROJECT_PERMISSION_CODES,
  TENANT_PERMISSION_CODES,
  type ProjectPermissionCode,
  type TenantPermissionCode,
} from '@mengine/shared';

const TENANT_SET = new Set<string>(TENANT_PERMISSION_CODES);
const PROJECT_SET = new Set<string>(PROJECT_PERMISSION_CODES);

export function catalogScopeForPermission(
  permission: string,
): 'tenant' | 'project' | null {
  if (TENANT_SET.has(permission)) {
    return 'tenant';
  }
  if (PROJECT_SET.has(permission)) {
    return 'project';
  }
  return null;
}

export function assertPermissionScopeMatches(
  permission: string,
  declaredScope: 'tenant' | 'project',
): string | null {
  const catalog = catalogScopeForPermission(permission);
  if (catalog === null) {
    return `权限点「${permission}」不在访问目录中`;
  }
  if (catalog !== declaredScope) {
    return `权限点「${permission}」目录 scope 为 ${catalog}，与路由声明 scope=${declaredScope} 不一致`;
  }
  return null;
}

export function isTenantPermissionCode(value: string): value is TenantPermissionCode {
  return TENANT_SET.has(value);
}

export function isProjectPermissionCode(value: string): value is ProjectPermissionCode {
  return PROJECT_SET.has(value);
}