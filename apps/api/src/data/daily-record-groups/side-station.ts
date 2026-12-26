/**
 * 旁站分组（F-41）。
 *
 * `side_station / quality` 质量旁站、`side_station / safety` 安全旁站。
 * 规格只细化了质量旁站，安全旁站暂按同一套字段与校验实现（待业务确认）。
 * F-53 新增 `side_station / hazard` 危大旁站，字段按立达「旁站基本情况(危大)」。
 */

import { z } from 'zod';

import {
  LONG_TEXT_MAX_LENGTH,
  booleanField,
  datetimeField,
  longTextField,
  optionalDatetimeField,
  optionalLongTextField,
  optionalTextField,
  textField,
} from './fields.ts';
import { contentText } from './summary.ts';
import type { DailyRecordContent, DailyRecordGroupModule } from './types.ts';

const sideStationSchema = z
  .object({
    keyPartProcess: textField(),
    contractor: textField(),
    sidePart: textField(),
    startAt: datetimeField(),
    endAt: datetimeField(),
    managersPresent: booleanField(),
    workersInput: optionalTextField(),
    materialCheck: optionalTextField(),
    machinery: optionalTextField(),
    planConformity: optionalTextField(),
    testingSampling: optionalTextField(),
    otherWork: optionalTextField(),
    constructionStatus: longTextField().optional(),
    issues: longTextField(),
    rectification: optionalTextField(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.endAt < value.startAt) {
      context.addIssue({
        code: 'custom',
        path: ['endAt'],
        message: '旁站结束时间不得早于开始时间',
      });
    }
  });

function timePart(value: string): string {
  return value.length >= 16 ? value.slice(11, 16) : value;
}

function sideStationSummary(content: DailyRecordContent): string {
  const startAt = contentText(content, 'startAt');
  const endAt = contentText(content, 'endAt');
  const date = startAt.length >= 10 ? startAt.slice(0, 10) : '';
  return `${date} ${contentText(content, 'keyPartProcess')}｜${contentText(content, 'contractor')}｜${timePart(startAt)}–${timePart(endAt)}${contentText(content, 'constructionStatus') ? '｜' + contentText(content, 'constructionStatus') : ''}`;
}

const hazardSideStationSchema = z
  .object({
    hazardId: z.string().uuid(),
    hazardLabel: optionalTextField({ maxLength: LONG_TEXT_MAX_LENGTH }),
    onsiteSupervisionName: optionalTextField(),
    siteContractor: optionalTextField(),
    part: textField(),
    startTime: optionalDatetimeField(),
    endTime: optionalDatetimeField(),
    managementPersonnelOnDuty: optionalTextField(),
    personnelInputSituation: optionalTextField(),
    materialComponentsInspectionAcceptanceStatus: optionalLongTextField(),
    equipmentQuantity: optionalTextField(),
    meetConditions: optionalLongTextField(),
    safetyTestingAndInspection: optionalLongTextField(),
    otherWorkSituations: optionalLongTextField(),
    issuesHandlingSituations: optionalLongTextField(),
    rectificationRequirements: optionalTextField(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.startTime !== undefined
      && value.endTime !== undefined
      && value.endTime < value.startTime
    ) {
      context.addIssue({
        code: 'custom',
        path: ['endTime'],
        message: '旁站结束时间不得早于开始时间',
      });
    }
  });

function hazardSideStationSummary(content: DailyRecordContent): string {
  return `${contentText(content, 'hazardLabel')}｜${contentText(content, 'part')}｜${timePart(contentText(content, 'startTime'))}–${timePart(contentText(content, 'endTime'))}`;
}

export const sideStationGroup: DailyRecordGroupModule = {
  code: 'side_station',
  label: '旁站',
  subTypes: [
    {
      code: 'quality',
      label: '质量旁站',
      schema: sideStationSchema,
      summary: sideStationSummary,
    },
    {
      code: 'safety',
      label: '安全旁站',
      schema: sideStationSchema,
      summary: sideStationSummary,
    },
    {
      code: 'hazard',
      label: '危大旁站',
      schema: hazardSideStationSchema,
      summary: hazardSideStationSummary,
    },
  ],
};