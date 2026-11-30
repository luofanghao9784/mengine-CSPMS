/**
 * F-58 施工人员数据层纯函数用例：脱敏视图与修改权限口径。
 */

import { describe, expect, it } from 'vitest';

import {
  canModifyQualificationPersonnel,
  maskQualificationPersonnel,
  type QualificationPersonnelRecord,
} from './qualification-personnel.ts';

function makeRecord(overrides: Partial<QualificationPersonnelRecord> = {}): QualificationPersonnelRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    projectId: '33333333-3333-4333-8333-333333333333',
    sourceRecordId: '44444444-4444-4444-8444-444444444444',
    sourceCreatedByUserId: '55555555-5555-4555-8555-555555555555',
    sourceCreatedByMe: true,
    position: '木工（测试）',
    name: '测试-人员甲（演示）',
    phone: '19900001111',
    idCard: '11010119900101001X',
    certName: '岗位证书（测试）',
    certNo: 'TES-P-001（测试）',
    validUntil: '2027-12-31',
    handlingStatus: null,
    leaveTime: null,
    createdAt: new Date('2026-11-30T02:00:00.000Z'),
    updatedAt: new Date('2026-11-30T02:00:00.000Z'),
    ...overrides,
  };
}

describe('F-58 施工人员脱敏视图', () => {
  it('外部成员视图遮罩电话与身份证号，其余字段原样保留', () => {
    const masked = maskQualificationPersonnel(makeRecord());
    expect(masked.phone).toBe('199****1111');
    expect(masked.idCard).toBe('************01001X');
    expect(masked.name).toBe('测试-人员甲（演示）');
    expect(masked.certNo).toBe('TES-P-001（测试）');
  });

  it('空电话与空身份证号保持 null，不显示占位文字', () => {
    const masked = maskQualificationPersonnel(makeRecord({ phone: null, idCard: null }));
    expect(masked.phone).toBeNull();
    expect(masked.idCard).toBeNull();
  });
});

describe('F-58 修改人员权限口径', () => {
  it('有 update_any 可改他人来源的人员', () => {
    expect(
      canModifyQualificationPersonnel(makeRecord(), {
        userId: '99999999-9999-4999-8999-999999999999',
        permissions: ['project.record.update_any'],
      }),
    ).toBe(true);
  });

  it('只有 update_own 时仅可改本人来源的人员', () => {
    const record = makeRecord();
    expect(
      canModifyQualificationPersonnel(record, {
        userId: record.sourceCreatedByUserId ?? '',
        permissions: ['project.record.update_own'],
      }),
    ).toBe(true);
    expect(
      canModifyQualificationPersonnel(record, {
        userId: '99999999-9999-4999-8999-999999999999',
        permissions: ['project.record.update_own'],
      }),
    ).toBe(false);
  });

  it('来源记录已删除（归属为空）时只有 update_any 可改', () => {
    const record = makeRecord({ sourceRecordId: null, sourceCreatedByUserId: null });
    expect(
      canModifyQualificationPersonnel(record, {
        userId: '55555555-5555-4555-8555-555555555555',
        permissions: ['project.record.update_own'],
      }),
    ).toBe(false);
    expect(
      canModifyQualificationPersonnel(record, {
        userId: '99999999-9999-4999-8999-999999999999',
        permissions: ['project.record.update_any'],
      }),
    ).toBe(true);
  });
});