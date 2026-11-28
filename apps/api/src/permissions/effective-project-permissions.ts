import {
  PROJECT_PERMISSION_CODES,
  PROJECT_ROLE_PERMISSIONS,
  projectReadOnlyPermissions,
  type ProjectPermissionCode,
  type ProjectRoleCode,
  type TenantRoleCode,
} from '@mengine/shared';

/** 计算项目有效权限的纯逻辑入参（对应任务说明第 11 条）。 */
export interface EffectiveProjectPermissionsInput {
  /** 用户与公司成员均须为启用状态，由调用方保证或在此为 false 时返回 null。 */
  readonly accessAllowed: boolean;
  readonly tenantRoleCode: TenantRoleCode | null;
  readonly projectRoleCode: ProjectRoleCode | null;
  readonly isActiveProjectMember: boolean;
}

function orderedUnique(perms: readonly ProjectPermissionCode[]): readonly ProjectPermissionCode[] {
  const set = new Set(perms);
  return PROJECT_PERMISSION_CODES.filter((code) => set.has(code));
}

function applyCompanyReadonlyIntersection(
  perms: readonly ProjectPermissionCode[],
  tenantRoleCode: TenantRoleCode | null,
): readonly ProjectPermissionCode[] {
  if (tenantRoleCode !== 'company_readonly') {
    return perms;
  }
  const readOnly = new Set(projectReadOnlyPermissions());
  return perms.filter((code) => readOnly.has(code));
}

/**
 * 按第 11 条计算项目内有效权限点；无权时返回 `null`。
 */
export function effectiveProjectPermissions(
  input: EffectiveProjectPermissionsInput,
): readonly ProjectPermissionCode[] | null {
  if (!input.accessAllowed) {
    return null;
  }

  const readOnly = projectReadOnlyPermissions();
  const isCompanyAdmin = input.tenantRoleCode === 'company_admin';
  const isMember =
    input.isActiveProjectMember && input.projectRoleCode !== null;

  if (!isMember && !isCompanyAdmin) {
    return null;
  }

  if (isMember && !isCompanyAdmin) {
    const rolePerms = PROJECT_ROLE_PERMISSIONS[input.projectRoleCode as ProjectRoleCode];
    return orderedUnique(applyCompanyReadonlyIntersection(rolePerms, input.tenantRoleCode));
  }

  if (!isMember && isCompanyAdmin) {
    return [...readOnly];
  }

  const rolePerms = PROJECT_ROLE_PERMISSIONS[input.projectRoleCode as ProjectRoleCode];
  const memberPerms = applyCompanyReadonlyIntersection(rolePerms, input.tenantRoleCode);
  return orderedUnique([...memberPerms, ...readOnly]);
}