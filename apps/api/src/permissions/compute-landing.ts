/** `computeLanding` 的入参，与 `/auth/me` 聚合结果同形（仅需落点字段）。 */
export interface LandingMeInput {
  readonly isPlatformAdmin: boolean;
  readonly tenants: readonly {
    readonly role: string | null;
  }[];
  readonly projects: readonly {
    readonly projectId: string;
    /** F-97-4：该项目对外部账号的有效权限；缺省时沿用旧的 `/home` 落点。 */
    readonly permissions?: readonly string[];
  }[];
}

/** F-97-4：外部账号单项目落点优先顺序 home → archive → events。 */
function firstReadableProjectSection(
  permissions: readonly string[],
): 'home' | 'archive' | 'events' | null {
  if (permissions.includes('project.home.view')) {
    return 'home';
  }
  if (permissions.includes('project.archive.view')) {
    return 'archive';
  }
  if (permissions.includes('project.event.view')) {
    return 'events';
  }
  return null;
}

/**
 * 按任务说明第 14 条计算登录后落点路径。
 *
 * F-86：纯平台管理员（没有任何公司角色）默认进 `/platform/home/users`；
 * 同时拥有公司角色的平台管理员仍按公司落点进入，平台入口保留在直链 / 导航里。
 *
 * F-97-4：外部账号只在单项目且带有有效权限时按首个可读入口落点；无入口则回项目列表。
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
      if (only.permissions !== undefined) {
        const section = firstReadableProjectSection(only.permissions);
        if (section === null) {
          return { path: '/projects' };
        }
        return { path: `/projects/${only.projectId}/${section}` };
      }
      return { path: `/projects/${only.projectId}/home` };
    }
  }
  return { path: '/projects' };
}