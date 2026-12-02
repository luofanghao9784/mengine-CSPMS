/** `computeLanding` 的入参，与 `/auth/me` 聚合结果同形（仅需落点字段）。 */
export interface LandingMeInput {
  readonly isPlatformAdmin: boolean;
  readonly tenants: readonly {
    readonly role: string | null;
  }[];
  readonly projects: readonly {
    readonly projectId: string;
  }[];
}

/**
 * 按任务说明第 14 条计算登录后落点路径。
 *
 * F-86：纯平台管理员（没有任何公司角色）默认进 `/platform/home`；
 * 同时拥有公司角色的平台管理员仍按公司落点进入，平台入口保留在直链 / 导航里。
 */
export function computeLanding(me: LandingMeInput): { readonly path: string } {
  const hasCompanyRole = me.tenants.some(
    (tenant) => tenant.role !== null && tenant.role.length > 0,
  );
  if (me.isPlatformAdmin && !hasCompanyRole) {
    return { path: '/platform/home/users' };
  }
  if (hasCompanyRole) {
    return { path: '/company/overview' };
  }
  if (me.projects.length === 1) {
    const only = me.projects[0];
    if (only !== undefined) {
      return { path: `/projects/${only.projectId}/home` };
    }
  }
  return { path: '/projects' };
}