/**
 * F-91-1 平台用户名册行级规则单测（纯函数，不需要数据库）。
 *
 * 覆盖矩阵：角色（管理员/三档普通/无角色/未知） × 是否主管理员 ×
 * 成员/用户/公司启停 × 其他公司是否管理员。
 */

import { describe, expect, it } from 'vitest';

import {
  PLATFORM_USER_ACTIONS,
  platformUserCan,
  platformUserCapabilities,
  platformUserTargetActions,
  type PlatformUserTargetSnapshot,
} from './platform-user-policy.ts';

const EDITABLE_ROLES = ['company_special', 'company_user', 'company_readonly'] as const;
const ALL_ROLES = ['company_admin', ...EDITABLE_ROLES, null, 'unknown_role'] as const;

function snapshotOf(
  overrides: Partial<PlatformUserTargetSnapshot> & Pick<PlatformUserTargetSnapshot, 'roleCode'>,
): PlatformUserTargetSnapshot {
  return {
    isOwner: false,
    memberActive: true,
    userActive: true,
    tenantActive: true,
    adminInOtherCompany: false,
    ...overrides,
  };
}

/** 测试侧独立写出口径，避免直接复述被测函数。 */
function expectedCapabilities(snapshot: PlatformUserTargetSnapshot) {
  const active = snapshot.memberActive && snapshot.userActive && snapshot.tenantActive;
  if (snapshot.roleCode === 'company_admin' || snapshot.isOwner) {
    return {
      canEdit: false,
      canEditGlobalProfile: false,
      canToggle: false,
      canDelete: false,
      canResetPassword: active,
    };
  }
  if ((EDITABLE_ROLES as readonly (string | null)[]).includes(snapshot.roleCode) && !snapshot.isOwner) {
    return {
      canEdit: true,
      canEditGlobalProfile: !snapshot.adminInOtherCompany,
      canToggle: true,
      canDelete: snapshot.memberActive,
      canResetPassword: false,
    };
  }
  return {
    canEdit: false,
    canEditGlobalProfile: false,
    canToggle: false,
    canDelete: false,
    canResetPassword: false,
  };
}

describe('platformUserCapabilities 矩阵', () => {
  it('角色 × 是否主管理员 × 成员/用户/公司启停 × 其他公司是否管理员', () => {
    for (const roleCode of ALL_ROLES) {
      for (const isOwner of [false, true]) {
        for (const memberActive of [false, true]) {
          for (const userActive of [false, true]) {
            for (const tenantActive of [false, true]) {
              for (const adminInOtherCompany of [false, true]) {
                const snapshot = snapshotOf({
                  roleCode,
                  isOwner,
                  memberActive,
                  userActive,
                  tenantActive,
                  adminInOtherCompany,
                });
                const label = JSON.stringify(snapshot);
                expect(platformUserCapabilities(snapshot), label).toStrictEqual(
                  expectedCapabilities(snapshot),
                );
              }
            }
          }
        }
      }
    }
  });

  it('公司管理员非主管理员：只可能重置密码，且三项全部启用', () => {
    expect(platformUserCapabilities(snapshotOf({ roleCode: 'company_admin' }))).toStrictEqual({
      canEdit: false,
      canEditGlobalProfile: false,
      canToggle: false,
      canDelete: false,
      canResetPassword: true,
    });

    const disabledVariants = [
      snapshotOf({ roleCode: 'company_admin', memberActive: false }),
      snapshotOf({ roleCode: 'company_admin', userActive: false }),
      snapshotOf({ roleCode: 'company_admin', tenantActive: false }),
    ] as const;
    for (const [index, snapshot] of disabledVariants.entries()) {
      expect(platformUserCapabilities(snapshot).canResetPassword, String(index)).toBe(false);
    }
  });

  it('主管理员行即使角色异常也只按管理员处理', () => {
    const capabilities = platformUserCapabilities(
      snapshotOf({ roleCode: 'company_user', isOwner: true }),
    );
    expect(capabilities).toStrictEqual({
      canEdit: false,
      canEditGlobalProfile: false,
      canToggle: false,
      canDelete: false,
      canResetPassword: true,
    });
  });

  it('三档普通角色：可编辑/启停，删除仅在成员仍启用，重置密码永远 false', () => {
    for (const roleCode of EDITABLE_ROLES) {
      const active = platformUserCapabilities(snapshotOf({ roleCode }));
      expect(active).toStrictEqual({
        canEdit: true,
        canEditGlobalProfile: true,
        canToggle: true,
        canDelete: true,
        canResetPassword: false,
      });

      const inactiveMember = platformUserCapabilities(
        snapshotOf({ roleCode, memberActive: false }),
      );
      expect(inactiveMember.canEdit, roleCode).toBe(true);
      expect(inactiveMember.canToggle, roleCode).toBe(true);
      expect(inactiveMember.canDelete, roleCode).toBe(false);
      expect(inactiveMember.canResetPassword, roleCode).toBe(false);

      for (const key of ['userActive', 'tenantActive'] as const) {
        const disabledElsewhere =
          key === 'userActive'
            ? platformUserCapabilities(snapshotOf({ roleCode, userActive: false }))
            : platformUserCapabilities(snapshotOf({ roleCode, tenantActive: false }));
        expect(disabledElsewhere.canDelete, `${roleCode} ${key}`).toBe(true);
        expect(disabledElsewhere.canEdit, `${roleCode} ${key}`).toBe(true);
        expect(disabledElsewhere.canToggle, `${roleCode} ${key}`).toBe(true);
        expect(disabledElsewhere.canResetPassword, `${roleCode} ${key}`).toBe(false);
      }
    }
  });

  it('其他公司是公司管理员/主管理员：普通行可编辑资料但不能改全局资料', () => {
    const capabilities = platformUserCapabilities(
      snapshotOf({ roleCode: 'company_user', adminInOtherCompany: true }),
    );
    expect(capabilities).toStrictEqual({
      canEdit: true,
      canEditGlobalProfile: false,
      canToggle: true,
      canDelete: true,
      canResetPassword: false,
    });
  });

  it('无角色或未知角色：全部 false（即使全部启用、其他公司无管理员）', () => {
    for (const roleCode of [null, '', 'platform_admin', 'owner'] as const) {
      expect(platformUserCapabilities(snapshotOf({ roleCode }))).toStrictEqual({
        canEdit: false,
        canEditGlobalProfile: false,
        canToggle: false,
        canDelete: false,
        canResetPassword: false,
      });
    }
  });
});

