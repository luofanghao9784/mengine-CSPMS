/**
 * 审查审核分组（F-42）。
 *
 * 三个子类型共用 `group_code = review`：公司资质审查、人员资格审查、非危大施工方案审查。
 * “施工人员管理”依赖施工人员花名册批次，本任务只在注册表里占位，不在此实现。
 * 人员资格审查不收集身份证号（隐私口径未定），也不做花名册上传。
 */

import { z } from 'zod';

import {
  longTextField,
  optionalDateField,
  optionalTextField,
  selectField,
  tableField,
  textField,
  type TableColumnModule,
} from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

export const REVIEW_ITEM_RESULT_OPTIONS = [
  { value: 'conform', label: '符合' },
  { value: 'nonconform', label: '不符合' },
] as const;

const REVIEW_ITEM_RESULT_VALUES = ['conform', 'nonconform'] as const;

/** 三个子类型共用的审查/审核尾部字段。 */
const reviewTailShape = {
  reviewer: textField(),
  approver: textField(),
  conclusion: textField(),
};

const companyItemColumns: readonly TableColumnModule[] = [
  { id: 'itemName', label: '审查项', schema: textField() },
  { id: 'result', label: '结果', schema: selectField(REVIEW_ITEM_RESULT_VALUES) },
  { id: 'remark', label: '说明', schema: optionalTextField() },
];

const companyQualificationSchema = z
  .object({
    applicantUnit: textField(),
    contractScope: textField(),
    items: tableField(companyItemColumns, { maxRows: 20 }),
    ...reviewTailShape,
  })
  .strict();

const personnelColumns: readonly TableColumnModule[] = [
  { id: 'post', label: '岗位', schema: textField() },
  { id: 'name', label: '姓名', schema: textField() },
  { id: 'phone', label: '电话', schema: optionalTextField({ maxLength: 20 }) },
  { id: 'certificateName', label: '证书名称', schema: optionalTextField() },
  { id: 'certificateNo', label: '证书编号', schema: optionalTextField({ maxLength: 50 }) },
  { id: 'validUntil', label: '有效期', schema: optionalDateField() },
];

const personnelQualificationSchema = z
  .object({
    unit: textField(),
    personnel: tableField(personnelColumns, { maxRows: 50 }),
    ...reviewTailShape,
  })
  .strict();

const constructionPlanSchema = z
  .object({
    planName: textField(),
    applicantUnit: textField(),
    reviewContent: longTextField(),
    ...reviewTailShape,
  })
  .strict();

function scopePreview(content: DailyRecordContent): string {
  return [...contentText(content, 'contractScope')].slice(0, 30).join('');
}

function nonconformCount(content: DailyRecordContent): number {
  const items = content['items'];
  if (!Array.isArray(items)) return 0;
  return items.filter(
    (row) =>
      typeof row === 'object' &&
      row !== null &&
      (row as Record<string, unknown>)['result'] === 'nonconform',
  ).length;
}

function personnelCount(content: DailyRecordContent): number {
  const personnel = content['personnel'];
  return Array.isArray(personnel) ? personnel.length : 0;
}

export const reviewGroup: DailyRecordGroupModule = {
  code: 'review',
  label: '审查审核',
  subTypes: [
    {
      code: 'company_qualification',
      label: '公司资质审查',
      schema: companyQualificationSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'applicantUnit')}｜${scopePreview(content)}｜不符合项：${nonconformCount(content)} 项`,
    },
    {
      code: 'personnel_qualification',
      label: '人员资格审查',
      schema: personnelQualificationSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'unit')}｜进场人员 ${personnelCount(content)} 人`,
    },
    {
      code: 'construction_plan',
      label: '非危大施工方案审查',
      schema: constructionPlanSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'planName')}｜${contentText(content, 'applicantUnit')}`,
    },
  ],
};