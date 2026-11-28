import { describe, expect, it } from 'vitest';

import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import type { ActiveTenantMembership } from '../data/tenant-access.ts';
import {
  assertOwnRecord,
  projectScopeForProvisioning,
  scopeFromAccess,
  scopeFromActiveMembership,
  scopeSelfFromAccess,
  selfScopeForProvisioning,
  tenantScopeOf,
} from './scope.ts';

describe('scopeFromAccess', () => {
  it('有 projectId 时得到项目范围', () => {
    const scope = scopeFromAccess({
      userId: 'u1',
      tenantId: 't1',
      projectId: 'p1',
      permissions: [],
    });
    expect(scope.kind).toBe('project');
    if (scope.kind === 'project') {
      expect(scope.tenantId).toBe('t1');
      expect(scope.projectId).toBe('p1');
    }
  });

  it('仅有 tenantId 时得到租户范围', () => {
    const scope = scopeFromAccess({
      userId: 'u1',
      tenantId: 't1',
      permissions: [],
    });
    expect(scope.kind).toBe('tenant');
    expect(scope.tenantId).toBe('t1');
  });

  it('缺少 tenantId 与 projectId 时抛错', () => {
    expect(() =>
      scopeFromAccess({
        userId: 'u1',
        permissions: [],
      }),
    ).toThrow(/缺少 tenantId/u);
  });
});

describe('scopeSelfFromAccess', () => {
  it('从 access.memberId 构造本人范围', () => {
    const scope = scopeSelfFromAccess({
      userId: 'u1',
      tenantId: 't1',
      memberId: 'm1',
      permissions: [],
    });
    expect(scope.kind).toBe('self');
    expect(scope.memberId).toBe('m1');
    expect(scope.tenantId).toBe('t1');
  });

  it('access 无 memberId 时抛错', () => {
    expect(() =>
      scopeSelfFromAccess({
        userId: 'u1',
        tenantId: 't1',
        permissions: [],
      }),
    ).toThrow(/memberId/u);
  });
});

describe('tenantScopeOf', () => {
  it('从项目范围派生同租户范围', () => {
    const project = projectScopeForProvisioning('tenant-a', 'project-a');
    const tenant = tenantScopeOf(project);
    expect(tenant.kind).toBe('tenant');
    expect(tenant.tenantId).toBe('tenant-a');
  });
});

describe('scopeFromActiveMembership', () => {
  it('从已校验成员记录派生租户范围', () => {
    const membership = {
      id: 'm1',
      tenantId: 'tenant-x',
      userId: 'u1',
      kind: 'staff' as const,
      roleId: null,
      roleCode: null,
      isOwner: false,
      partyId: null,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      tenantName: '公司X',
    } as ActiveTenantMembership;
    const scope = scopeFromActiveMembership(membership);
    expect(scope.kind).toBe('tenant');
    expect(scope.tenantId).toBe('tenant-x');
  });
});

describe('assertOwnRecord', () => {
  it('本人记录通过', () => {
    const scope = selfScopeForProvisioning('t1', 'm1');
    expect(() => assertOwnRecord(scope, { createdByMemberId: 'm1' })).not.toThrow();
  });

  it('他人记录被拒', () => {
    const scope = selfScopeForProvisioning('t1', 'm1');
    try {
      assertOwnRecord(scope, { createdByMemberId: 'm-other' });
      expect.fail('应抛出 DataError');
    } catch (error) {
      expect(error).toBeInstanceOf(DataError);
      expect((error as DataError).code).toBe(DATA_ERROR_CODES.permissionDenied);
    }
  });
});