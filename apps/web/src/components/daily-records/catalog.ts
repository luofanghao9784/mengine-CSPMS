/**
 * F-40 每日记录前端分组注册表与对外入口。
 *
 * 每个已实现分组一个文件（`catalog-groups/`），本文件按任务口径顺序列出 12 个分组：
 * 已实现的引用分组文件，未实现的写占位并标「待接入」。
 * 新增分组 = 前端分组文件 + 本注册表一行；页面、路由、仓储、迁移都不用改。
 */

import type { Tone } from "@/lib/status-tones"

import { constructionGroup } from "./catalog-groups/construction"
import { checkGroup } from "./catalog-groups/check"
import { documentGroup } from "./catalog-groups/document"
import { inspectionGroup } from "./catalog-groups/inspection"
import { materialInspectionGroup } from "./catalog-groups/material-inspection"
import { otherGroup } from "./catalog-groups/other"
import { paymentClaimGroup } from "./catalog-groups/payment-claim"
import { reviewGroup } from "./catalog-groups/review"
import { samplingGroup } from "./catalog-groups/sampling"
import { sideStationGroup } from "./catalog-groups/side-station"
import { acceptanceGroup } from "./catalog-groups/acceptance"
import { meetingGroup } from "./catalog-groups/meeting"
import type {
  RecordGroupDef,
  RecordSubTypeDef,
  RecordTailCapability,
  RecordUploadFieldDef,
} from "./catalog-groups/types"

export type {
  RecordBooleanFieldDef,
  RecordChecklistFieldDef,
  RecordChecklistItemDef,
  RecordDateFieldDef,
  RecordDatetimeFieldDef,
  RecordDecimalFieldDef,
  RecordFieldDef,
  RecordFieldType,
  RecordGroupDef,
  RecordHazardFieldDef,
  RecordIntegerFieldDef,
  RecordPercentFieldDef,
  RecordPendingSubTypeDef,
  RecordSelectFieldDef,
  RecordSelectOption,
  RecordSpecialTabDef,
  RecordSubTypeDef,
  RecordTableColumnDef,
  RecordTableFieldDef,
  RecordTailCapability,
  RecordTextareaFieldDef,
  RecordTextFieldDef,
  RecordUploadFieldDef,
} from "./catalog-groups/types"

export type DailyRecordStatus = "draft" | "submitted" | "approved" | "returned" | "voided"

export const RECORD_STATUS_META: Readonly<
  Record<DailyRecordStatus, { readonly label: string; readonly tone: Tone }>
> = {
  draft: { label: "暂存", tone: "gray" },
  submitted: { label: "待审批", tone: "sky" },
  approved: { label: "已通过", tone: "emerald" },
  voided: { label: "已作废", tone: "gray" },
  returned: { label: "已退回", tone: "rose" },
}

/** 12 个分组按固定顺序排列；未实现分组只占位，不进审批页的分组筛选。 */
export const DAILY_RECORD_GROUPS: readonly RecordGroupDef[] = [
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
]

export const DEFAULT_GROUP_CODE = "construction"
export const DEFAULT_SUB_TYPE = "environment"

export function findRecordGroup(groupCode: string): RecordGroupDef | undefined {
  return DAILY_RECORD_GROUPS.find((group) => group.code === groupCode)
}

export function findRecordSubType(
  groupCode: string,
  subType: string,
): RecordGroupDef["subTypes"][number] | undefined {
  return findRecordGroup(groupCode)?.subTypes.find((item) => item.code === subType)
}

/** F-70 未配置例外的子表单默认四项尾部全有。 */
export const FULL_RECORD_TAIL_CAPABILITY: RecordTailCapability = {
  noticeForm: true,
  files: true,
  images: true,
  watermark: true,
}

/** 子表单的尾部能力；未知子类型按默认全有处理。 */
export function recordTailCapability(
  subType: RecordSubTypeDef | null | undefined,
): RecordTailCapability {
  return subType?.tail ?? FULL_RECORD_TAIL_CAPABILITY
}

/** F-71 子表单的专用上传字段；缺省表示没有。 */
export function recordUploadFields(
  subType: RecordSubTypeDef | null | undefined,
): readonly RecordUploadFieldDef[] {
  return subType?.uploads ?? []
}

export function recordGroupLabel(groupCode: string): string {
  return findRecordGroup(groupCode)?.label ?? ""
}

export function isRecordStatus(value: string): value is DailyRecordStatus {
  return Object.hasOwn(RECORD_STATUS_META, value)
}

export function submissionLabel(status?: DailyRecordStatus): string {
  if (status === "returned") return "重新提交"
  if (status === "submitted") return "更新送审"
  return "提交审批"
}

export function recordStatusLabel(status: DailyRecordStatus): string {
  return RECORD_STATUS_META[status].label
}

export function localDateInUtc8(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  return shifted.toISOString().slice(0, 10)
}