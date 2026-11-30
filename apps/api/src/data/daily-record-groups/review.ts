/**
 * 审查审核分组（F-42 / F-58）。
 *
 * 三个子类型共用 `group_code = review`：公司资质审查、人员资格审查、非危大施工方案审查。
 * 「施工人员管理」是审查审核下的独立页签（F-58），人员来自人员资格审查首次提交时的同步，
 * 数据与接口在 `qualification-personnel.ts`，不属于每日记录子类型。
 * 人员资格审查收集身份证号（可空，15 位数字或 17 位数字+数字/X），不做花名册上传。
 */

import { z } from 'zod';

import {
  dateField,
  longTextField,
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

const ID_CARD_PATTERN = /^([0-9]{15}|[0-9]{17}[0-9X])$/u;

/** 身份证号可空；校验前统一转大写，库内只存大写 X。 */
const optionalIdCardField = z
  .string()
  .trim()
  .max(18)
  .transform((value) => value.toUpperCase())
  .refine(
    (value) => value.length === 0 || ID_CARD_PATTERN.test(value),
    '身份证号须为 15 位数字或 17 位数字加数字/X',
  )
  .optional();

/** 表格里的可空日期：空串按「未填写」处理（前端留空会提交空串）。 */
const optionalDateOrEmptyField = z
  .union([z.literal(''), dateField()])
  .optional()
  .transform((value) => (value === '' ? undefined : value));

const personnelColumns: readonly TableColumnModule[] = [
  { id: 'post', label: '岗位名称', schema: textField() },
  { id: 'name', label: '姓名', schema: textField() },
  { id: 'phone', label: '电话号码', schema: optionalTextField({ maxLength: 20 }) },
  { id: 'idCard', label: '身份证号', schema: optionalIdCardField },
  { id: 'certificateName', label: '证书名称', schema: optionalTextField() },
  { id: 'certificateNo', label: '证书编号', schema: optionalTextField({ maxLength: 50 }) },
  { id: 'validUntil', label: '证书有效期限', schema: optionalDateOrEmptyField },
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