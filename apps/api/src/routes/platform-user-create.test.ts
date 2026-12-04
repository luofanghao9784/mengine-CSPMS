/**
 * F-91-2 平台创建用户请求体单测（纯 schema，不需要数据库）。
 *
 * 覆盖：公司必选且为 UUID、手机号去首尾空白并拒内部空白、姓名去首尾空白且空值交给
 * 路由给出 PC-48 B4 文案、角色只允许三档公司角色、证件后 6 位可选/可空、
 * 多余字段（平台标记/owner/口令/company_admin 等）一律 400。
 */

import { describe, expect, it } from 'vitest';

import { nextUniqueTestPhone } from '../data/test-phone.ts';
import {
  platformUserCreateBodySchema,
  platformUserCreatePhoneSchema,
  platformUserNameMissing,
} from './platform-user-create.ts';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tenantId: TENANT_ID,
    phone: nextUniqueTestPhone(),
    name: '测试-F91-2-新用户（测试）',
    roleCode: 'company_user',
    ...overrides,
  };
}

describe('platformUserCreatePhoneSchema', () => {
  it('去首尾空白后保留 3–20 位，并拒绝任何内部空白', () => {
    const phone = nextUniqueTestPhone();
    const parsed = platformUserCreatePhoneSchema.safeParse(`  ${phone}  `);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toBe(phone);
    }

    for (const value of [
      `${phone.slice(0, 4)} ${phone.slice(4)}`,
      `${phone.slice(0, 4)}\t${phone.slice(4)}`,
      `${phone.slice(0, 4)}\n${phone.slice(4)}`,
    ]) {
      expect(platformUserCreatePhoneSchema.safeParse(value).success, JSON.stringify(value)).toBe(
        false,
      );
    }

    expect(platformUserCreatePhoneSchema.safeParse('12').success).toBe(false);
    expect(platformUserCreatePhoneSchema.safeParse('1'.repeat(21)).success).toBe(false);
  });
});

describe('platformUserCreateBodySchema', () => {
  it('合法请求去首尾空白、active 默认启用、证件尾号可选或为 null', () => {
    const phone = nextUniqueTestPhone();
    const parsed = platformUserCreateBodySchema.safeParse(
      validBody({ phone: `  ${phone}  `, name: '  测试-F91-2-新用户（测试）  ' }),
    );
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.phone).toBe(phone);
    expect(parsed.data.name).toBe('测试-F91-2-新用户（测试）');
    expect(parsed.data.active).toBe(true);
    expect(parsed.data.idCardLast6).toBeUndefined();

    for (const idCardLast6 of ['123456', null]) {
      const withId = platformUserCreateBodySchema.safeParse(validBody({ idCardLast6 }));
      expect(withId.success, String(idCardLast6)).toBe(true);
    }
    for (const idCardLast6 of ['12345', '1234567', '12a456', '']) {
      expect(platformUserCreateBodySchema.safeParse(validBody({ idCardLast6 })).success).toBe(false);
    }
  });

  it('姓名去首尾空白后为空，交给路由按「真实姓名未输入」拒绝', () => {
    for (const name of [undefined, '', '   ']) {
      const body = validBody();
      if (name === undefined) {
        delete body.name;
      } else {
        body.name = name;
      }
      const parsed = platformUserCreateBodySchema.safeParse(body);
      expect(parsed.success, JSON.stringify(name)).toBe(true);
      if (parsed.success) {
        expect(platformUserNameMissing(parsed.data.name), JSON.stringify(name)).toBe(true);
      }
    }
    expect(platformUserNameMissing('测试-F91-2-姓名（测试）')).toBe(false);
  });

  it('角色只允许 company_special / company_user / company_readonly', () => {
    for (const roleCode of ['company_special', 'company_user', 'company_readonly']) {
      expect(platformUserCreateBodySchema.safeParse(validBody({ roleCode })).success, roleCode).toBe(
        true,
      );
    }
    for (const roleCode of ['company_admin', 'owner', '', null]) {
      expect(platformUserCreateBodySchema.safeParse(validBody({ roleCode })).success, String(roleCode)).toBe(
        false,
      );
    }
  });

  it('公司必须是 UUID；多余字段一律拒绝（平台标记、owner、口令、管理员角色等）', () => {
    expect(platformUserCreateBodySchema.safeParse(validBody({ tenantId: 'not-a-uuid' })).success).toBe(
      false,
    );

    for (const extra of [
      { isPlatformAdmin: true },
      { isOwner: true },
      { password: '测试-不该接收的口令' },
      { temporaryPassword: '测试-不该接收的口令' },
    ]) {
      expect(platformUserCreateBodySchema.safeParse(validBody(extra)).success, JSON.stringify(extra)).toBe(
        false,
      );
    }
  });

  it('active 只接受布尔值', () => {
    for (const active of [true, false]) {
      expect(platformUserCreateBodySchema.safeParse(validBody({ active })).success, String(active)).toBe(
        true,
      );
    }
    for (const active of ['true', 1, null]) {
      expect(platformUserCreateBodySchema.safeParse(validBody({ active })).success, String(active)).toBe(
        false,
      );
    }
  });
});