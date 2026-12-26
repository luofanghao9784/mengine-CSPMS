/**
 * 验收情况分组（F-41）。
 *
 * 施工机械设备进场验收单独一套字段；安全验收、检验批·分项工程验收、
 * 分部工程验收、单位工程验收共用同一套验收字段（可共用一个 schema 工厂）。
 * F-53 新增 `acceptance / hazard` 危大工程验收，字段按立达接口。
 */

import { z } from 'zod';

import {
  LONG_TEXT_MAX_LENGTH,
  dateField,
  datetimeField,
  decimalField,
  optionalDateField,
  optionalDatetimeField,
  optionalLongTextField,
  optionalTextField,
  selectField,
  textField,
} from './fields.ts';
import { contentText } from './summary.ts';
import type {
  DailyRecordContent,
  DailyRecordGroupModule,
  DailyRecordUploadField,
} from './types.ts';

export const EQUIPMENT_CONCLUSION_OPTIONS = [
  { value: 'approved', label: '同意进场' },
  { value: 'rejected', label: '不同意进场' },
] as const;

export const ACCEPTANCE_RESULT_OPTIONS = [
  { value: 'pass', label: '通过' },
  { value: 'fail', label: '不通过' },
] as const;

const CONCLUSION_VALUES = ['approved', 'rejected'] as const;
const RESULT_VALUES = ['pass', 'fail'] as const;

const conclusionLabel = (value: string): string =>
  EQUIPMENT_CONCLUSION_OPTIONS.find((option) => option.value === value)?.label ?? value;

const resultLabel = (value: string): string =>
  ACCEPTANCE_RESULT_OPTIONS.find((option) => option.value === value)?.label ?? value;

const equipmentEntrySchema = z
  .object({
    equipmentName: textField(),
    usagePart: optionalTextField(),
    annualInspectionUntil: optionalDateField(),
    specification: optionalTextField(),
    quantity: decimalField(),
    unit: textField({ maxLength: 20 }),
    manufacturer: optionalTextField(),
    ownerUnit: optionalTextField(),
    installUnit: optionalTextField(),
    applicantUnit: textField(),
    acceptor: textField(),
    entryDate: dateField(),
    acceptanceDate: optionalDateField(),
    nextCheckDate: optionalDateField(),
    exitDate: optionalDateField(),
    conclusion: selectField(CONCLUSION_VALUES),
    rejectReason: optionalTextField(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.nextCheckDate !== undefined && value.nextCheckDate < value.entryDate) {
      context.addIssue({
        code: 'custom',
        path: ['nextCheckDate'],
        message: '下次检查日期不得早于进场日期',
      });
    }
    if (value.exitDate !== undefined && value.exitDate < value.entryDate) {
      context.addIssue({
        code: 'custom',
        path: ['exitDate'],
        message: '退场日期不得早于进场日期',
      });
    }
    const rejectReason = value.rejectReason ?? '';
    if (value.conclusion === 'rejected' && rejectReason.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['rejectReason'],
        message: '审核结论为不同意进场时必须填写不同意原因',
      });
    }
    if (value.conclusion === 'approved' && rejectReason.length > 0) {
      context.addIssue({
        code: 'custom',
        path: ['rejectReason'],
        message: '审核结论为同意进场时不同意原因必须为空',
      });
    }
  });

const acceptanceSchema = z
  .object({
    workName: textField(),
    part: textField(),
    applicantUnit: textField(),
    acceptors: textField(),
    acceptedAt: datetimeField(),
    result: selectField(RESULT_VALUES),
    issues: optionalLongTextField(),
    rectificationRequirement: optionalTextField(),
    rectificationStatus: optionalTextField(),
    reminderTime: optionalDatetimeField(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.result === 'fail' && (value.issues ?? '').length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['issues'],
        message: '验收结果为不通过时必须填写存在问题及处理情况',
      });
    }
  });

function equipmentEntrySummary(content: DailyRecordContent): string {
  return `${contentText(content, 'equipmentName')}｜${contentText(content, 'quantity')}${contentText(content, 'unit')}｜${contentText(content, 'applicantUnit')}｜${conclusionLabel(contentText(content, 'conclusion'))}`;
}

