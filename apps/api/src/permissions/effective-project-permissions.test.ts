import { describe, expect, it } from 'vitest';

import {
  INSPECTOR_PERMISSION_CODES,
  PROJECT_ROLE_PERMISSIONS,
  projectReadOnlyPermissions,
} from '@mengine/shared';

import { effectiveProjectPermissions } from './effective-project-permissions.ts';

const readOnly = projectReadOnlyPermissions();

describe('effectiveProjectPermissions：第 11 条分支', () => {
  it('停用或无权：accessAllowed=false → null', () => {
    expect(
      effectiveProjectPermissions({
        accessAllowed: false,
        tenantRoleCode: 'company_user',
        projectRoleCode: 'chief',
        isActiveProjectMember: true,
      }),
    ).toBeNull();
  });

  it('项目成员（普通公司角色）：取项目角色权限点', () => {
    const perms = effectiveProjectPermissions({
      accessAllowed: true,
      tenantRoleCode: 'company_user',
      projectRoleCode: 'inspector',
      isActiveProjectMember: true,
    });
    expect(perms).toEqual([...INSPECTOR_PERMISSION_CODES]);
  });

  it('公司只读 + 监理员：与只读集合取交集', () => {
    const perms = effectiveProjectPermissions({
      accessAllowed: true,
      tenantRoleCode: 'company_readonly',
      projectRoleCode: 'inspector',
      isActiveProjectMember: true,
    });
    expect(perms).not.toContain('project.record.create');
    expect(perms).toContain('project.home.view');
    for (const code of perms ?? []) {
      expect(readOnly).toContain(code);
    }
  });

  it('非成员公司管理员：只读集合', () => {
    const perms = effectiveProjectPermissions({
      accessAllowed: true,
      tenantRoleCode: 'company_admin',
      projectRoleCode: null,
      isActiveProjectMember: false,
    });
    expect(perms).toEqual([...readOnly]);
    expect(perms).not.toContain('project.record.create');
  });

  it('成员且公司管理员：项目角色 ∪ 只读集合', () => {
    const perms = effectiveProjectPermissions({
      accessAllowed: true,
      tenantRoleCode: 'company_admin',
      projectRoleCode: 'chief',
      isActiveProjectMember: true,
    });
    expect(perms).toContain('project.record.create');
    expect(perms).toContain('project.approval.decide');
    for (const view of readOnly) {
      expect(perms).toContain(view);
    }
  });

  it('非成员且非管理员：null', () => {
    expect(
      effectiveProjectPermissions({
        accessAllowed: true,
        tenantRoleCode: 'company_user',
        projectRoleCode: null,
        isActiveProjectMember: false,
      }),
    ).toBeNull();
  });

  it('外部联系人仅项目成员：取项目角色', () => {
    const perms = effectiveProjectPermissions({
      accessAllowed: true,
      tenantRoleCode: null,
      projectRoleCode: 'ext_contractor',
      isActiveProjectMember: true,
    });
    expect(perms).toEqual([...PROJECT_ROLE_PERMISSIONS.ext_contractor]);
  });
});