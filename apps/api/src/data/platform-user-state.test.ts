import { describe, expect, it } from 'vitest';

import {
  decidePlatformMemberState,
  hasUsableMembership,
  type PlatformMemberStateSnapshot,
} from './platform-user-state.ts';

function snapshot(
  overrides: Partial<PlatformMemberStateSnapshot> = {},
): PlatformMemberStateSnapshot {
  return {
    inRoster: true,
    roleCode: 'company_user',
    isOwner: false,
    memberActive: true,
    userActive: true,
    tenantActive: true,
    adminInOtherCompany: false,
    ...overrides,
  };
}

describe('hasUsableMembership', () => {
  it('成员关系与所属公司均启用才算可用归属', () => {
    expect(hasUsableMembership([])).toBe(false);
    expect(hasUsableMembership([{ memberActive: false, tenantActive: true }])).toBe(false);
    expect(hasUsableMembership([{ memberActive: true, tenantActive: false }])).toBe(false);
    expect(hasUsableMembership([{ memberActive: true, tenantActive: true }])).toBe(true);
  });

  it('只要有一条可用归属即保留账号，停用公司的成员行不计入', () => {
    expect(
      hasUsableMembership([
        { memberActive: true, tenantActive: false },
        { memberActive: false, tenantActive: true },
        { memberActive: true, tenantActive: true },
      ]),
    ).toBe(true);
  });
});

describe('decidePlatformMemberState', () => {
  it('名册外目标一律成员不存在（平台账号/外部/非 staff/不存在）', () => {
    for (const action of ['activate', 'deactivate', 'delete'] as const) {
      expect(
        decidePlatformMemberState({
          action,
          target: snapshot({ inRoster: false }),
          confirmEnableAccount: true,
        }),
      ).toStrictEqual({ kind: 'reject', code: 'memberNotFound' });
    }
  });

  it('公司管理员与主管理员不能启停或删除，且不受确认参数影响', () => {
    for (const target of [
      snapshot({ roleCode: 'company_admin' }),
      snapshot({ roleCode: 'company_user', isOwner: true }),
      snapshot({ roleCode: null }),
      snapshot({ roleCode: '未知角色' }),
    ]) {
      for (const action of ['activate', 'deactivate', 'delete'] as const) {
        expect(
          decidePlatformMemberState({ action, target, confirmEnableAccount: true }),
        ).toStrictEqual({ kind: 'reject', code: 'targetForbidden' });
      }
    }
  });

  it('停用只允许当前启用的关系；重复停用返回已停用', () => {
    expect(
      decidePlatformMemberState({
        action: 'deactivate',
        target: snapshot(),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({ kind: 'allow', action: 'deactivate' });
    expect(
      decidePlatformMemberState({
        action: 'deactivate',
        target: snapshot({ memberActive: false }),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({ kind: 'reject', code: 'memberInactive' });
  });

  it('删除等同停用关系；已停用关系不能重复删除', () => {
    expect(
      decidePlatformMemberState({
        action: 'delete',
        target: snapshot(),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({ kind: 'allow', action: 'deactivate' });
    expect(
      decidePlatformMemberState({
        action: 'delete',
        target: snapshot({ memberActive: false }),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({ kind: 'reject', code: 'memberInactive' });
  });

  it('启用已启用的成员不构成转换，返回已启用', () => {
    expect(
      decidePlatformMemberState({
        action: 'activate',
        target: snapshot(),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({ kind: 'reject', code: 'memberActive' });
  });

  it('启用停用关系只改成员，不要求账号确认', () => {
    expect(
      decidePlatformMemberState({
        action: 'activate',
        target: snapshot({ memberActive: false }),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({
      kind: 'allow',
      action: 'activate',
      changeMember: true,
      changeUser: false,
    });
  });

  it('全局停用账号须显式确认，才与成员关系一并启用', () => {
    const pending = snapshot({ memberActive: false, userActive: false });
    expect(
      decidePlatformMemberState({
        action: 'activate',
        target: pending,
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({
      kind: 'reject',
      code: 'accountActivationRequiresConfirmation',
    });
    expect(
      decidePlatformMemberState({
        action: 'activate',
        target: pending,
        confirmEnableAccount: true,
      }),
    ).toStrictEqual({
      kind: 'allow',
      action: 'activate',
      changeMember: true,
      changeUser: true,
    });
  });

  it('成员仍启用但账号被全局停用时，确认后只恢复账号', () => {
    expect(
      decidePlatformMemberState({
        action: 'activate',
        target: snapshot({ userActive: false }),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({
      kind: 'reject',
      code: 'accountActivationRequiresConfirmation',
    });
    expect(
      decidePlatformMemberState({
        action: 'activate',
        target: snapshot({ userActive: false }),
        confirmEnableAccount: true,
      }),
    ).toStrictEqual({
      kind: 'allow',
      action: 'activate',
      changeMember: false,
      changeUser: true,
    });
  });

  it('公司已停用不影响成员关系启停；其他公司的管理员关系也不影响启停', () => {
    expect(
      decidePlatformMemberState({
        action: 'deactivate',
        target: snapshot({ tenantActive: false, adminInOtherCompany: true }),
        confirmEnableAccount: false,
      }),
    ).toStrictEqual({ kind: 'allow', action: 'deactivate' });
  });

  it('三档可编辑角色都可启停', () => {
    for (const roleCode of ['company_special', 'company_user', 'company_readonly']) {
      expect(
        decidePlatformMemberState({
          action: 'deactivate',
          target: snapshot({ roleCode }),
          confirmEnableAccount: false,
        }),
      ).toStrictEqual({ kind: 'allow', action: 'deactivate' });
    }
  });
});