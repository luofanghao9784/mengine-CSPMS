/**
 * 验收情况分组（F-41）。
 *
 * 施工机械设备进场验收单独一套字段；安全验收、检验批·分项工程验收、
 * 分部工程验收、单位工程验收共用同一套验收字段（可共用一个 schema 工厂）。
 * 危大工程验收在前端显示为禁用并标「待接入」，后端不登记该子类型。
 */

import { z } from 'zod';

import {
  dateField,
  datetimeField,
  decimalField,
  optionalDateField,
  optionalLongTextField,
  optionalTextField,
  selectField,
  textField,
} from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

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
    specification: optionalTextField(),
    quantity: decimalField(),
    unit: textField({ maxLength: 20 }),
    manufacturer: optionalTextField(),
    ownerUnit: optionalTextField(),
    installUnit: optionalTextField(),
    applicantUnit: textField(),
    acceptor: textField(),
    entryDate: dateField(),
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
    },
    {
      code: 'unit',
      label: '单位工程验收',
      schema: acceptanceSchema,
      summary: acceptanceSummary,
    },
  ],
};