/**
 * F-91-6 平台批量删除选中成员请求体与失败映射单测（纯函数，不需要数据库）。
 *
 * 覆盖：空批、超 50、恰好 50、非 UUID、非数组、缺字段、多余字段；
 * UUID 大小写去重归一；`PlatformUserStateError` 到既有错误码的安全映射。
 */

import { describe, expect, it } from 'vitest';

import {
  PlatformUserStateError,
  type PlatformUserStateErrorCode,
} from '../data/platform-user-state.ts';
import { ERROR_CODES } from '../errors.ts';
import {
  DUPLICATE_MEMBER_MESSAGE,
  PLATFORM_USER_BATCH_DELETE_MAX,
  batchDeleteFailureFor,
  batchDeleteMemberKey,
  platformUserBatchDeleteBodySchema,
} from './platform-user-batch-delete.ts';

const MEMBER_ID = '11111111-1111-4111-8111-111111111111';

function uuidAt(index: number): string {
  const suffix = index.toString(16).padStart(12, '0');
  return `22222222-2222-4222-8222-${suffix}`;
}

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { memberIds: [MEMBER_ID], ...overrides };
}

describe('platformUserBatchDeleteBodySchema', () => {
  it('接受 1 个与恰好 50 个 UUID，并保留输入顺序', () => {
    const single = platformUserBatchDeleteBodySchema.safeParse(validBody());
    expect(single.success).toBe(true);
    if (single.success) {
      expect(single.data.memberIds).toStrictEqual([MEMBER_ID]);
    }

    const fifty = Array.from({ length: PLATFORM_USER_BATCH_DELETE_MAX }, (_, index) =>
      uuidAt(index),
    );
    const parsed = platformUserBatchDeleteBodySchema.safeParse({ memberIds: fifty });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.memberIds).toStrictEqual(fifty);
    }
  });

  it('拒绝空数组、超过 50 个、非 UUID 元素与非数组', () => {
    expect(platformUserBatchDeleteBodySchema.safeParse({ memberIds: [] }).success).toBe(false);

    const fiftyOne = Array.from({ length: PLATFORM_USER_BATCH_DELETE_MAX + 1 }, (_, index) =>
      uuidAt(index),
    );
    expect(platformUserBatchDeleteBodySchema.safeParse({ memberIds: fiftyOne }).success).toBe(false);

    for (const memberIds of [
      [MEMBER_ID, 'not-a-uuid'],
      [MEMBER_ID, 42],
      [MEMBER_ID, null],
      MEMBER_ID,
      { 0: MEMBER_ID },
      null,
      undefined,
    ]) {
      expect(
        platformUserBatchDeleteBodySchema.safeParse({ memberIds }).success,
        JSON.stringify(memberIds),
      ).toBe(false);
    }
  });

  it('拒绝缺字段与多余字段，未知字段不会被忽略', () => {
    expect(platformUserBatchDeleteBodySchema.safeParse({}).success).toBe(false);
    expect(platformUserBatchDeleteBodySchema.safeParse(undefined).success).toBe(false);
    for (const extra of [
      { extra: true },
      { confirmEnableAccount: true },
      { memberId: MEMBER_ID },
      { password: '测试-不该接收的口令' },
    ]) {
      expect(
        platformUserBatchDeleteBodySchema.safeParse(validBody(extra)).success,
        JSON.stringify(extra),
      ).toBe(false);
    }
  });

  it('UUID 大小写都通过，去重键统一为小写', () => {
    const parsed = platformUserBatchDeleteBodySchema.safeParse({
      memberIds: [MEMBER_ID, MEMBER_ID.toUpperCase()],
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.memberIds).toStrictEqual([MEMBER_ID, MEMBER_ID.toUpperCase()]);
    expect(batchDeleteMemberKey(parsed.data.memberIds[0] ?? '')).toBe(
      batchDeleteMemberKey(parsed.data.memberIds[1] ?? ''),
    );
  });
});

describe('batchDeleteFailureFor', () => {
  function failureFor(code: PlatformUserStateErrorCode | 'unknownCode') {
    return batchDeleteFailureFor(
      new PlatformUserStateError(code as PlatformUserStateErrorCode, '测试-内部消息'),
    );
  }

  it('复用既有错误码并输出固定安全文案', () => {
    expect(failureFor('memberNotFound')).toStrictEqual({
      code: ERROR_CODES.notFound,
      message: '成员不存在',
    });
    expect(failureFor('targetForbidden')).toStrictEqual({
      code: ERROR_CODES.forbidden,
      message: '无权操作',
    });
    expect(failureFor('memberInactive')).toStrictEqual({
      code: ERROR_CODES.memberAlreadyInactive,
      message: '该成员已停用或已删除',
    });
    expect(failureFor('memberActive')).toStrictEqual({
      code: ERROR_CODES.memberAlreadyExists,
      message: '该成员已启用',
    });
    expect(failureFor('accountActivationRequiresConfirmation')).toStrictEqual({
      code: ERROR_CODES.accountDisabled,
      message: '该账号当前无法操作',
    });
  });

  it('未知业务码走安全兜底，不回显异常原文', () => {
    const fallback = failureFor('unknownCode');
    expect(fallback).toStrictEqual({
      code: ERROR_CODES.invalidRequest,
      message: '请求不合法',
    });
    expect(fallback.message).not.toContain('测试-内部消息');
  });

  it('重复 ID 使用固定文案与既有 INVALID_REQUEST', () => {
    expect(DUPLICATE_MEMBER_MESSAGE).toBe('重复的成员，已忽略');
    expect(ERROR_CODES.invalidRequest).toBe('INVALID_REQUEST');
  });
});