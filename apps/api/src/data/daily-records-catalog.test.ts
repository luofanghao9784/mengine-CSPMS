/**
 * F-40 后端注册表单元用例：分组/子类型代码必须与迁移 CHECK 清单一致。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { dailyRecordTypeLabel } from './approvals.ts';
import {
  DAILY_RECORD_GROUP_CODES,
  DAILY_RECORD_GROUP_MODULES,
  DAILY_RECORD_SUB_TYPES,
  DAILY_RECORD_SUMMARY_MAX_LENGTH,
  buildDailyRecordSummary,
  dailyRecordGroupLabel,
  dailyRecordSubTypeLabel,
  parseDailyRecordContent,
} from './daily-records-catalog.ts';

const MIGRATION_SQL = readFileSync(
  path.resolve(
    import.meta.dirname,
    '..',
    '..',
    'prisma',
    'migrations',
    '20261203010000_f53_hazard_record_subtypes',
    'migration.sql',
  ),
  'utf8',
);

function migrationCheckEntries(): Array<{ code: string; subTypes: string[] }> {
  return [...MIGRATION_SQL.matchAll(/\(group_code = '([^']+)' AND sub_type IN \(([^)]*)\)\)/gu)]
    .map((match) => ({
      code: match[1] ?? '',
      subTypes: [...(match[2] ?? '').matchAll(/'([^']+)'/gu)].map((item) => item[1] ?? ''),
    }));
}

const MATERIAL_CONTENT = {
  category: 'material',
  name: '演示钢筋（测试）',
  usagePart: '3# 楼 5 层（测试）',
  quantity: '12.50',
  unit: '吨',
  meetsDesign: true,
  entryApproved: true,
  acceptor: '测试-验收人（演示）',
  acceptedAt: '2026-11-30T10:30',
};

const WITNESS_CONTENT = {
  sampleName: '演示钢筋（测试）',
  samplingPart: '3# 楼 5 层（测试）',
  quantity: '3.00',
  unit: '组',
  witness: '测试-见证人（演示）',
  sampledAt: '2026-11-30T09:00',
  sentAt: '2026-11-30T10:00',
};

const PARALLEL_CONTENT = {
  testPart: '3# 楼 5 层（测试）',
  testItem: '钢筋保护层厚度（测试）',
  inspector: '测试-检验人（演示）',
  testContent: '抽测钢筋保护层厚度（测试）',
  result: 'pass',
};

describe('F-40 每日记录分组注册表', () => {
  it('12 个分组及其全部子类型与迁移 CHECK 清单一致', () => {
    expect(DAILY_RECORD_GROUP_CODES).toEqual([
      'construction',
      'inspection',
      'side_station',
      'material_inspection',
      'sampling',
      'review',
      'acceptance',
      'check',
      'meeting',
      'payment_claim',
      'document',
      'other',
    ]);
    expect(DAILY_RECORD_GROUP_MODULES).toHaveLength(12);
    expect(migrationCheckEntries()).toEqual(
      DAILY_RECORD_GROUP_MODULES.map((group) => ({
        code: group.code,
        subTypes: group.subTypes.map((subType) => subType.code),
      })),
    );
  });

  it('子类型注册表与解析失败口径一致', () => {
    expect(DAILY_RECORD_SUB_TYPES['side_station']).toEqual(['quality', 'safety', 'hazard']);
    expect(dailyRecordGroupLabel('review')).toBe('审查审核');
    expect(dailyRecordSubTypeLabel('review', 'construction_plan')).toBe('非危大施工方案审查');
    expect(parseDailyRecordContent('review', 'company_qualification', {})).toEqual({ ok: false });
    expect(parseDailyRecordContent('other', 'other', {})).toEqual({ ok: false });
  });

  it('两个新分组的 schema 与摘要按口径工作', () => {
    expect(parseDailyRecordContent('material_inspection', 'entry', MATERIAL_CONTENT).ok).toBe(true);
    expect(parseDailyRecordContent('sampling', 'witness', WITNESS_CONTENT).ok).toBe(true);
    expect(parseDailyRecordContent('sampling', 'parallel', PARALLEL_CONTENT).ok).toBe(true);

    expect(
      parseDailyRecordContent('material_inspection', 'entry', {
        ...MATERIAL_CONTENT,
        quantity: 12.5,
      }).ok,
    ).toBe(false);
    expect(
      parseDailyRecordContent('sampling', 'witness', {
        ...WITNESS_CONTENT,
        sentAt: '2026-11-30T08:00',
      }).ok,
    ).toBe(false);
    expect(
      parseDailyRecordContent('sampling', 'parallel', {
        ...PARALLEL_CONTENT,
        result: 'fail',
      }).ok,
    ).toBe(false);

    expect(buildDailyRecordSummary('material_inspection', 'entry', MATERIAL_CONTENT)).toBe(
      '材料｜演示钢筋（测试）｜3# 楼 5 层（测试）｜12.50吨｜同意进场：是',
    );
    expect(buildDailyRecordSummary('sampling', 'witness', WITNESS_CONTENT)).toBe(
      '演示钢筋（测试）｜3# 楼 5 层（测试）｜见证人：测试-见证人（演示）',
    );
    expect(
      buildDailyRecordSummary('sampling', 'parallel', { ...PARALLEL_CONTENT, result: 'fail' }),
    ).toBe('3# 楼 5 层（测试）｜钢筋保护层厚度（测试）｜结果：不合格');
  });

  it('摘要统一截断到 120 字', () => {
    const long = buildDailyRecordSummary('material_inspection', 'entry', {
      ...MATERIAL_CONTENT,
      name: '长'.repeat(300),
    });
    expect([...long].length).toBe(DAILY_RECORD_SUMMARY_MAX_LENGTH);
  });

  it('审批类型中文名从注册表取，未知代码回退「每日记录」', () => {
    expect(dailyRecordTypeLabel('material_inspection', 'entry')).toBe(
      '报验记录 / 材料、构配件、设备报验',
    );
    expect(dailyRecordTypeLabel('sampling', 'parallel')).toBe('见证取样和平行检验 / 平行检验');
    expect(dailyRecordTypeLabel('construction', 'progress')).toBe(
      '施工情况 / 工程施工进展情况',
    );
    expect(dailyRecordTypeLabel('unknown', 'unknown')).toBe('每日记录');
  });
});