import { describe, expect, it } from 'vitest';

import {
  PARTY_ACCESS_HOME,
  PARTY_ACCESS_ARCHIVE,
  PARTY_ACCESS_EVENT,
  PARTY_ACCESS_MAX,
  PARTY_ACCESS_PERMISSION_CODES,
  PROJECT_PERMISSION_CODES,
  PROJECT_ROLE_CODES,
  PROJECT_ROLE_PERMISSIONS,
  isProjectPositionRoleAllowed,
  TENANT_BASIC_PERMISSION_CODES,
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
  projectPermissionsForPartyAccess,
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

describe('访问目录：F-97-4 外部联系人访问位', () => {
  const roleCaps = {
    ext_authority: PROJECT_ROLE_PERMISSIONS.ext_authority,
    ext_owner: PROJECT_ROLE_PERMISSIONS.ext_owner,
    ext_contractor: PROJECT_ROLE_PERMISSIONS.ext_contractor,
  } as const;

  it('位常量与映射恰好 3 项', () => {
    expect([PARTY_ACCESS_HOME, PARTY_ACCESS_ARCHIVE, PARTY_ACCESS_EVENT]).toEqual([1, 2, 4]);
    expect(PARTY_ACCESS_MAX).toBe(7);
    expect(PARTY_ACCESS_PERMISSION_CODES).toHaveLength(3);
  });

  for (const role of ['ext_authority', 'ext_owner', 'ext_contractor'] as const) {
    it(`${role}：8 种访问位组合按上限裁剪`, () => {
      const roleCap = roleCaps[role];
      for (let bits = 0; bits <= 7; bits += 1) {
        const expected = roleCap.filter((code) => {
          if (code === 'project.home.view') return (bits & PARTY_ACCESS_HOME) !== 0;
          if (code === 'project.archive.view') return (bits & PARTY_ACCESS_ARCHIVE) !== 0;
          if (code === 'project.event.view') return (bits & PARTY_ACCESS_EVENT) !== 0;
          return false;
        });
        expect(projectPermissionsForPartyAccess(roleCap, bits), `bits=${bits}`).toEqual(expected);
      }
    });

    it(`${role}：NULL 返回上限原样，非法值按 0 保守拒绝`, () => {
      expect(projectPermissionsForPartyAccess(roleCaps[role], null)).toEqual(roleCaps[role]);
      for (const invalid of [8, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(projectPermissionsForPartyAccess(roleCaps[role], invalid)).toEqual([]);
      }
      expect(projectPermissionsForPartyAccess(roleCaps[role], 0)).toEqual([]);
    });
  }

  it('施工单位上限只有首页，位 2/4 不会多出权限', () => {
    expect(projectPermissionsForPartyAccess(roleCaps.ext_contractor, 2)).toEqual([]);
    expect(projectPermissionsForPartyAccess(roleCaps.ext_contractor, 4)).toEqual([]);
    expect(projectPermissionsForPartyAccess(roleCaps.ext_contractor, 7)).toEqual([
      'project.home.view',
    ]);
  });

  it('组合结果顺序沿用角色上限顺序', () => {
    expect(projectPermissionsForPartyAccess(roleCaps.ext_authority, 3)).toEqual([
      'project.home.view',
      'project.archive.view',
    ]);
    expect(projectPermissionsForPartyAccess(roleCaps.ext_authority, 5)).toEqual([
      'project.home.view',
      'project.event.view',
    ]);
  });
});