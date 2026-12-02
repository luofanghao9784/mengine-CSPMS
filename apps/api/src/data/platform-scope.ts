/**
 * 平台跨租户范围（F-87）。
 *
 * 平台级只读统计覆盖全部租户，不能复用 `TenantScope` / `ProjectScope`。
 * 该范围只能由路由在服务端复核 `users.is_platform_admin` 后构造，
 * 不能从请求参数（租户头、查询串、请求体）构造。
 */
export interface PlatformAdminScope {
  readonly kind: 'platform-admin';
  readonly userId: string;
}

/**
 * 从服务端查出的用户行构造平台范围：账号启用且 `isPlatformAdmin === true` 才返回范围，
 * 否则返回 `null`（路由统一按 403 处理）。不接受请求侧传入的“是否平台管理员”标记。
 */
export function platformAdminScopeOf(user: {
  readonly id: string;
  readonly isActive: boolean;
  readonly isPlatformAdmin: boolean;
}): PlatformAdminScope | null {
  if (!user.isActive || !user.isPlatformAdmin) {
    return null;
  }
  return { kind: 'platform-admin', userId: user.id };
}