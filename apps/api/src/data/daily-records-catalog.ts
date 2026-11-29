/**
 * F-40 每日记录分组注册表与对外入口。
 *
 * 字段内容的唯一权威：每个已实现分组一个模块文件（`daily-record-groups/`），
 * 本文件按顺序列出全部 12 个分组；新增分组只需加分组文件并在下面加一行。
 * 前端 `apps/web/src/components/daily-records/catalog.ts` 保留同一份展示口径；
 * 两处不通过 `packages/shared` 共享（本任务不改共用包），后端始终独立校验。
 */

import { constructionGroup } from './daily-record-groups/construction.ts';
import { inspectionGroup } from './daily-record-groups/inspection.ts';
import { materialInspectionGroup } from './daily-record-groups/material-inspection.ts';
import { samplingGroup } from './daily-record-groups/sampling.ts';
import type {
  DailyRecordContent,
  DailyRecordGroupEntry,
  DailyRecordGroupModule,
  DailyRecordSubTypeModule,
} from './daily-record-groups/types.ts';

export type { DailyRecordContent } from './daily-record-groups/types.ts';

/** 按任务口径固定顺序排列；F-41～F-43 只需替换对应占位行。 */
export const DAILY_RECORD_GROUP_MODULES = [
  constructionGroup,
  inspectionGroup,
  {
    code: 'side_station',
    label: '旁站',
    pending: true,
    subTypes: [
      { code: 'quality', label: '质量旁站' },
      { code: 'safety', label: '安全旁站' },
    ],
  },
  materialInspectionGroup,
  samplingGroup,
  {
    code: 'review',
    label: '审查审核',
    pending: true,
    subTypes: [
      { code: 'company_qualification', label: '公司资质审查' },
      { code: 'personnel_qualification', label: '人员资格审查' },
      { code: 'construction_plan', label: '非危大施工方案审查' },
    ],
  },
  {
    code: 'acceptance',
    label: '验收情况',
    pending: true,
    subTypes: [
      { code: 'equipment_entry', label: '施工机械设备进场验收' },
      { code: 'safety', label: '安全验收' },
      { code: 'inspection_lot', label: '检验批·分项工程验收' },
      { code: 'division', label: '分部工程验收' },
      { code: 'unit', label: '单位工程验收' },
    ],
  },
  {
    code: 'check',
    label: '检查',
    pending: true,
    subTypes: [
      { code: 'periodic', label: '周期检查' },
      { code: 'special', label: '专项检查' },
      { code: 'external', label: '外部检查' },
      { code: 'migrant_worker', label: '农民工专项检查' },
    ],
  },
  {
    code: 'meeting',
    label: '会议情况',
    pending: true,
    subTypes: [
      { code: 'first_site', label: '第一次工地会议' },
      { code: 'regular', label: '监理例会' },
      { code: 'topic', label: '专题会议' },
    ],
  },
  {
    code: 'payment_claim',
    label: '工程款支付及索赔',
    pending: true,
    subTypes: [
      { code: 'construction_payment', label: '施工款项支付情况' },
      { code: 'other_payment', label: '其他款项支付情况' },
      { code: 'investment_advice', label: '投资建议书' },
      { code: 'cost_claim', label: '费用索赔' },
      { code: 'schedule_claim', label: '工期索赔' },
    ],
  },
  {
    code: 'document',
    label: '工程单据',
    pending: true,
    subTypes: [
      { code: 'contact_sheet', label: '工作联系单' },
      { code: 'design_change', label: '设计变更通知单' },
      { code: 'site_visa', label: '工程签证' },
      { code: 'price_inquiry', label: '询价工作' },
    ],
  },
  {
    code: 'other',
    label: '其他/工作记录及总结',
    pending: true,
    subTypes: [
      { code: 'other', label: '其他' },
      { code: 'summary', label: '总结' },
    ],
  },
] as const satisfies readonly DailyRecordGroupEntry[];

export type DailyRecordGroupCode = (typeof DAILY_RECORD_GROUP_MODULES)[number]['code'];

export const DAILY_RECORD_GROUP_CODES: readonly DailyRecordGroupCode[] =
  DAILY_RECORD_GROUP_MODULES.map((group) => group.code);

export const DAILY_RECORD_SUB_TYPES: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    DAILY_RECORD_GROUP_MODULES.map((group) => [
      group.code,
      group.subTypes.map((subType) => subType.code),
    ]),
  );

export type DailyRecordSubType = string;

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

function findGroupEntry(groupCode: string): DailyRecordGroupEntry | undefined {
  return DAILY_RECORD_GROUP_MODULES.find((group) => group.code === groupCode);
}

function isPendingGroup(group: DailyRecordGroupEntry): group is Extract<
  DailyRecordGroupEntry,
  { readonly pending: true }
> {
  return 'pending' in group;
}

function findImplementedGroup(groupCode: string): DailyRecordGroupModule | undefined {
  const group = findGroupEntry(groupCode);
  return group === undefined || isPendingGroup(group) ? undefined : group;
}

function findSubTypeModule(
  groupCode: string,
  subType: string,
): DailyRecordSubTypeModule | undefined {
  return findImplementedGroup(groupCode)?.subTypes.find((item) => item.code === subType);
}

export function isDailyRecordGroupCode(value: string): value is DailyRecordGroupCode {
  return DAILY_RECORD_GROUP_CODES.includes(value as DailyRecordGroupCode);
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
  return DAILY_RECORD_SUB_TYPES[groupCode]?.includes(subType) ?? false;
}

export function dailyRecordGroupLabel(groupCode: string): string | undefined {
  return findGroupEntry(groupCode)?.label;
}

export function dailyRecordSubTypeLabel(
  groupCode: string,
  subType: string,
): string | undefined {
  return findGroupEntry(groupCode)?.subTypes.find((item) => item.code === subType)?.label;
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
  const module = findSubTypeModule(groupCode, subType);
  if (module === undefined) {
    return { ok: false };
  }
  const parsed = module.schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false };
  }
  return { ok: true, content: parsed.data as DailyRecordContent };
}

function truncateSummary(value: string): string {
  const compact = value.replace(/\s+/gu, ' ').trim();
  return [...compact].slice(0, DAILY_RECORD_SUMMARY_MAX_LENGTH).join('');
}

/** 列表「填写内容」摘要由分组模块生成，统一最多 120 字。 */
export function buildDailyRecordSummary(
  groupCode: string,
  subType: string,
  content: DailyRecordContent,
): string {
  const module = findSubTypeModule(groupCode, subType);
  if (module === undefined) {
    return '';
  }
  return truncateSummary(module.summary(content));
}