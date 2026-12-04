/**
 * F-91-3 共用重置入口的兼容性断言（不依赖数据库）。
 *
 * `resetUserPassword` 为平台复核新增了可选的 `beforeReset`；本文件只证明
 * 原调用方（公司端路由、CLI）不传该字段时的调用形状仍可编译并可赋值，
 * 不改既有 `users.test.ts` 或任何重置集成用例。
 */

import { describe, expect, it } from 'vitest';

import type { PasswordHashPolicy } from '../auth/password.ts';
import type { Db } from './db.ts';
import { resetUserPassword, type ResetUserPasswordInput } from './users.ts';

/** 改动前的原调用入参形状：不包含 `beforeReset`。 */
interface OriginalResetUserPasswordInput {
  readonly targetUserId: string;
  readonly actorUserId: string | null;
  readonly passwordPolicy: PasswordHashPolicy;
  readonly ipAddress: string | null;
  readonly eventType?: 'password_reset' | 'password_reset_cli';
}

const FAKE_POLICY: PasswordHashPolicy = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

describe('resetUserPassword 原调用兼容性', () => {
  it('不传 beforeReset 时仍满足原函数签名（额外参数为可选）', () => {
    const original: OriginalResetUserPasswordInput = {
      targetUserId: '00000000-0000-4000-8000-000000000000',
      actorUserId: null,
      passwordPolicy: FAKE_POLICY,
      ipAddress: null,
    };

    // 编译期断言：接受原入参的函数类型可直接指向新实现，说明增量字段是可选。
    const callableWithOriginalInput: (
      db: Db,
      input: OriginalResetUserPasswordInput,
    ) => Promise<{ readonly temporaryPassword: string }> = resetUserPassword;
    expect(callableWithOriginalInput).toBe(resetUserPassword);
    expect(original).not.toHaveProperty('beforeReset');

    // 新接口本身也接受不带 beforeReset 的调用，且该字段确实可选。
    const withoutHook: ResetUserPasswordInput = {
      targetUserId: original.targetUserId,
      actorUserId: original.actorUserId,
      passwordPolicy: original.passwordPolicy,
      ipAddress: original.ipAddress,
    };
    expect(withoutHook.beforeReset).toBeUndefined();
  });
});