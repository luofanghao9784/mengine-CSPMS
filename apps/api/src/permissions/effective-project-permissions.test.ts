import { describe, expect, it } from 'vitest';

import {
  INSPECTOR_PERMISSION_CODES,
  PROJECT_PERMISSION_CODES,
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

describe('effectiveProjectPermissions：F-97-4 外部访问位', () => {
  const externalOwnerInput = {
    accessAllowed: true,
    tenantRoleCode: null,
    projectRoleCode: 'ext_owner',
    isActiveProjectMember: true,
    isExternalMember: true,
    externalPartyType: 'owner',
  } as const;

  it('NULL 历史账号沿用外部角色上限', () => {
    expect(
      effectiveProjectPermissions({
        ...externalOwnerInput,
        externalPartyAccess: null,
      }),
    ).toEqual(
      PROJECT_PERMISSION_CODES.filter((code) =>
        (PROJECT_ROLE_PERMISSIONS.ext_owner as readonly string[]).includes(code),
      ),
    );
  });

  it('只开资料归档 / 只开事件 / 只开首页', () => {
    expect(
      effectiveProjectPermissions({ ...externalOwnerInput, externalPartyAccess: 2 }),
    ).toEqual(['project.archive.view']);
    expect(
      effectiveProjectPermissions({ ...externalOwnerInput, externalPartyAccess: 4 }),
    ).toEqual(['project.event.view']);
    expect(
      effectiveProjectPermissions({ ...externalOwnerInput, externalPartyAccess: 1 }),
    ).toEqual(['project.home.view']);
  });

  it('零权限返回 null；非法位按 0 保守拒绝', () => {
    expect(
      effectiveProjectPermissions({ ...externalOwnerInput, externalPartyAccess: 0 }),
    ).toBeNull();
    expect(
      effectiveProjectPermissions({ ...externalOwnerInput, externalPartyAccess: 8 }),
    ).toBeNull();
  });

  it('施工单位访问位 7 仍只有首页', () => {
    expect(
      effectiveProjectPermissions({
        accessAllowed: true,
        tenantRoleCode: null,
        projectRoleCode: 'ext_contractor',
        isActiveProjectMember: true,
        isExternalMember: true,
        externalPartyType: 'contractor',
        externalPartyAccess: 7,
      }),
    ).toEqual(['project.home.view']);
  });

  it('上限按单位类型派生：项目角色为 ext_contractor 时仍按 owner 上限裁剪', () => {
    expect(
      effectiveProjectPermissions({
        accessAllowed: true,
        tenantRoleCode: null,
        projectRoleCode: 'ext_contractor',
        isActiveProjectMember: true,
        isExternalMember: true,
        externalPartyType: 'owner',
        externalPartyAccess: 7,
      }),
    ).toEqual(['project.home.view', 'project.event.view', 'project.archive.view']);
  });

  it('未传新增字段时旧调用行为不变', () => {
    expect(
      effectiveProjectPermissions({
        accessAllowed: true,
        tenantRoleCode: 'company_user',
        projectRoleCode: 'inspector',
        isActiveProjectMember: true,
      }),
    ).toEqual([...INSPECTOR_PERMISSION_CODES]);
    expect(
      effectiveProjectPermissions({
        accessAllowed: false,
        tenantRoleCode: 'company_user',
        projectRoleCode: 'ext_owner',
        isActiveProjectMember: true,
        isExternalMember: true,
        externalPartyType: 'owner',
        externalPartyAccess: 0,
      }),
    ).toBeNull();
  });

  it('外部成员无项目成员行时返回 null', () => {
    expect(
      effectiveProjectPermissions({
        accessAllowed: true,
        tenantRoleCode: null,
        projectRoleCode: null,
        isActiveProjectMember: false,
        isExternalMember: true,
        externalPartyType: 'owner',
        externalPartyAccess: 7,
      }),
    ).toBeNull();
  });
});