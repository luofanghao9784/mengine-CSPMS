/**
 * F-40 每日记录分组注册表与对外入口。
 *
 * 字段内容的唯一权威：每个已实现分组一个模块文件（`daily-record-groups/`），
 * 本文件按顺序列出全部 12 个分组；新增分组只需加分组文件并在下面加一行。
 * 前端 `apps/web/src/components/daily-records/catalog.ts` 保留同一份展示口径；
 * 两处不通过 `packages/shared` 共享（本任务不改共用包），后端始终独立校验。
 */

import { constructionGroup } from './daily-record-groups/construction.ts';
import { checkGroup } from './daily-record-groups/check.ts';
import { documentGroup } from './daily-record-groups/document.ts';
import { inspectionGroup } from './daily-record-groups/inspection.ts';
import { materialInspectionGroup } from './daily-record-groups/material-inspection.ts';
import { otherGroup } from './daily-record-groups/other.ts';
import { paymentClaimGroup } from './daily-record-groups/payment-claim.ts';
import { reviewGroup } from './daily-record-groups/review.ts';
import { samplingGroup } from './daily-record-groups/sampling.ts';
import { sideStationGroup } from './daily-record-groups/side-station.ts';
import { acceptanceGroup } from './daily-record-groups/acceptance.ts';
import { meetingGroup } from './daily-record-groups/meeting.ts';
import type {
  DailyRecordContent,
  DailyRecordGroupEntry,
  DailyRecordGroupModule,
  DailyRecordSubTypeModule,
  DailyRecordTailCapability,
  DailyRecordUploadField,
} from './daily-record-groups/types.ts';

export type {
  DailyRecordContent,
  DailyRecordTailCapability,
  DailyRecordUploadField,
} from './daily-record-groups/types.ts';

/** 按任务口径固定顺序排列；F-41～F-43 只需替换对应占位行。 */
export const DAILY_RECORD_GROUP_MODULES = [
  constructionGroup,
  inspectionGroup,
  sideStationGroup,
  materialInspectionGroup,
  samplingGroup,
  reviewGroup,
  acceptanceGroup,
  checkGroup,
  meetingGroup,
  paymentClaimGroup,
  documentGroup,
  otherGroup,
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
  'voided',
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

/** F-70 未配置例外的子表单默认四项尾部全有。 */
export const FULL_DAILY_RECORD_TAIL_CAPABILITY: DailyRecordTailCapability = {
  noticeForm: true,
  files: true,
  images: true,
  watermark: true,
};

/** F-71 读取某子表单的专用上传字段；缺省表示没有专用上传。 */
export function dailyRecordUploadFields(
  groupCode: string,
  subType: string,
): readonly DailyRecordUploadField[] {
  return findSubTypeModule(groupCode, subType)?.uploads ?? [];
}

/** 读取某子表单的尾部能力；未知子类型按默认全有处理（内容校验会先拒绝）。 */
export function dailyRecordTailCapability(
  groupCode: string,
  subType: string,
): DailyRecordTailCapability {
  return findSubTypeModule(groupCode, subType)?.tail ?? FULL_DAILY_RECORD_TAIL_CAPABILITY;
}

export interface DailyRecordTailWriteValues {
  readonly contactForm?: unknown;
  readonly notice?: unknown;
  readonly fileIds?: readonly string[];
  readonly imageIds?: readonly string[];
  readonly watermark?: string | null;
}

const TAIL_ITEM_LABELS = {
  noticeForm: '工作联系单 / 通知单',
  files: '上传文件',
  images: '上传图片',
  watermark: '水印内容',
} as const;

/**
 * F-70 校验请求里的公共尾部是否被该子表单允许。
 *
 * 只拦「非空」值：null、空数组、空串与缺省都放行，便于历史数据编辑时原样保留或清空。
 * 返回不允许的中文项名，空数组表示通过。
 */
export function disallowedDailyRecordTailItems(
  groupCode: string,
  subType: string,
  values: DailyRecordTailWriteValues,
): readonly string[] {
  const capability = dailyRecordTailCapability(groupCode, subType);
  const items: string[] = [];
  const hasNoticeForm =
    (values.contactForm !== null && values.contactForm !== undefined)
    || (values.notice !== null && values.notice !== undefined);
  if (!capability.noticeForm && hasNoticeForm) {
    items.push(TAIL_ITEM_LABELS.noticeForm);
  }
  if (!capability.files && (values.fileIds?.length ?? 0) > 0) {
    items.push(TAIL_ITEM_LABELS.files);
  }
  if (!capability.images && (values.imageIds?.length ?? 0) > 0) {
    items.push(TAIL_ITEM_LABELS.images);
  }
  if (!capability.watermark && (values.watermark ?? '').trim().length > 0) {
    items.push(TAIL_ITEM_LABELS.watermark);
  }
  return items;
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