/**
 * 其他/工作记录及总结分组（F-43）。
 *
 * 两个子类型：`other` 其他、`summary` 总结。
 * 「上传文件类型」属上传类字段，本任务不做。
 */

import { z } from 'zod';

import { longTextField, textField } from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

const otherSchema = z
  .object({
    unit: textField(),
    person: textField(),
    content: longTextField(),
  })
  .strict();

const summarySchema = z
  .object({
    projectName: textField(),
    agency: textField(),
    contractPerformance: longTextField(),
    effectiveness: longTextField(),
    issuesHandling: longTextField(),
    suggestions: longTextField().optional(),
  })
  .strict();

export const otherGroup: DailyRecordGroupModule = {
  code: 'other',
  label: '其他/工作记录及总结',
  subTypes: [
    {
      code: 'other',
      label: '其他',
      schema: otherSchema,
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'unit')}｜${contentText(content, 'person')}｜${contentText(content, 'content')}`,
    },
    {
      code: 'summary',
      label: '总结',
      schema: summarySchema,
      // F-70 立达 company_daily/summary：有上传文件、上传图片与水印，没有联系单/通知单。
      tail: { noticeForm: false, files: true, images: true, watermark: true },
      summary: (content: DailyRecordContent) =>
        `${contentText(content, 'projectName')}｜${contentText(content, 'agency')}｜${contentText(content, 'effectiveness')}`,
    },
  ],
};