function acceptanceSummary(content: DailyRecordContent): string {
  return `${contentText(content, 'workName')}｜${contentText(content, 'part')}｜结果：${resultLabel(contentText(content, 'result'))}`;
}

export const HAZARD_ACCEPTANCE_RESULT_OPTIONS = [
  { value: 'pass', label: '验收通过' },
  { value: 'fail', label: '验收不通过' },
] as const;

const HAZARD_RESULT_VALUES = ['pass', 'fail'] as const;

const hazardResultLabel = (value: string): string =>
  HAZARD_ACCEPTANCE_RESULT_OPTIONS.find((option) => option.value === value)?.label ?? value;

const hazardAcceptanceSchema = z
  .object({
    hazardId: z.string().uuid(),
    hazardLabel: optionalTextField({ maxLength: LONG_TEXT_MAX_LENGTH }),
    part: textField(),
    inspectionUnit: optionalTextField(),
    inspector: optionalTextField(),
    acceptanceTime: optionalDatetimeField(),
    acceptanceResult: selectField(HAZARD_RESULT_VALUES).optional(),
    existingProblem: optionalLongTextField(),
    rectificationRequirements: optionalTextField(),
  })
  .strict();

function hazardAcceptanceSummary(content: DailyRecordContent): string {
  return `${contentText(content, 'hazardLabel')}｜${contentText(content, 'part')}｜${hazardResultLabel(contentText(content, 'acceptanceResult'))}`;
}

/**
 * F-71 分部/单位工程验收专用上传字段（立达前端源码核对的键名、标签与目录）。
 * 立达这两张表没有公共尾部「上传文件:」，尾部能力见下面的 `tail`。
 */
const DIVISION_UPLOADS: readonly DailyRecordUploadField[] = [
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
  { code: 'meeting_minutes', label: '会议纪要', kind: 'file', max: 3, archiveFolderCode: 'f32' },
  { code: 'rectification_reply', label: '整改回复', kind: 'file', max: 3, archiveFolderCode: 'f33' },
];

const UNIT_UPLOADS: readonly DailyRecordUploadField[] = [
  {
    code: 'engineering_quality_assessment_report',
    label: '工程质量评估报告',
    kind: 'file',
    max: 3,
    archiveFolderCode: null,
  },
  { code: 'acceptance_plan', label: '验收方案', kind: 'file', max: 3, archiveFolderCode: 'f36' },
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
  { code: 'meeting_minutes', label: '会议纪要', kind: 'file', max: 3, archiveFolderCode: 'f39' },
  { code: 'rectification_reply', label: '整改回复', kind: 'file', max: 3, archiveFolderCode: 'f40' },
  { code: 'archiv', label: '备案表', kind: 'file', max: 3, archiveFolderCode: null },
];

/** F-71 立达这两张表没有公共尾部「上传文件:」，其余三项保持。 */
const ACCEPTANCE_DIVISION_TAIL = {
  noticeForm: true,
  files: false,
  images: true,
  watermark: true,
} as const;

export const acceptanceGroup: DailyRecordGroupModule = {
  code: 'acceptance',
  label: '验收情况',
  subTypes: [
    {
      code: 'equipment_entry',
      label: '施工机械设备进场验收',
      schema: equipmentEntrySchema,
      summary: equipmentEntrySummary,
    },
    {
      code: 'safety',
      label: '安全验收',
      schema: acceptanceSchema,
      summary: acceptanceSummary,
    },
    {
      code: 'inspection_lot',
      label: '检验批·分项工程验收',
      schema: acceptanceSchema,
      summary: acceptanceSummary,
    },
    {
      code: 'division',
      label: '分部工程验收',
      schema: acceptanceSchema,
      summary: acceptanceSummary,
      uploads: DIVISION_UPLOADS,
      tail: ACCEPTANCE_DIVISION_TAIL,
    },
    {
      code: 'unit',
      label: '单位工程验收',
      schema: acceptanceSchema,
      summary: acceptanceSummary,
      uploads: UNIT_UPLOADS,
      tail: ACCEPTANCE_DIVISION_TAIL,
    },
    {
      code: 'hazard',
      label: '危大工程验收',
      schema: hazardAcceptanceSchema,
      summary: hazardAcceptanceSummary,
    },
  ],
};