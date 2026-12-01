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
import type {
  DailyRecordContent,
  DailyRecordGroupModule,
  DailyRecordUploadField,
} from './types.ts';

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

/**
 * F-72 非危大施工方案审查专用上传（立达前端源码核对的键名、标签与上限）。
 *
 * 六项「不归档」是我方口径：立达代码把它们传到目录 42～46，但这些 id 在立达自己的
 * 目录树里是「监理工作总结 / 其它 / 监理机构人员资料 / 工程开工令 / 工程暂停令」，
 * 与字段不符；同名目录（f64～f69）属于推断，未经确认，不使用。
 */
const CONSTRUCTION_PLAN_UPLOADS: readonly DailyRecordUploadField[] = [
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
];

/**
 * F-72 人员资格审查专用上传（立达新增页口径）。
 * 两个花名册字段同立达不归档；报审表与统计表按立达新增页目录 71/72 归档
 * （立达编辑页用 48/49，目录名为「监理通知单」，不符，不采用）。
 */
const PERSONNEL_UPLOADS: readonly DailyRecordUploadField[] = [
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
];

/** F-72 立达这两张表没有公共尾部「上传文件:」，其余三项保持。 */
const REVIEW_FORM_TAIL = {
  noticeForm: true,
  files: false,
  images: true,
  watermark: true,
} as const;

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
      uploads: PERSONNEL_UPLOADS,
      tail: REVIEW_FORM_TAIL,
    },
    {
      code: 'construction_plan',
      label: '非危大施工方案审查',
      schema: constructionPlanSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'planName')}｜${contentText(content, 'applicantUnit')}`,
      uploads: CONSTRUCTION_PLAN_UPLOADS,
      tail: REVIEW_FORM_TAIL,
    },
  ],
};