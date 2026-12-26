/**
 * 检查分组（F-42）。
 *
 * 四个子类型共用 `group_code = check`：周期检查、专项检查、外部检查、农民工专项检查。
 * 回复日期不得早于检查日期，跨字段规则用 superRefine 写。
 * F-73 按立达口径给外部检查、农民工专项检查加表单自带的命名上传框。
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
import type {
  DailyRecordContent,
  DailyRecordGroupModule,
  DailyRecordUploadField,
} from './types.ts';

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
  checkUnit: textField().optional(),
  inspectors: textField().optional(),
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
    record: longTextField().optional(),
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

/**
 * F-73 外部检查专用上传（立达前端源码核对的键名、标签与目录）。
 * 图片按文件逐张校验，不限制张数。
 * - 外部检查记录进 f99（立达目录名「外部检查记录」，新增与编辑页一致）；
 * - 检查签到表及人员照片按立达不归档。
 */
const EXTERNAL_UPLOADS: readonly DailyRecordUploadField[] = [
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
];

/**
 * F-73 农民工专项检查专用上传（立达前端源码核对的键名、标签与目录）。
 * 立达把抽查表、其他检查记录传到目录 126，但 126 在立达目录树里是
 * 「施工机械、设备、仪器管理台账」，与字段不符；花名册的目录在新增/编辑页不一致。
 * 我方口径：四项都只留在记录里，不归档（不编目录 id）。
 */
const MIGRANT_WORKER_UPLOADS: readonly DailyRecordUploadField[] = [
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
];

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
      // F-70 立达 check_external：有联系单/通知单与水印，没有公共尾部上传文件、上传图片。
      tail: { noticeForm: true, files: false, images: false, watermark: true },
      uploads: EXTERNAL_UPLOADS,
      summary: (content: DailyRecordContent) =>
        `${categoryLabel(contentText(content, 'category'))}｜${contentText(content, 'reason')}｜${contentText(content, 'checkUnit')}｜${contentText(content, 'checkDate')}`,
    },
    {
      code: 'migrant_worker',
      label: '农民工专项检查',
      schema: migrantWorkerSchema,
      // F-73 纠正 F-70：立达农民工专项检查没有公共尾部「上传文件:」
      // （上一批把上传框的按钮文字误认成尾部）；四项公共尾部全无，
      // 上传改由表单自带的命名上传框承担。
      tail: { noticeForm: false, files: false, images: false, watermark: false },
      uploads: MIGRANT_WORKER_UPLOADS,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'checkDate')}｜${contentText(content, 'inspector')}｜${contentText(content, 'content')}`,
    },
  ],
};