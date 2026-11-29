/**
 * 巡视检查分组（F-37 原有字段与校验，F-40 搬入独立模块，结构和规则不变）。
 */

import { z } from 'zod';

import { longTextField, textField } from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

const inspectionSchema = z
  .object({
    inspectionPart: textField(),
    workName: textField(),
    inspectionContent: longTextField(),
    issues: longTextField(),
    rectification: textField(),
  })
  .strict();

export const inspectionGroup: DailyRecordGroupModule = {
  code: 'inspection',
  label: '巡视检查',
  subTypes: [
    {
      code: 'quality',
      label: '质量巡视',
      schema: inspectionSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'inspectionPart')}｜${contentText(content, 'workName')}｜${contentText(content, 'inspectionContent')}`,
    },
    {
      code: 'safety',
      label: '安全巡视',
      schema: inspectionSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'inspectionPart')}｜${contentText(content, 'workName')}｜${contentText(content, 'inspectionContent')}`,
    },
  ],
};