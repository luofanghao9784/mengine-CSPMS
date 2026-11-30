/**
 * 检查分组（F-42）。
 *
 * 四个子类型共用 `group_code = check`：周期检查、专项检查、外部检查、农民工专项检查。
 * 回复日期不得早于检查日期，跨字段规则用 superRefine 写；上传类字段（花名册、打卡记录等）不做。
 */

import { z } from 'zod';

import {
  booleanField,
  dateField,
  longTextField,
  optionalDateField,
  optionalLongTextField,
  optionalTextField,
  selectField,
  tableField,
  textField,
  type TableColumnModule,
} from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

export const CHECK_CATEGORY_OPTIONS = [
  { value: 'quality', label: '质量类' },
  { value: 'safety', label: '安全类' },
] as const;

const CHECK_CATEGORY_VALUES = ['quality', 'safety'] as const;

const categoryLabel = (value: string): string =>
  CHECK_CATEGORY_OPTIONS.find((option) => option.value === value)?.label ?? value;

const problemColumns: readonly TableColumnModule[] = [
  { id: 'description', label: '问题描述', schema: longTextField() },
  { id: 'requirement', label: '整改要求', schema: textField() },
  { id: 'responsibleUnit', label: '责任单位', schema: textField() },
];

interface ReplyDateValue {
  readonly checkDate: string;
  readonly replyDate?: string;
}

/** 回复日期选了就不能早于检查日期；只比较日期字符串（YYYY-MM-DD 可直接按字典序比较）。 */
function validateReplyDate(value: ReplyDateValue, context: z.RefinementCtx): void {
  if (value.replyDate !== undefined && value.replyDate < value.checkDate) {
    context.addIssue({
      code: 'custom',
      path: ['replyDate'],
      message: '回复日期不得早于检查日期',
    });
  }
}

const periodShape = {
  topic: textField(),
  organizer: textField(),
  checkUnit: textField(),
  inspectors: textField(),
  checkDate: dateField(),
  problems: tableField(problemColumns, { maxRows: 20 }),
  replyDate: optionalDateField(),
  handling: optionalTextField(),
};

const periodicSchema = z.object(periodShape).strict().superRefine(validateReplyDate);

const specialSchema = z
  .object({
    category: selectField(CHECK_CATEGORY_VALUES),
    ...periodShape,
  })
  .strict()
  .superRefine(validateReplyDate);

const externalSchema = z
  .object({
    reason: textField(),
    category: selectField(CHECK_CATEGORY_VALUES),
    checkUnit: textField(),
    checkDate: dateField(),
    record: longTextField(),
    replyDate: optionalDateField(),
    handling: optionalTextField(),
  })
  .strict()
  .superRefine(validateReplyDate);

const migrantWorkerSchema = z
  .object({
    inspector: textField(),
    checkDate: dateField(),
    content: longTextField(),
    issues: optionalLongTextField(),
    replied: booleanField(),
  })
  .strict();

function problemCount(content: DailyRecordContent): number {
  const problems = content['problems'];
  return Array.isArray(problems) ? problems.length : 0;
}

export const checkGroup: DailyRecordGroupModule = {
  code: 'check',
  label: '检查',
  subTypes: [
    {
      code: 'periodic',
      label: '周期检查',
      schema: periodicSchema,
      // F-70 立达 check_period：有联系单/通知单、有上传图片和水印，没有上传文件。
      tail: { noticeForm: true, files: false, images: true, watermark: true },
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'topic')}｜${contentText(content, 'organizer')}｜${contentText(content, 'checkDate')}｜问题 ${problemCount(content)} 条`,
    },
    {
      code: 'special',
      label: '专项检查',
      schema: specialSchema,
      // F-70 立达 check_special_project：同周期检查，没有上传文件。
      tail: { noticeForm: true, files: false, images: true, watermark: true },
      summary: (content: DailyRecordContent) =>
        `${categoryLabel(contentText(content, 'category'))}｜${contentText(content, 'topic')}｜${contentText(content, 'organizer')}｜${contentText(content, 'checkDate')}｜问题 ${problemCount(content)} 条`,
    },
    {
      code: 'external',
      label: '外部检查',
      schema: externalSchema,
      // F-70 立达 check_external：有联系单/通知单与水印，没有上传文件、上传图片。
      tail: { noticeForm: true, files: false, images: false, watermark: true },
      summary: (content: DailyRecordContent) =>
        `${categoryLabel(contentText(content, 'category'))}｜${contentText(content, 'reason')}｜${contentText(content, 'checkUnit')}｜${contentText(content, 'checkDate')}`,
    },
    {
      code: 'migrant_worker',
      label: '农民工专项检查',
      schema: migrantWorkerSchema,
      // F-70 立达 check_migrant_worker：只有上传文件。
      tail: { noticeForm: false, files: true, images: false, watermark: false },
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'checkDate')}｜${contentText(content, 'inspector')}｜${contentText(content, 'content')}`,
    },
  ],
};