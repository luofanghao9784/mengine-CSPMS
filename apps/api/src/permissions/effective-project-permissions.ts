import {
  PARTY_TYPE_EXTERNAL_ROLE,
  PROJECT_PERMISSION_CODES,
  PROJECT_ROLE_PERMISSIONS,
  projectPermissionsForPartyAccess,
  projectReadOnlyPermissions,
  type PartyType,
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
  /** F-97-4：是否外部联系人；缺省沿用旧行为（按内部成员处理）。 */
  readonly isExternalMember?: boolean;
  /** F-97-4：外部单位类型，用于派生外部角色上限；缺省用项目角色。 */
  readonly externalPartyType?: PartyType | null;
  /** F-97-4：外部联系人访问位；`null` 表示历史账号沿用角色上限。 */
  readonly externalPartyAccess?: number | null;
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

/** F-97-4：派生外部成员的角色上限权限，并按访问位裁剪。 */
function externalRolePermissions(
  input: EffectiveProjectPermissionsInput,
  projectRoleCode: ProjectRoleCode,
): readonly ProjectPermissionCode[] {
  const capRoleCode =
    input.externalPartyType != null
      ? PARTY_TYPE_EXTERNAL_ROLE[input.externalPartyType]
      : projectRoleCode;
  const roleCap = PROJECT_ROLE_PERMISSIONS[capRoleCode];
  return projectPermissionsForPartyAccess(roleCap, input.externalPartyAccess ?? null);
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
    const rolePerms =
      input.isExternalMember === true
        ? externalRolePermissions(input, input.projectRoleCode as ProjectRoleCode)
        : PROJECT_ROLE_PERMISSIONS[input.projectRoleCode as ProjectRoleCode];
    const memberPerms = applyCompanyReadonlyIntersection(rolePerms, input.tenantRoleCode);
    const result = orderedUnique(memberPerms);
    if (input.isExternalMember === true && result.length === 0) {
      return null;
    }
    return result;
  }

  if (!isMember && isCompanyAdmin) {
    return [...readOnly];
  }

  const rolePerms =
    input.isExternalMember === true
      ? externalRolePermissions(input, input.projectRoleCode as ProjectRoleCode)
      : PROJECT_ROLE_PERMISSIONS[input.projectRoleCode as ProjectRoleCode];
  const memberPerms = applyCompanyReadonlyIntersection(rolePerms, input.tenantRoleCode);
  const result = orderedUnique([...memberPerms, ...readOnly]);
  if (input.isExternalMember === true && result.length === 0) {
    return null;
  }
  return result;
}