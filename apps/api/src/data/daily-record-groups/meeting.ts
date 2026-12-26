/**
 * 会议情况分组（F-41）。
 *
 * 三个子类型：第一次工地会议、监理例会、专题会议。
 * 公共字段一致，各子类型只额外增加少量字段；摘要按会议类型拼接。
 */

import { z } from 'zod';

import { datetimeField, integerField, optionalDatetimeField, optionalLongTextField, selectField, textField } from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

export const MEETING_CATEGORY_OPTIONS = [
  { value: 'quality', label: '质量类' },
  { value: 'safety', label: '安全类' },
] as const;

const CATEGORY_VALUES = ['quality', 'safety'] as const;

const meetingBaseFields = {
  meetingAt: datetimeField(),
  location: textField(),
  host: textField(),
  recorder: textField(),
  content: optionalLongTextField(),
};

const firstSiteSchema = z
  .object({
    ...meetingBaseFields,
    topic: textField(),
  })
  .strict();

const regularSchema = z
  .object({
    ...meetingBaseFields,
    meetingName: textField(),
    reminderContent: optionalLongTextField(),
    reminderTime: optionalDatetimeField(),
    session: integerField({ min: 1 }),
  })
  .strict();

const topicSchema = z
  .object({
    ...meetingBaseFields,
    topic: textField(),
    category: selectField(CATEGORY_VALUES),
    reminderContent: optionalLongTextField(),
    reminderTime: optionalDatetimeField(),
  })
  .strict();

function meetingDateTime(value: string): string {
  return value.length >= 16 ? `${value.slice(0, 10)} ${value.slice(11, 16)}` : value;
}

function meetingSummary(typeLabel: string, subject: string, content: DailyRecordContent): string {
  return `${typeLabel}｜${subject}｜${meetingDateTime(contentText(content, 'meetingAt'))}｜${contentText(content, 'location')}`;
}

function sessionText(content: DailyRecordContent): string {
  const value = content['session'];
  return typeof value === 'number' ? String(value) : '';
}

export const meetingGroup: DailyRecordGroupModule = {
  code: 'meeting',
  label: '会议情况',
  subTypes: [
    {
      code: 'first_site',
      label: '第一次工地会议',
      schema: firstSiteSchema,
      summary: (content) =>
        meetingSummary('第一次工地会议', contentText(content, 'topic'), content),
    },
    {
      code: 'regular',
      label: '监理例会',
      schema: regularSchema,
      summary: (content) =>
        meetingSummary(
          '监理例会',
          `${contentText(content, 'meetingName')} 第${sessionText(content)}期`,
          content,
        ),
    },
    {
      code: 'topic',
      label: '专题会议',
      schema: topicSchema,
      summary: (content) => meetingSummary('专题会议', contentText(content, 'topic'), content),
    },
  ],
};