import { describe, expect, it } from 'vitest';

import {
  PROJECT_PERMISSION_CODES,
  PROJECT_ROLE_CODES,
  PROJECT_ROLE_PERMISSIONS,
  isProjectPositionRoleAllowed,
  TENANT_BASIC_PERMISSION_CODES,
  TENANT_ADMIN_PERMISSION_CODES,
  TENANT_PERMISSION_CODES,
  TENANT_PERMISSION_DESCRIPTIONS,
  TENANT_ROLE_CODES,
  TENANT_ROLE_DISPLAY_NAMES,
  TENANT_ROLE_PERMISSIONS,
  listAllPermissionRecords,
  listAllRoleRecords,
  listProjectPermissionRecords,
  listProjectRolePermissionEdges,
  listProjectPositionRoleAllowedEdges,
  listProjectRoleRecords,
  listTenantPermissionRecords,
  listTenantRolePermissionEdges,
  listTenantRoleRecords,
  projectReadOnlyPermissions,
} from './access-catalog.js';

describe('访问目录：公司级权限与角色', () => {
  it('公司级权限点恰好 15 个且无重复', () => {
    expect(TENANT_PERMISSION_CODES).toHaveLength(15);
    expect(new Set(TENANT_PERMISSION_CODES).size).toBe(15);
    for (const code of TENANT_PERMISSION_CODES) {
      expect(TENANT_PERMISSION_DESCRIPTIONS[code]).toMatch(/（演示）$/);
    }
  });

  it('公司角色恰好 4 个，company_admin 拥有除立项审批外的全部公司级权限', () => {
    expect(TENANT_ROLE_CODES).toHaveLength(4);
    expect(TENANT_ROLE_PERMISSIONS.company_admin).toEqual(TENANT_ADMIN_PERMISSION_CODES);
    // F-89：立项审批由平台执行，公司管理员不再持有 project.approve。
    expect(TENANT_ROLE_PERMISSIONS.company_admin).not.toContain('project.approve');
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
    expect(adminEdges).toHaveLength(14);
    const keys = new Set(edges.map((edge) => `${edge.roleCode}\0${edge.permissionCode}`));
    expect(keys.size).toBe(edges.length);
  });
});

describe('访问目录：项目级权限与角色', () => {
  it('项目级权限点恰好 16 个且无重复', () => {
    expect(PROJECT_PERMISSION_CODES).toHaveLength(16);
    expect(new Set(PROJECT_PERMISSION_CODES).size).toBe(16);
  });

  it('项目角色 7 个；chief 拥有全部项目级权限', () => {
    expect(PROJECT_ROLE_CODES).toHaveLength(7);
    expect(PROJECT_ROLE_PERMISSIONS.chief).toEqual(PROJECT_PERMISSION_CODES);
    expect(PROJECT_ROLE_PERMISSIONS.ext_contractor).toEqual(['project.home.view']);
  });

  it('projectReadOnlyPermissions 逐项快照', () => {
    expect(projectReadOnlyPermissions()).toEqual([
      'project.home.view',
      'project.record.view',
      'project.approval.view',
      'project.hazard.view',
      'project.event.view',
      'project.archive.view',
      'project.search.use',
      'project.ledger.view',
      'project.standard.view',
    ]);
  });

  it('list* 辅助函数覆盖项目级目录且无重复边', () => {
    const permissions = listProjectPermissionRecords();
    expect(permissions).toHaveLength(16);
    expect(permissions.every((row) => row.scope === 'project')).toBe(true);

    const roles = listProjectRoleRecords();
    expect(roles).toHaveLength(7);

    const edges = listProjectRolePermissionEdges();
    const chiefEdges = edges.filter((edge) => edge.roleCode === 'chief');
    expect(chiefEdges).toHaveLength(16);
    const keys = new Set(edges.map((edge) => edge.roleCode + '\0' + edge.permissionCode));
    expect(keys.size).toBe(edges.length);
  });

  it('listAll* 合并公司级与项目级目录', () => {
    expect(listAllPermissionRecords()).toHaveLength(31);
    expect(listAllRoleRecords()).toHaveLength(11);
  });

  it('岗位与角色绑定：external 不能配 chief', () => {
    expect(isProjectPositionRoleAllowed('chief_supervisor', 'chief')).toBe(true);
    expect(isProjectPositionRoleAllowed('external', 'ext_owner')).toBe(true);
    expect(isProjectPositionRoleAllowed('external', 'chief')).toBe(false);
    const edges = listProjectPositionRoleAllowedEdges();
    expect(edges).toHaveLength(7);
    expect(edges.some((edge) => edge.position === 'external' && edge.roleCode === 'ext_contractor')).toBe(
      true,
    );
  });
});