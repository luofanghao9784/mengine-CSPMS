import type { ProjectPermissionCode, TenantPermissionCode } from '@mengine/shared';

/** 无需登录即可访问（白名单由 guard 启动时校验）。 */
export interface PublicRouteAccess {
  readonly public: true;
}

/** 登录即可，不校验具体权限点。 */
export interface AuthenticatedRouteAccess {
  readonly authenticated: true;
}

/** 公司级权限：租户来自 `X-Tenant-Id`。 */
export interface TenantPermissionRouteAccess {
  readonly permission: TenantPermissionCode;
  readonly scope: 'tenant';
}

/** 项目级权限：租户由路径参数中的项目推出。 */
export interface ProjectPermissionRouteAccess {
  readonly permission: ProjectPermissionCode;
  readonly scope: 'project';
  /** 路径参数名，默认语义为项目 ID（通常为 `pid`）。 */
  readonly projectParam: string;
}

/**
 * 平台管理员专用：登录后再校验 `users.is_platform_admin`。
 * 只给 `/platform/*` 使用，不能替代公司租户权限。
 */
export interface PlatformAdminRouteAccess {
  readonly platformAdmin: true;
}

export type RouteAccessDeclaration =
  | PublicRouteAccess
  | AuthenticatedRouteAccess
  | TenantPermissionRouteAccess
  | ProjectPermissionRouteAccess
  | PlatformAdminRouteAccess;

export function isPublicAccess(access: RouteAccessDeclaration): access is PublicRouteAccess {
  return 'public' in access && access.public === true;
}

export function isAuthenticatedAccess(
  access: RouteAccessDeclaration,
): access is AuthenticatedRouteAccess {
  return 'authenticated' in access && access.authenticated === true;
}

export function isTenantPermissionAccess(
  access: RouteAccessDeclaration,
): access is TenantPermissionRouteAccess {
  return 'scope' in access && access.scope === 'tenant' && 'permission' in access;
}

export function isProjectPermissionAccess(
  access: RouteAccessDeclaration,
): access is ProjectPermissionRouteAccess {
  return 'scope' in access && access.scope === 'project' && 'permission' in access;
}

export function isPlatformAdminAccess(
  access: RouteAccessDeclaration,
): access is PlatformAdminRouteAccess {
  return 'platformAdmin' in access && access.platformAdmin === true;
}