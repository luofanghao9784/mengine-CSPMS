/**
 * 见证取样和平行检验分组（F-40）。
 *
 * 两个子类型共用 `group_code = sampling`：`witness` 见证取样、`parallel` 平行检验。
 * 跨字段规则用 superRefine 写在后端，前端同步提示。
 */

import { z } from 'zod';

import {
  booleanField,
  datetimeField,
  decimalField,
  optionalDateField,
  optionalDatetimeField,
  optionalLongTextField,
  optionalTextField,
  selectField,
  textField,
} from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

export const PARALLEL_RESULT_OPTIONS = [
  { value: 'pass', label: '合格' },
  { value: 'fail', label: '不合格' },
] as const;

const RESULT_VALUES = ['pass', 'fail'] as const;

const resultLabel = (value: string): string =>
  PARALLEL_RESULT_OPTIONS.find((option) => option.value === value)?.label ?? value;

const witnessSchema = z
  .object({
    sampleName: textField(),
    samplingPart: textField(),
    sampleModel: optionalTextField(),
    quantity: decimalField(),
    unit: textField({ maxLength: 20 }),
    manufacturer: optionalTextField(),
    witness: textField(),
    sampledAt: datetimeField(),
    sentAt: optionalDatetimeField(),
    reportDueDate: optionalDateField(),
    meetsDesign: booleanField({ optional: true }),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.sentAt !== undefined && value.sentAt < value.sampledAt) {
      context.addIssue({
        code: 'custom',
        path: ['sentAt'],
        message: '送样时间不得早于取样时间',
      });
    }
  });

const parallelSchema = z
  .object({
    testPart: textField(),
    testItem: textField(),
    quantity: optionalTextField(),
    inspector: textField(),
    testContent: textField({ maxLength: 2000 }),
    result: selectField(RESULT_VALUES),
    issues: optionalLongTextField(),
    rectification: optionalTextField(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.result === 'fail' && (value.issues ?? '').length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['issues'],
        message: '检验结果为不合格时必须填写存在问题及处理情况',
      });
    }
  });

export const samplingGroup: DailyRecordGroupModule = {
  code: 'sampling',
  label: '见证取样和平行检验',
  subTypes: [
    {
      code: 'witness',
      label: '见证取样',
      schema: witnessSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'sampleName')}｜${contentText(content, 'samplingPart')}｜见证人：${contentText(content, 'witness')}`,
    },
    {
      code: 'parallel',
      label: '平行检验',
      schema: parallelSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'testPart')}｜${contentText(content, 'testItem')}｜结果：${resultLabel(contentText(content, 'result'))}`,
    },
  ],
};