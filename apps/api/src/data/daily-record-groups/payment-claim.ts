/**
 * 工程款支付及索赔分组（F-43）。
 *
 * 五个子类型：施工款项支付情况、其他款项支付情况、投资建议书、费用索赔、工期索赔。
 * 金额一律 decimal 字符串，比例用 percent；不做金额之间的自动计算或大小比较。
 * 施工款项支付情况与合同口径一致，款项类型固定为施工单位，不允许出现 paymentType 字段。
 */

import { z } from 'zod';

import {
  booleanField,
  dateField,
  decimalField,
  integerField,
  longTextField,
  optionalDateField,
  optionalTextField,
  percentField,
  selectField,
  textField,
} from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

export const PAYMENT_TYPE_OPTIONS = [
  { value: 'design', label: '设计单位' },
  { value: 'survey', label: '勘察单位' },
  { value: 'monitoring', label: '监测单位' },
  { value: 'supervision', label: '监理单位' },
  { value: 'other', label: '其他单位' },
] as const;

const PAYMENT_TYPE_VALUES = ['design', 'survey', 'monitoring', 'supervision', 'other'] as const;

/** 施工款项支付情况的款项类型固定为施工单位。 */
const CONSTRUCTION_UNIT_LABEL = '施工单位';

const paymentTypeLabel = (value: string): string =>
  PAYMENT_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? value;

function numberText(content: DailyRecordContent, key: string): string {
  const value = content[key];
  if (typeof value === 'number') return String(value);
  return contentText(content, key);
}

const paymentFields = {
  requestUnit: textField(),
  totalInvestment: decimalField().optional(),
  contractAmount: decimalField(),
  periodNo: integerField({ min: 1 }),
  declaredValue: decimalField(),
  supervisorApprovedValue: decimalField(),
  auditApprovedValue: decimalField().optional(),
  ownerAuditValue: decimalField().optional(),
  paymentRatio: percentField(),
  payableAmount: decimalField().optional(),
  actualPaidAmount: decimalField(),
  supervisorOpinion: textField().optional(),
};

const constructionPaymentSchema = z
  .object({
    ...paymentFields,
    contractFileId: z.string().uuid().optional(),
    notes: optionalTextField(),
  })
  .strict();

const otherPaymentSchema = z
  .object({
    paymentType: selectField(PAYMENT_TYPE_VALUES),
    ...paymentFields,
  })
  .strict();

const investmentAdviceSchema = z
  .object({
    number: optionalTextField(),
    reason: textField(),
    amount: decimalField().optional(),
    advice: longTextField(),
    recipient: textField(),
    content: longTextField(),
    archived: booleanField(),
    majorQualityDefect: booleanField(),
    majorSafetyHazard: booleanField(),
  })
  .strict();

const costClaimSchema = z
  .object({
    claimUnit: textField(),
    claimDate: dateField(),
    claimAmount: decimalField(),
    reason: longTextField(),
    supervisorOpinion: textField(),
    ownerOpinion: optionalTextField(),
    auditOpinion: optionalTextField(),
    approvalDate: optionalDateField(),
    approvedAmount: decimalField().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.approvalDate !== undefined
      && value.approvalDate < value.claimDate
    ) {
      context.addIssue({
        code: 'custom',
        path: ['approvalDate'],
        message: '审批日期不得早于索赔时间',
      });
    }
  });

const scheduleClaimSchema = z
  .object({
    claimUnit: textField(),
    part: textField(),
    claimDate: dateField(),
    claimDays: integerField({ min: 1 }),
    reason: longTextField(),
    supervisorOpinion: textField(),
    ownerOpinion: optionalTextField(),
    auditOpinion: optionalTextField(),
    approvalDate: optionalDateField(),
    approvedDays: integerField().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.approvalDate !== undefined
      && value.approvalDate < value.claimDate
    ) {
      context.addIssue({
        code: 'custom',
        path: ['approvalDate'],
        message: '审批日期不得早于索赔时间',
      });
    }
  });

export const paymentClaimGroup: DailyRecordGroupModule = {
  code: 'payment_claim',
  label: '工程款支付及索赔',
  subTypes: [
    {
      code: 'construction_payment',
      label: '施工款项支付情况',
      schema: constructionPaymentSchema,
      summary: (content: DailyRecordContent) =>
        `${CONSTRUCTION_UNIT_LABEL}｜${contentText(content, 'requestUnit')}｜第${numberText(content, 'periodNo')}期｜实际支付 ${contentText(content, 'actualPaidAmount')} 元`,
    },
    {
      code: 'other_payment',
      label: '其他款项支付情况',
      schema: otherPaymentSchema,
      summary: (content: DailyRecordContent) =>
        `${paymentTypeLabel(contentText(content, 'paymentType'))}｜${contentText(content, 'requestUnit')}｜第${numberText(content, 'periodNo')}期｜实际支付 ${contentText(content, 'actualPaidAmount')} 元`,
    },
    {
      code: 'investment_advice',
      label: '投资建议书',
      schema: investmentAdviceSchema,
      // F-70 立达 notice_investment：没有联系单/通知单、上传文件、上传图片、水印内容。
      tail: { noticeForm: false, files: false, images: false, watermark: false },
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'reason')}｜发文对象：${contentText(content, 'recipient')}`,
    },
    {
      code: 'cost_claim',
      label: '费用索赔',
      schema: costClaimSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'claimUnit')}｜${contentText(content, 'claimDate')}｜索赔 ${contentText(content, 'claimAmount')} 元`,
    },
    {
      code: 'schedule_claim',
      label: '工期索赔',
      schema: scheduleClaimSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'claimUnit')}｜${contentText(content, 'part')}｜索赔 ${numberText(content, 'claimDays')} 天`,
    },
  ],
};