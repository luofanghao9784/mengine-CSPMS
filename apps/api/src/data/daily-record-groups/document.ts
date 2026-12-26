/**
 * 工程单据分组（F-43）。
 *
 * 四个子类型：工作联系单、设计变更通知单、工程签证、询价工作。
 * 只做手工填写的单据；「每日记录勾选生成联系单/通知单」的联动与上传资料不做。
 */

import { z } from 'zod';

import {
  booleanField,
  decimalField,
  longTextField,
  optionalTextField,
  textField,
} from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

const contactSheetSchema = z
  .object({
    issuer: textField(),
    recipient: textField(),
    cc: optionalTextField(),
    subject: textField(),
    content: longTextField(),
    notes: optionalTextField(),
    replyRequired: booleanField({ optional: true }),
    replied: booleanField(),
    replyStatus: optionalTextField(),
  })
  .strict();

const designChangeSchema = z
  .object({
    amount: decimalField().optional(),
    issuer: textField(),
    recipient: textField(),
    subject: textField(),
    content: longTextField(),
    notes: optionalTextField(),
  })
  .strict();

const siteVisaSchema = z
  .object({
    visaParty: textField(),
    part: textField(),
    content: longTextField(),
    quantityOrAmount: textField(),
  })
  .strict();

const priceInquirySchema = z
  .object({
    department: textField(),
    inquirers: textField(),
    content: longTextField(),
    method: textField(),
    confirmedPrice: decimalField().optional(),
  })
  .strict();

export const documentGroup: DailyRecordGroupModule = {
  code: 'document',
  label: '工程单据',
  subTypes: [
    {
      code: 'contact_sheet',
      label: '工作联系单',
      schema: contactSheetSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'issuer')}→${contentText(content, 'recipient')}｜${contentText(content, 'subject')}`,
    },
    {
      code: 'design_change',
      label: '设计变更通知单',
      schema: designChangeSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'issuer')}→${contentText(content, 'recipient')}｜${contentText(content, 'subject')}`,
    },
    {
      code: 'site_visa',
      label: '工程签证',
      schema: siteVisaSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'visaParty')}｜${contentText(content, 'part')}｜${contentText(content, 'quantityOrAmount')}`,
    },
    {
      code: 'price_inquiry',
      label: '询价工作',
      schema: priceInquirySchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'department')}｜${contentText(content, 'content')}`,
    },
  ],
};