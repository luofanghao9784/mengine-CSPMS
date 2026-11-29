/**
 * F-37 每日记录的分组、子类型与内容校验。
 *
 * 前端 `apps/web/src/components/daily-records/catalog.ts` 保留同一份展示口径；
 * 两处代码不通过 `packages/shared` 共享（本任务不改共用包），
 * 字段名、长度与必填规则必须保持一致，后端始终按本文件独立校验。
 */

import { z } from 'zod';

export const DAILY_RECORD_GROUP_CODES = ['construction', 'inspection'] as const;
export type DailyRecordGroupCode = (typeof DAILY_RECORD_GROUP_CODES)[number];

export const DAILY_RECORD_SUB_TYPES = {
  construction: ['environment', 'progress', 'safety'],
  inspection: ['quality', 'safety'],
} as const satisfies Record<DailyRecordGroupCode, readonly string[]>;

export type DailyRecordSubType =
  (typeof DAILY_RECORD_SUB_TYPES)[DailyRecordGroupCode][number];

export const DAILY_RECORD_STATUSES = [
  'draft',
  'submitted',
  'approved',
  'returned',
] as const;
export type DailyRecordStatus = (typeof DAILY_RECORD_STATUSES)[number];

/** 只有这两个项目状态允许新建 / 修改 / 删除每日记录；查看不受限。 */
export const DAILY_RECORD_WRITABLE_PROJECT_STATUSES = ['in_progress', 'closing'] as const;

export const DAILY_RECORD_SUMMARY_MAX_LENGTH = 120;

const trimmed = (max: number) => z.string().trim().min(1).max(max);

const laborRowSchema = z
  .object({
    type: trimmed(500),
    count: z.number().int().min(0).max(9999),
  })
  .strict();

const rowsSchema = z.array(laborRowSchema).max(20).optional();

const environmentSchema = z
  .object({
    weatherOk: z.boolean(),
    impactReason: z.string().trim().max(500).optional(),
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
    constructionPart: trimmed(500),
    workName: trimmed(500),
    progressDescription: trimmed(500),
    labor: rowsSchema,
    machines: rowsSchema,
  })
  .strict();

const safetySchema = z
  .object({
    safetyPart: trimmed(500),
    workName: trimmed(500),
    safetyManagerPresent: z.boolean(),
    specialWorkerQualified: z.boolean(),
    safetyBriefingDone: z.boolean(),
    otherEvaluation: trimmed(500),
  })
  .strict();

const inspectionSchema = z
  .object({
    inspectionPart: trimmed(500),
    workName: trimmed(500),
    inspectionContent: trimmed(2000),
    issues: trimmed(2000),
    rectification: trimmed(500),
  })
  .strict();

const CONTENT_SCHEMAS: Readonly<
  Record<DailyRecordGroupCode, Readonly<Record<string, z.ZodType>>>
> = {
  construction: {
    environment: environmentSchema,
    progress: progressSchema,
    safety: safetySchema,
  },
  inspection: {
    quality: inspectionSchema,
    safety: inspectionSchema,
  },
};

export type DailyRecordContent = Readonly<Record<string, unknown>>;

export function isDailyRecordGroupCode(value: string): value is DailyRecordGroupCode {
  return (DAILY_RECORD_GROUP_CODES as readonly string[]).includes(value);
}

export function isDailyRecordSubType(
  groupCode: unknown,
  subType: unknown,
): subType is DailyRecordSubType {
  if (typeof groupCode !== 'string' || typeof subType !== 'string') {
    return false;
  }
  if (!isDailyRecordGroupCode(groupCode)) {
    return false;
  }
  return (DAILY_RECORD_SUB_TYPES[groupCode] as readonly string[]).includes(subType);
}

export type ParsedDailyRecordContent =
  | { readonly ok: true; readonly content: DailyRecordContent }
  | { readonly ok: false };

/** 按分组 + 子类型严格校验 content；未知字段、空必填、越界数组一律拒绝。 */
export function parseDailyRecordContent(
  groupCode: string,
  subType: string,
  raw: unknown,
): ParsedDailyRecordContent {
  if (!isDailyRecordGroupCode(groupCode)) {
    return { ok: false };
  }
  if (!isDailyRecordSubType(groupCode, subType)) {
    return { ok: false };
  }
  const schema = CONTENT_SCHEMAS[groupCode][subType];
  if (schema === undefined) {
    return { ok: false };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false };
  }
  return { ok: true, content: parsed.data as DailyRecordContent };
}

function textOf(content: DailyRecordContent, key: string): string {
  const value = content[key];
  return typeof value === 'string' ? value : '';
}

function booleanLabel(value: unknown): string {
  return value === true ? '是' : '否';
}

function truncateSummary(value: string): string {
  const compact = value.replace(/\s+/gu, ' ').trim();
  return [...compact].slice(0, DAILY_RECORD_SUMMARY_MAX_LENGTH).join('');
}

/** 列表「填写内容」摘要由 content 生成，最多 120 字。 */
export function buildDailyRecordSummary(
  groupCode: string,
  subType: string,
  content: DailyRecordContent,
): string {
  if (groupCode === 'construction' && subType === 'environment') {
    return truncateSummary(
      content['weatherOk'] === false
        ? `天气影响施工：${textOf(content, 'impactReason')}`
        : '天气良好，不影响施工',
    );
  }
  if (groupCode === 'construction' && subType === 'progress') {
    return truncateSummary(
      `${textOf(content, 'constructionPart')}｜${textOf(content, 'workName')}｜形象进度：${textOf(content, 'progressDescription')}`,
    );
  }
  if (groupCode === 'construction' && subType === 'safety') {
    return truncateSummary(
      `${textOf(content, 'safetyPart')}｜${textOf(content, 'workName')}｜安全管理人员到岗：${booleanLabel(content['safetyManagerPresent'])}`,
    );
  }
  if (groupCode === 'inspection') {
    return truncateSummary(
      `${textOf(content, 'inspectionPart')}｜${textOf(content, 'workName')}｜${textOf(content, 'inspectionContent')}`,
    );
  }
  return '';
}