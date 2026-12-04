/**
 * F-91-5 平台编辑用户请求体与掩码判定单测（纯 schema，不需要数据库）。
 *
 * 覆盖：必须带资料版本与成员关系快照、至少一项可编辑字段、手机号去空白/拒内部空白、
 * 掩码值判定、姓名去首尾空白、角色三档、证件尾号「不改/清空」、多余字段一律 400。
 */

import { describe, expect, it } from 'vitest';

import { nextUniqueTestPhone } from '../data/test-phone.ts';
import {
  platformUserEditBodySchema,
  platformUserEditHasEditableField,
  platformUserEditPhoneIsMasked,
} from './platform-user-edit.ts';

const UPDATED_AT = '2026-12-05T06:00:00.123Z';

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: '测试-F91-5-改名（测试）',
    updatedAt: UPDATED_AT,
    rowSnapshot: { roleCode: 'company_user', active: true },
    ...overrides,
  };
}

describe('platformUserEditBodySchema', () => {
  it('最小合法体：姓名 + 资料版本 + 成员关系快照', () => {
    const parsed = platformUserEditBodySchema.safeParse(validBody());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.name).toBe('测试-F91-5-改名（测试）');
    expect(parsed.data.phone).toBeUndefined();
    expect(parsed.data.idCardLast6).toBeUndefined();
    expect(parsed.data.roleCode).toBeUndefined();
    expect(parsed.data.active).toBeUndefined();
    expect(parsed.data.acknowledgeGlobalEffect).toBeUndefined();
  });

  it('必须带更新的资料版本与成员关系快照', () => {
    const noUpdatedAt = validBody();
    delete noUpdatedAt.updatedAt;
    expect(platformUserEditBodySchema.safeParse(noUpdatedAt).success).toBe(false);

    const noSnapshot = validBody();
    delete noSnapshot.rowSnapshot;
    expect(platformUserEditBodySchema.safeParse(noSnapshot).success).toBe(false);

    expect(
      platformUserEditBodySchema.safeParse(
        validBody({ rowSnapshot: { roleCode: 'company_user' } }),
      ).success,
    ).toBe(false);
    expect(
      platformUserEditBodySchema.safeParse(
        validBody({ rowSnapshot: { active: true } }),
      ).success,
    ).toBe(false);
    expect(
      platformUserEditBodySchema.safeParse(
        validBody({ rowSnapshot: { roleCode: 'company_user', active: true, extra: 1 } }),
      ).success,
    ).toBe(false);

    for (const updatedAt of ['2026-12-05 06:00:00', 'not-a-date']) {
      expect(platformUserEditBodySchema.safeParse(validBody({ updatedAt })).success, updatedAt).toBe(
        false,
      );
    }
  });

  it('手机号去首尾空白、拒内部空白；掩码值由路由判定拒绝', () => {
    const phone = nextUniqueTestPhone();
    const parsed = platformUserEditBodySchema.safeParse(validBody({ phone: `  ${phone}  ` }));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.phone).toBe(phone);
      expect(platformUserEditPhoneIsMasked(parsed.data.phone ?? '')).toBe(false);
    }

    const withSpace = `${phone.slice(0, 4)} ${phone.slice(4)}`;
    expect(platformUserEditBodySchema.safeParse(validBody({ phone: withSpace })).success).toBe(
      false,
    );

    // 掩码值本身能通过普通字符串校验，必须由专用判定拒绝。
    const masked = `${phone.slice(0, 3)}****${phone.slice(-4)}`;
    const maskedParsed = platformUserEditBodySchema.safeParse(validBody({ phone: masked }));
    expect(maskedParsed.success).toBe(true);
    expect(platformUserEditPhoneIsMasked(masked)).toBe(true);
  });

  it('姓名去首尾空白；空姓名交给路由按 PC-48 B4 文案拒绝', () => {
    const parsed = platformUserEditBodySchema.safeParse(validBody({ name: '  测试-姓名（测试）  ' }));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.name).toBe('测试-姓名（测试）');
    }
    expect(platformUserEditBodySchema.safeParse(validBody({ name: '   ' })).success).toBe(true);
  });

  it('角色只允许三档公司角色，管理员/owner 一律 400', () => {
    for (const roleCode of ['company_special', 'company_user', 'company_readonly']) {
      expect(platformUserEditBodySchema.safeParse(validBody({ roleCode })).success, roleCode).toBe(
        true,
      );
    }
    for (const roleCode of ['company_admin', 'owner', '', null]) {
      expect(
        platformUserEditBodySchema.safeParse(validBody({ roleCode })).success,
        String(roleCode),
      ).toBe(false);
    }
  });

  it('证件尾号：不改（缺省）、清空（null）、六位数字三种写法可区分', () => {
    const missing = platformUserEditBodySchema.safeParse(validBody());
    expect(missing.success).toBe(true);
    if (missing.success) {
      expect(missing.data.idCardLast6).toBeUndefined();
    }

    const cleared = platformUserEditBodySchema.safeParse(validBody({ idCardLast6: null }));
    expect(cleared.success).toBe(true);
    if (cleared.success) {
      expect(cleared.data.idCardLast6).toBeNull();
    }

    const changed = platformUserEditBodySchema.safeParse(validBody({ idCardLast6: '123456' }));
    expect(changed.success).toBe(true);
    if (changed.success) {
      expect(changed.data.idCardLast6).toBe('123456');
    }

    for (const idCardLast6 of ['12345', '1234567', '12a456', '']) {
      expect(
        platformUserEditBodySchema.safeParse(validBody({ idCardLast6 })).success,
        idCardLast6,
      ).toBe(false);
    }
  });

  it('active / acknowledgeGlobalEffect 只接受布尔值', () => {
    for (const active of [true, false]) {
      expect(platformUserEditBodySchema.safeParse(validBody({ active })).success, String(active)).toBe(
        true,
      );
    }
    for (const active of ['true', 1, null]) {
      expect(platformUserEditBodySchema.safeParse(validBody({ active })).success, String(active)).toBe(
        false,
      );
    }
    expect(
      platformUserEditBodySchema.safeParse(validBody({ acknowledgeGlobalEffect: true })).success,
    ).toBe(true);
    expect(
      platformUserEditBodySchema.safeParse(validBody({ acknowledgeGlobalEffect: 'yes' })).success,
    ).toBe(false);
  });

  it('多余字段一律 400（口令、所属公司、平台标记、owner、管理员角色、启停确认）', () => {
    for (const extra of [
      { password: '测试-不该接收的口令' },
      { temporaryPassword: '测试-不该接收的口令' },
      { tenantId: '00000000-0000-4000-8000-000000000001' },
      { isPlatformAdmin: true },
      { isOwner: true },
      { roleId: '00000000-0000-4000-8000-000000000002' },
      { confirmEnableAccount: true },
    ]) {
      expect(
        platformUserEditBodySchema.safeParse(validBody(extra)).success,
        JSON.stringify(extra),
      ).toBe(false);
    }
  });
});

describe('platformUserEditHasEditableField', () => {
  it('只有并发校验字段和确认位不算可编辑字段', () => {
    expect(platformUserEditHasEditableField({})).toBe(false);
    expect(platformUserEditHasEditableField({ name: undefined })).toBe(false);
  });

  it('任一项可编辑字段存在即可', () => {
    expect(platformUserEditHasEditableField({ name: '测试-姓名（测试）' })).toBe(true);
    expect(platformUserEditHasEditableField({ phone: nextUniqueTestPhone() })).toBe(true);
    expect(platformUserEditHasEditableField({ idCardLast6: null })).toBe(true);
    expect(platformUserEditHasEditableField({ roleCode: 'company_user' })).toBe(true);
    expect(platformUserEditHasEditableField({ active: false })).toBe(true);
  });
});