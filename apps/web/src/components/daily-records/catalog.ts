/**
 * F-37 每日记录前端展示口径。
 *
 * 与 `apps/api/src/data/daily-records-catalog.ts` 保持字段名、必填与长度一致；
 * 本任务不通过 `packages/shared` 共享（避免改共用包），后端仍独立校验。
 */

import type { Tone } from "@/lib/status-tones"

export type DailyRecordStatus = "draft" | "submitted" | "approved" | "returned"

export type RecordFieldType = "text" | "textarea" | "boolean"

export interface RecordFieldDef {
  readonly id: string
  readonly label: string
  readonly type: RecordFieldType
  readonly required: boolean
  readonly maxLength?: number
  readonly placeholder?: string
  readonly defaultBoolean?: boolean
}

export interface RecordRowArrayDef {
  readonly id: "labor" | "machines"
  readonly label: string
  readonly addLabel: string
  readonly typeLabel: string
  readonly countLabel: string
  readonly maxRows: number
}

export interface RecordSubTypeDef {
  readonly code: string
  readonly label: string
  readonly fields: readonly RecordFieldDef[]
  readonly rowArrays?: readonly RecordRowArrayDef[]
}

export interface RecordGroupDef {
  readonly code: string | null
  readonly label: string
  readonly enabled: boolean
  readonly subTypes: readonly RecordSubTypeDef[]
}

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const RECORD_STATUS_META: Readonly<
  Record<DailyRecordStatus, { readonly label: string; readonly tone: Tone }>
> = {
  draft: { label: "暂存", tone: "gray" },
  submitted: { label: "待审批", tone: "sky" },
  approved: { label: "已通过", tone: "emerald" },
  returned: { label: "已退回", tone: "rose" },
}

export const DAILY_RECORD_GROUPS: readonly RecordGroupDef[] = [
  {
    code: "construction",
    label: "施工情况",
    enabled: true,
    subTypes: [
      {
        code: "environment",
        label: "施工环境情况",
        fields: [
          {
            id: "weatherOk",
            label: "天气状况良好，不影响施工",
            type: "boolean",
            required: true,
            defaultBoolean: true,
          },
          {
            id: "impactReason",
            label: "影响原因",
            type: "textarea",
            required: false,
            maxLength: TEXT_LIMIT,
            placeholder: "天气影响施工时填写，如：降雨导致停工（测试）",
          },
        ],
      },
      {
        code: "progress",
        label: "工程施工进展情况",
        fields: [
          {
            id: "constructionPart",
            label: "施工部位",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：演示楼座三层（测试）",
          },
          {
            id: "workName",
            label: "工作名称",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：模板安装（测试）",
          },
          {
            id: "progressDescription",
            label: "形象进度",
            type: "textarea",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：完成 30%（测试）",
          },
        ],
        rowArrays: [
          {
            id: "labor",
            label: "管理人员及劳动力",
            addLabel: "添加劳动力",
            typeLabel: "类型",
            countLabel: "数量",
            maxRows: 20,
          },
          {
            id: "machines",
            label: "施工机械设备",
            addLabel: "添加机械设备",
            typeLabel: "类型",
            countLabel: "数量",
            maxRows: 20,
          },
        ],
      },
      {
        code: "safety",
        label: "施工现场安全生产状况",
        fields: [
          {
            id: "safetyPart",
            label: "安全施工部位",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：演示楼座三层（测试）",
          },
          {
            id: "workName",
            label: "工作名称",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：临边防护检查（测试）",
          },
          {
            id: "safetyManagerPresent",
            label: "安全管理人员到岗",
            type: "boolean",
            required: true,
            defaultBoolean: true,
          },
          {
            id: "specialWorkerQualified",
            label: "特种作业人员资格符合",
            type: "boolean",
            required: true,
            defaultBoolean: true,
          },
          {
            id: "safetyBriefingDone",
            label: "安全技术交底已做",
            type: "boolean",
            required: true,
            defaultBoolean: true,
          },
          {
            id: "otherEvaluation",
            label: "其他评价",
            type: "textarea",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：无（测试）",
          },
        ],
      },
    ],
  },
  {
    code: "inspection",
    label: "巡视检查",
    enabled: true,
    subTypes: [
      {
        code: "quality",
        label: "质量巡视",
        fields: [
          {
            id: "inspectionPart",
            label: "巡查部位",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：演示楼座三层（测试）",
          },
          {
            id: "workName",
            label: "施工工作名称",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：钢筋绑扎（测试）",
          },
          {
            id: "inspectionContent",
            label: "主要巡查内容",
            type: "textarea",
            required: true,
            maxLength: LONG_TEXT_LIMIT,
            placeholder: "如：检查钢筋间距与保护层（测试）",
          },
          {
            id: "issues",
            label: "存在问题及处理情况",
            type: "textarea",
            required: true,
            maxLength: LONG_TEXT_LIMIT,
            placeholder: "如：一处保护层偏小，已要求整改（测试）",
          },
          {
            id: "rectification",
            label: "整改要求",
            type: "textarea",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：复查并留存照片（测试）",
          },
        ],
      },
      {
        code: "safety",
        label: "安全巡视",
        fields: [
          {
            id: "inspectionPart",
            label: "巡查部位",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：演示楼座三层（测试）",
          },
          {
            id: "workName",
            label: "施工工作名称",
            type: "text",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：临边作业（测试）",
          },
          {
            id: "inspectionContent",
            label: "主要巡查内容",
            type: "textarea",
            required: true,
            maxLength: LONG_TEXT_LIMIT,
            placeholder: "如：检查临边防护与安全帽佩戴（测试）",
          },
          {
            id: "issues",
            label: "存在问题及处理情况",
            type: "textarea",
            required: true,
            maxLength: LONG_TEXT_LIMIT,
            placeholder: "如：一处防护缺失，已当场整改（测试）",
          },
          {
            id: "rectification",
            label: "整改要求",
            type: "textarea",
            required: true,
            maxLength: TEXT_LIMIT,
            placeholder: "如：复查防护恢复情况（测试）",
          },
        ],
      },
    ],
  },
  { code: null, label: "旁站", enabled: false, subTypes: [] },
  { code: null, label: "报验记录", enabled: false, subTypes: [] },
  { code: null, label: "见证取样和平行检验", enabled: false, subTypes: [] },
  { code: null, label: "审查审核", enabled: false, subTypes: [] },
  { code: null, label: "验收情况", enabled: false, subTypes: [] },
  { code: null, label: "检查", enabled: false, subTypes: [] },
  { code: null, label: "会议情况", enabled: false, subTypes: [] },
  { code: null, label: "工程款支付及索赔", enabled: false, subTypes: [] },
  { code: null, label: "工程单据", enabled: false, subTypes: [] },
  { code: null, label: "其他/工作记录及总结", enabled: false, subTypes: [] },
]

export const DEFAULT_GROUP_CODE = "construction"
export const DEFAULT_SUB_TYPE = "environment"

export function findRecordGroup(groupCode: string): RecordGroupDef | undefined {
  return DAILY_RECORD_GROUPS.find((group) => group.code === groupCode)
}

export function findRecordSubType(
  groupCode: string,
  subType: string,
): RecordSubTypeDef | undefined {
  return findRecordGroup(groupCode)?.subTypes.find((item) => item.code === subType)
}

export function isRecordStatus(value: string): value is DailyRecordStatus {
  return Object.hasOwn(RECORD_STATUS_META, value)
}

export function recordStatusLabel(status: DailyRecordStatus): string {
  return RECORD_STATUS_META[status].label
}

export function localDateInUtc8(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  return shifted.toISOString().slice(0, 10)
}