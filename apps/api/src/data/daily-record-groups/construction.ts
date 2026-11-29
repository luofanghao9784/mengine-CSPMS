/**
 * 施工情况分组（F-37 原有字段与校验，F-40 搬入独立模块，结构和规则不变）。
 */

import { z } from 'zod';

import {
  booleanField,
  integerField,
  optionalTextField,
  tableField,
  textField,
  type TableColumnModule,
} from './fields.ts';
import { booleanText, contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

const laborColumns: readonly TableColumnModule[] = [
  { id: 'type', label: '类型', schema: textField() },
  { id: 'count', label: '数量', schema: integerField({ min: 0, max: 9999 }) },
];

const rowsSchema = tableField(laborColumns, { required: false, maxRows: 20 });

const environmentSchema = z
  .object({
    weatherOk: booleanField(),
    impactReason: optionalTextField(),
  })
  .strict()
  .superRefine((value, context) => {
    if (!value.weatherOk && (value.impactReason ?? '').length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['impactReason'],
        message: '天气影响施工时必须填写影响原因',
      });
    }
  });

const progressSchema = z
  .object({
    constructionPart: textField(),
    workName: textField(),
    progressDescription: textField(),
    labor: rowsSchema,
    machines: rowsSchema,
  })
  .strict();

const safetySchema = z
  .object({
    safetyPart: textField(),
    workName: textField(),
    safetyManagerPresent: booleanField(),
    specialWorkerQualified: booleanField(),
    safetyBriefingDone: booleanField(),
    otherEvaluation: textField(),
  })
  .strict();

export const constructionGroup: DailyRecordGroupModule = {
  code: 'construction',
  label: '施工情况',
  subTypes: [
    {
      code: 'environment',
      label: '施工环境情况',
      schema: environmentSchema,
      summary: (content: DailyRecordContent) =>
        content['weatherOk'] === false
          ? `天气影响施工：${contentText(content, 'impactReason')}`
          : '天气良好，不影响施工',
    },
    {
      code: 'progress',
      label: '工程施工进展情况',
      schema: progressSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'constructionPart')}｜${contentText(content, 'workName')}｜形象进度：${contentText(content, 'progressDescription')}`,
    },
    {
      code: 'safety',
      label: '施工现场安全生产状况',
      schema: safetySchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'safetyPart')}｜${contentText(content, 'workName')}｜安全管理人员到岗：${booleanText(content['safetyManagerPresent'])}`,
    },
  ],
};