import { describe, expect, it } from 'vitest';

import { defineRoleMatrix } from '@mengine/shared';

import { DATA_ERROR_CODES, DataError } from './errors.ts';
import { assertCanManageCompanyAdmin, decideReuseExistingUser } from './member-rules.ts';

const TENANT_A = '00000000-0000-4000-8000-0000000000aa';
const TENANT_B = '00000000-0000-4000-8000-0000000000bb';

const manageAdminMatrix = defineRoleMatrix({
  table: 'F-15b 主管理员 × 管理 company_admin',
  roles: ['owner', 'company_admin', 'company_user', 'other_tenant_owner'] as const,
  resources: ['manage_company_admin'] as const,
  cases: [
    {
      name: '主管理员允许',
      role: 'owner',
      resource: 'manage_company_admin',
      effect: 'allow',
    },
    {
      name: '非主管理员的公司管理员拒绝',
      role: 'company_admin',
      resource: 'manage_company_admin',
      effect: 'deny',
    },
    {
      name: '普通用户拒绝',
      role: 'company_user',
      resource: 'manage_company_admin',
      effect: 'deny',
    },
    {
      name: '他租户主管理员拒绝',
      role: 'other_tenant_owner',
      resource: 'manage_company_admin',
      effect: 'deny',
    },
  ],
});

function actorFor(role: string): { tenantId: string; isOwner: boolean } {
  if (role === 'other_tenant_owner') {
    return { tenantId: TENANT_B, isOwner: true };
  }
  return { tenantId: TENANT_A, isOwner: role === 'owner' };
}

const target = { tenantId: TENANT_A, roleCode: 'company_admin' };

describe('assertCanManageCompanyAdmin', () => {
  it.each(manageAdminMatrix.rows)('双向权限：$label', ({ role, effect }) => {
    const run = () => assertCanManageCompanyAdmin(actorFor(role), target);
    if (effect === 'allow') {
      expect(run).not.toThrow();
      return;
    }
    expect(run).toThrow(DataError);
    try {
      run();
    } catch (error) {
      expect(error).toBeInstanceOf(DataError);
      const dataError = error as DataError;
      expect(
        dataError.code === DATA_ERROR_CODES.notOwner || dataError.code === DATA_ERROR_CODES.wrongTenant,
      ).toBe(true);
    }
  });
});

describe('decideReuseExistingUser', () => {
  it.each([
    {
      name: '号码不存在新建用户',
      input: { userExists: false, hasExternalMembership: false, alreadyCompanyMember: false },
      expected: 'create_new',
    },
    {
      name: '纯员工跨公司复用',
      input: { userExists: true, hasExternalMembership: false, alreadyCompanyMember: false },
      expected: 'reuse',
    },
    {
      name: '他公司外部账号拒绝',
      input: { userExists: true, hasExternalMembership: true, alreadyCompanyMember: false },
      expected: 'reject_external_membership',
    },
    {
      name: '本公司外部账号也拒绝',
      input: { userExists: true, hasExternalMembership: true, alreadyCompanyMember: true },
      expected: 'reject_external_membership',
    },
    {
      name: '已是本公司员工拒绝',
      input: { userExists: true, hasExternalMembership: false, alreadyCompanyMember: true },
      expected: 'reject_already_company_member',
    },
  ])('$name', ({ input, expected }) => {
    expect(decideReuseExistingUser(input)).toEqual({ kind: expected });
  });
});