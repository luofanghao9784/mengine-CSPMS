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
  dailyRecordTailCapability,
  dailyRecordUploadFields,
  disallowedDailyRecordTailItems,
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

  it('F-70 尾部能力例外与立达口径逐条一致，其余子表单四项全有', () => {
    const exceptions = Object.fromEntries(
      DAILY_RECORD_GROUP_MODULES.flatMap((group) =>
        group.subTypes
          .filter((subType) => subType.tail !== undefined)
          .map((subType) => [`${group.code}.${subType.code}`, subType.tail])),
    );
    // 前端 `apps/web/src/components/daily-records/catalog-groups/` 用同一张期望表锁定，防止两边漂移。
    expect(exceptions).toEqual({
      'payment_claim.investment_advice': {
        noticeForm: false,
        files: false,
        images: false,
        watermark: false,
      },
      'check.periodic': {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      'check.special': {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      'check.external': {
        noticeForm: true,
        files: false,
        images: false,
        watermark: true,
      },
      'check.migrant_worker': {
        noticeForm: false,
        files: false,
        images: false,
        watermark: false,
      },
      'material_inspection.entry': {
        noticeForm: true,
        files: true,
        images: false,
        watermark: true,
      },
      'other.summary': {
        noticeForm: false,
        files: true,
        images: true,
        watermark: true,
      },
      'acceptance.division': {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      'acceptance.unit': {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      'review.personnel_qualification': {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      'review.construction_plan': {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
    });
    expect(dailyRecordTailCapability('inspection', 'quality')).toEqual({
      noticeForm: true,
      files: true,
      images: true,
      watermark: true,
    });
    expect(dailyRecordTailCapability('unknown', 'unknown')).toEqual({
      noticeForm: true,
      files: true,
      images: true,
      watermark: true,
    });
  });

  it('F-70 不支持的尾部项只在非空时拒绝，空值与缺省放行', () => {
    expect(
      disallowedDailyRecordTailItems('payment_claim', 'investment_advice', {
        notice: { reason: '演示（测试）' },
      }),
    ).toEqual(['工作联系单 / 通知单']);
    expect(
      disallowedDailyRecordTailItems('check', 'external', { fileIds: ['11111111-1111-4111-8111-111111111111'] }),
    ).toEqual(['上传文件']);
    expect(
      disallowedDailyRecordTailItems('material_inspection', 'entry', {
        imageIds: ['11111111-1111-4111-8111-111111111111'],
      }),
    ).toEqual(['上传图片']);
    expect(
      disallowedDailyRecordTailItems('check', 'migrant_worker', { watermark: '演示水印（测试）' }),
    ).toEqual(['水印内容']);
    // F-73 纠正 F-70：农民工专项检查没有公共尾部「上传文件」，上传走表单自带上传框。
    expect(
      disallowedDailyRecordTailItems('check', 'migrant_worker', {
        fileIds: ['11111111-1111-4111-8111-111111111111'],
      }),
    ).toEqual(['上传文件']);
    expect(
      disallowedDailyRecordTailItems('payment_claim', 'investment_advice', {
        contactForm: null,
        notice: null,
        fileIds: [],
        imageIds: [],
        watermark: null,
      }),
    ).toEqual([]);
    expect(
      disallowedDailyRecordTailItems('payment_claim', 'investment_advice', { watermark: '   ' }),
    ).toEqual([]);
    expect(
      disallowedDailyRecordTailItems('inspection', 'quality', {
        notice: { reason: '演示（测试）' },
        fileIds: ['11111111-1111-4111-8111-111111111111'],
        imageIds: ['22222222-2222-4222-8222-222222222222'],
        watermark: '演示水印（测试）',
      }),
    ).toEqual([]);
  });

  it('F-71/F-73 专用上传字段与立达口径逐条一致，其余子表单没有', () => {
    const allUploads = Object.fromEntries(
      DAILY_RECORD_GROUP_MODULES.flatMap((group) =>
        'pending' in group
          ? []
          : group.subTypes
            .filter((subType) => (subType.uploads?.length ?? 0) > 0)
            .map((subType) => [`${group.code}.${subType.code}`, subType.uploads]),
      ),
    );
    expect(allUploads).toEqual({
      'acceptance.division': [
        {
          code: 'engineering_quality_assessment_report',
          label: '质量评估报告、验收方案',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f29',
        },
        {
          code: 'inspection_report',
          label: '验收报验资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f30',
        },
        {
          code: 'acceptance_record_form_of_the_supervisory_department',
          label: '主管部门验收记录单',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f31',
        },
        {
          code: 'meeting_minutes',
          label: '会议纪要',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f32',
        },
        {
          code: 'rectification_reply',
          label: '整改回复',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f33',
        },
      ],
      'acceptance.unit': [
        {
          code: 'engineering_quality_assessment_report',
          label: '工程质量评估报告',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'acceptance_plan',
          label: '验收方案',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f36',
        },
        {
          code: 'acceptance_reporting_material',
          label: '验收报验资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f37',
        },
        {
          code: 'supervisory_department_acceptance_record',
          label: '主管部门验收记录单',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f38',
        },
        {
          code: 'meeting_minutes',
          label: '会议纪要',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f39',
        },
        {
          code: 'rectification_reply',
          label: '整改回复',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f40',
        },
        { code: 'archiv', label: '备案表', kind: 'file', max: 3, archiveFolderCode: null },
      ],
      'review.personnel_qualification': [
        {
          code: 'system_roster',
          label: '上传系统花名册文件',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'original_roster',
          label: '上传原始花名册文件',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'qualification_verification_of_unit_personnel',
          label: '人员资格报审表及报审资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f71',
        },
        {
          code: 'statistics_of_construction_personnel',
          label: '施工人员统计表',
          kind: 'file',
          max: 3,
          archiveFolderCode: 'f72',
        },
      ],
      'review.construction_plan': [
        {
          code: 'organization_design_review',
          label: '施工组织设计审验记录表及报审资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'non_major_construction_plan_review',
          label: '施工方案(非危大)审验记录表及报审资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'project_start_review',
          label: '工程开工报审表及报审资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'project_resume_review',
          label: '工程复工报审表及报审资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'inspection_plan_review',
          label: '施工检测计划、检测方案审验记录表及报审资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'schedule_plan_review',
          label: '施工进度计划报审表及报审资料',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
      ],
      'check.external': [
        {
          code: 'external_check_record',
          label: '上传外部检查记录',
          kind: 'image',
          max: Number.POSITIVE_INFINITY,
          archiveFolderCode: 'f99',
        },
        {
          code: 'sign_in_photos',
          label: '上传检查签到表及人员照片',
          kind: 'image',
          max: Number.POSITIVE_INFINITY,
          archiveFolderCode: null,
        },
      ],
      'check.migrant_worker': [
        {
          code: 'real_name_roster',
          label: '上传农民工实名制花名册',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'attendance_record',
          label: '上传实名制通道打卡记录',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'spot_check_form',
          label: '上传农民工现场抽查表',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
        {
          code: 'other_check_record',
          label: '上传其他检查记录',
          kind: 'file',
          max: 3,
          archiveFolderCode: null,
        },
      ],
    });
    expect(dailyRecordUploadFields('inspection', 'quality')).toEqual([]);
    expect(dailyRecordUploadFields('acceptance', 'safety')).toEqual([]);
    expect(dailyRecordUploadFields('review', 'company_qualification')).toEqual([]);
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