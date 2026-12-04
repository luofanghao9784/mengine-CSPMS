/**
 * F-91-5 编辑接口的纯判定单测（不需要数据库）。
 *
 * 覆盖：资料版本/成员关系快照冲突、多公司全局资料确认规则。
 */

import { describe, expect, it } from 'vitest';

import {
  platformUserEditHasConflict,
  platformUserEditNeedsGlobalConfirmation,
} from './platform-user-edit.ts';

const CURRENT_UPDATED_AT = new Date('2026-12-05T06:00:00.123Z');

function conflictInput(overrides: {
  expectedUpdatedAt?: string;
  roleCode?: string;
  active?: boolean;
} = {}): Parameters<typeof platformUserEditHasConflict>[0] {
  return {
    expectedUpdatedAt: overrides.expectedUpdatedAt ?? CURRENT_UPDATED_AT.toISOString(),
    rowSnapshot: {
      roleCode: overrides.roleCode ?? 'company_user',
      active: overrides.active ?? true,
    },
    current: {
      updatedAt: CURRENT_UPDATED_AT,
      roleCode: 'company_user',
      active: true,
    },
  };
}

describe('platformUserEditHasConflict', () => {
  it('版本与快照都一致时不冲突', () => {
    expect(platformUserEditHasConflict(conflictInput())).toBe(false);
  });

  it('资料版本过期即冲突（毫秒比较，不返回当前值）', () => {
    expect(
      platformUserEditHasConflict(
        conflictInput({ expectedUpdatedAt: '2026-12-05T05:59:59.123Z' }),
      ),
    ).toBe(true);
    // 微秒以下精度在 toISOString 里被截断，按毫秒比较视为同一版本。
    expect(
      platformUserEditHasConflict(
        conflictInput({ expectedUpdatedAt: '2026-12-05T06:00:00.123999Z' }),
      ),
    ).toBe(false);
  });

  it('旧角色或旧状态与当前不一致即冲突', () => {
    expect(platformUserEditHasConflict(conflictInput({ roleCode: 'company_readonly' }))).toBe(true);
    expect(platformUserEditHasConflict(conflictInput({ active: false }))).toBe(true);
  });

  it('当前无角色时快照用空串表示', () => {
    expect(
      platformUserEditHasConflict({
        expectedUpdatedAt: CURRENT_UPDATED_AT.toISOString(),
        rowSnapshot: { roleCode: '', active: true },
        current: { updatedAt: CURRENT_UPDATED_AT, roleCode: null, active: true },
      }),
    ).toBe(false);
  });
});

describe('platformUserEditNeedsGlobalConfirmation', () => {
  it('多公司用户改全局资料且未确认时必须拒绝', () => {
    expect(
      platformUserEditNeedsGlobalConfirmation({
        profileChanged: true,
        hasOtherMemberships: true,
        acknowledged: false,
      }),
    ).toBe(true);
  });

  it('只改角色/状态（未触碰全局资料）不需要确认', () => {
    expect(
      platformUserEditNeedsGlobalConfirmation({
        profileChanged: false,
        hasOtherMemberships: true,
        acknowledged: false,
      }),
    ).toBe(false);
  });

  it('单公司用户或已显式确认时放行', () => {
    expect(
      platformUserEditNeedsGlobalConfirmation({
        profileChanged: true,
        hasOtherMemberships: false,
        acknowledged: false,
      }),
    ).toBe(false);
    expect(
      platformUserEditNeedsGlobalConfirmation({
        profileChanged: true,
        hasOtherMemberships: true,
        acknowledged: true,
      }),
    ).toBe(false);
  });
});