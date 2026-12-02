import { describe, expect, it } from 'vitest';

import { FAKE_USER_ROW, toUserRecordForTest } from './users-test-helpers.ts';

describe('用户仓储返回对象', () => {
  it('不包含 password_hash 字段', () => {
    const record = toUserRecordForTest(FAKE_USER_ROW);
    expect(Object.keys(record).sort()).toEqual(
      [
        'createdAt',
        'displayName',
        'id',
        'idCardLast6',
        'isActive',
        'isPlatformAdmin',
        'mustChangePassword',
        'phone',
        'tokenVersion',
        'updatedAt',
      ].sort(),
    );
    expect(record).not.toHaveProperty('password_hash');
    expect(record).not.toHaveProperty('passwordHash');
  });
});