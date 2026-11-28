import {
  TENANT_ROLE_PERMISSIONS,
  type TenantPermissionCode,
  type TenantRoleCode,
} from '@mengine/shared';

/** 公司成员角色对应的权限点；外部联系人或无角色时为空数组。 */
export function tenantPermissionsForMember(
  kind: 'staff' | 'external',
  roleCode: string | null,
): readonly TenantPermissionCode[] {
  if (kind === 'external' || roleCode === null) {
    return [];
  }
  if (!(roleCode in TENANT_ROLE_PERMISSIONS)) {
    return [];
  }
  return TENANT_ROLE_PERMISSIONS[roleCode as TenantRoleCode];
}