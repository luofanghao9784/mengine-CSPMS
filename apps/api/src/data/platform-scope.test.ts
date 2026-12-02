import { describe, expect, it } from 'vitest';

import { platformAdminScopeOf } from './platform-scope.ts';

describe('平台跨租户范围', () => {
  it('启用且是平台管理员时返回平台范围', () => {
    expect(
      platformAdminScopeOf({
        id: '测试-平台管理员-1',
        isActive: true,
        isPlatformAdmin: true,
      }),
    ).toEqual({ kind: 'platform-admin', userId: '测试-平台管理员-1' });
  });

  it('非平台管理员返回 null', () => {
    expect(
      platformAdminScopeOf({
        id: '测试-公司管理员-1',
        isActive: true,
        isPlatformAdmin: false,
      }),
    ).toBeNull();
  });

  it('停用的平台管理员返回 null', () => {
    expect(
      platformAdminScopeOf({
        id: '测试-停用平台管理员-1',
        isActive: false,
        isPlatformAdmin: true,
      }),
    ).toBeNull();
  });
});