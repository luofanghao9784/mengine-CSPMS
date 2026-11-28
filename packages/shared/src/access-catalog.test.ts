import { describe, expect, it } from 'vitest';

import {
  TENANT_BASIC_PERMISSION_CODES,
  TENANT_PERMISSION_CODES,
  TENANT_PERMISSION_DESCRIPTIONS,
  TENANT_ROLE_CODES,
  TENANT_ROLE_DISPLAY_NAMES,
  TENANT_ROLE_PERMISSIONS,
  listTenantPermissionRecords,
  listTenantRolePermissionEdges,
  listTenantRoleRecords,
} from './access-catalog.js';

describe('访问目录：公司级权限与角色', () => {
  it('公司级权限点恰好 15 个且无重复', () => {
    expect(TENANT_PERMISSION_CODES).toHaveLength(15);
    expect(new Set(TENANT_PERMISSION_CODES).size).toBe(15);
    for (const code of TENANT_PERMISSION_CODES) {
      expect(TENANT_PERMISSION_DESCRIPTIONS[code]).toMatch(/（演示）$/);
    }
  });

  it('公司角色恰好 4 个，company_admin 拥有全部公司级权限', () => {
    expect(TENANT_ROLE_CODES).toHaveLength(4);
    expect(TENANT_ROLE_PERMISSIONS.company_admin).toEqual(TENANT_PERMISSION_CODES);
    for (const role of ['company_special', 'company_user', 'company_readonly'] as const) {
      expect(TENANT_ROLE_PERMISSIONS[role]).toEqual(TENANT_BASIC_PERMISSION_CODES);
      expect(TENANT_ROLE_DISPLAY_NAMES[role].length).toBeGreaterThan(0);
    }
  });

  it('list* 辅助函数覆盖全部边且无重复', () => {
    const permissions = listTenantPermissionRecords();
    expect(permissions).toHaveLength(15);
    expect(permissions.every((row) => row.scope === 'tenant')).toBe(true);

    const roles = listTenantRoleRecords();
    expect(roles).toHaveLength(4);
    expect(roles.every((row) => row.isSystem)).toBe(true);

    const edges = listTenantRolePermissionEdges();
    const adminEdges = edges.filter((edge) => edge.roleCode === 'company_admin');
    expect(adminEdges).toHaveLength(15);
    const keys = new Set(edges.map((edge) => `${edge.roleCode}\0${edge.permissionCode}`));
    expect(keys.size).toBe(edges.length);
  });
});