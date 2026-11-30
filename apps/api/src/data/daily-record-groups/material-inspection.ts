/**
 * 报验记录分组（F-40）。
 *
 * `material_inspection / entry`：材料、构配件、设备报验。
 * 数量按 decimal 字符串存（不用浮点数），摘要按口径拼接。
 */

import { z } from 'zod';

import {
  booleanField,
  datetimeField,
  decimalField,
  optionalTextField,
  selectField,
  textField,
} from './fields.ts';
import { booleanText, contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

export const MATERIAL_CATEGORY_OPTIONS = [
  { value: 'material', label: '材料' },
  { value: 'component', label: '构配件' },
  { value: 'equipment', label: '设备' },
] as const;

const CATEGORY_VALUES = ['material', 'component', 'equipment'] as const;

const categoryLabel = (value: string): string =>
  MATERIAL_CATEGORY_OPTIONS.find((option) => option.value === value)?.label ?? value;

const entrySchema = z
  .object({
    category: selectField(CATEGORY_VALUES),
    name: textField(),
    usagePart: textField(),
    specification: optionalTextField(),
    quantity: decimalField(),
    unit: textField({ maxLength: 20 }),
    manufacturer: optionalTextField(),
    designRequirement: optionalTextField(),
    meetsDesign: booleanField(),
    entryApproved: booleanField(),
    acceptor: textField(),
    acceptedAt: datetimeField(),
  })
  .strict();

export const materialInspectionGroup: DailyRecordGroupModule = {
  code: 'material_inspection',
  label: '报验记录',
  subTypes: [
    {
      code: 'entry',
      label: '材料、构配件、设备报验',
      schema: entrySchema,
      // F-70 立达 report_for_inspection：有联系单/通知单、上传文件与水印，没有上传图片。
      tail: { noticeForm: true, files: true, images: false, watermark: true },
      summary: (content: DailyRecordContent) =>
        `${categoryLabel(contentText(content, 'category'))}｜${contentText(content, 'name')}｜${contentText(content, 'usagePart')}｜${contentText(content, 'quantity')}${contentText(content, 'unit')}｜同意进场：${booleanText(content['entryApproved'])}`,
    },
  ],
};