describe('platformUserCan 与 platformUserTargetActions', () => {
  it('按动作名判断与能力位一致', () => {
    const snapshot = snapshotOf({
      roleCode: 'company_user',
      memberActive: false,
      adminInOtherCompany: true,
    });
    const capabilities = platformUserCapabilities(snapshot);
    expect(platformUserCan(snapshot, 'edit')).toBe(capabilities.canEdit);
    expect(platformUserCan(snapshot, 'editGlobalProfile')).toBe(
      capabilities.canEditGlobalProfile,
    );
    expect(platformUserCan(snapshot, 'toggle')).toBe(capabilities.canToggle);
    expect(platformUserCan(snapshot, 'delete')).toBe(capabilities.canDelete);
    expect(platformUserCan(snapshot, 'resetPassword')).toBe(capabilities.canResetPassword);
  });

  it('普通行返回可做动作清单，停用成员不再列入删除', () => {
    const actions = platformUserTargetActions(snapshotOf({ roleCode: 'company_readonly' }));
    expect(actions.actions).toStrictEqual(['edit', 'editGlobalProfile', 'toggle', 'delete']);

    const inactive = platformUserTargetActions(
      snapshotOf({ roleCode: 'company_readonly', memberActive: false }),
    );
    expect(inactive.actions).toStrictEqual(['edit', 'editGlobalProfile', 'toggle']);
  });

  it('管理员行只列重置密码；三档之外的资产不动', () => {
    expect(
      platformUserTargetActions(snapshotOf({ roleCode: 'company_admin' })).actions,
    ).toStrictEqual(['resetPassword']);
    expect(
      platformUserTargetActions(snapshotOf({ roleCode: 'company_special', isOwner: true })).actions,
    ).toStrictEqual(['resetPassword']);
    expect(platformUserTargetActions(snapshotOf({ roleCode: null })).actions).toStrictEqual([]);
  });

  it('动作枚举固定，避免后续写接口各写一套名字', () => {
    expect(PLATFORM_USER_ACTIONS).toStrictEqual([
      'edit',
      'editGlobalProfile',
      'toggle',
      'delete',
      'resetPassword',
    ]);
  });
});