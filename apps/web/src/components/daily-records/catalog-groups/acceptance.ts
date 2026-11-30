import type { RecordFieldDef, RecordGroupDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const EQUIPMENT_CONCLUSION_OPTIONS = [
  { value: "approved", label: "同意进场" },
  { value: "rejected", label: "不同意进场" },
] as const

export const ACCEPTANCE_RESULT_OPTIONS = [
  { value: "pass", label: "通过" },
  { value: "fail", label: "不通过" },
] as const

export const HAZARD_ACCEPTANCE_RESULT_OPTIONS = [
  { value: "pass", label: "验收通过" },
  { value: "fail", label: "验收不通过" },
] as const

const equipmentEntryFields: readonly RecordFieldDef[] = [
  {
    id: "equipmentName",
    label: "设备名称",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：塔式起重机",
  },
  {
    id: "specification",
    label: "规格型号",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "如：QTZ63",
  },
  {
    id: "quantity",
    label: "数量",
    type: "decimal",
    required: true,
  },
  {
    id: "unit",
    label: "单位",
    type: "text",
    required: true,
    maxLength: 20,
    placeholder: "如：台",
  },
  {
    id: "manufacturer",
    label: "生产厂家",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写生产厂家",
  },
  {
    id: "ownerUnit",
    label: "产权单位",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写产权单位",
  },
  {
    id: "installUnit",
    label: "安装单位",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写安装单位",
  },
  {
    id: "applicantUnit",
    label: "报验单位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写报验单位",
  },
  {
    id: "acceptor",
    label: "监理验收人",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写姓名",
  },
  {
    id: "entryDate",
    label: "进场日期",
    type: "date",
    required: true,
  },
  {
    id: "nextCheckDate",
    label: "下次检查日期",
    type: "date",
    required: false,
  },
  {
    id: "exitDate",
    label: "退场日期",
    type: "date",
    required: false,
  },
  {
    id: "conclusion",
    label: "审核结论",
    type: "select",
    required: true,
    options: EQUIPMENT_CONCLUSION_OPTIONS,
  },
  {
    id: "rejectReason",
    label: "不同意原因",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "审核结论为不同意进场时必填",
  },
]

function acceptanceFields(): readonly RecordFieldDef[] {
  return [
    {
      id: "workName",
      label: "验收工作名称",
      type: "text",
      required: true,
      maxLength: TEXT_LIMIT,
      placeholder: "填写验收工作名称",
    },
    {
      id: "part",
      label: "验收部位",
      type: "text",
      required: true,
      maxLength: TEXT_LIMIT,
      placeholder: "如：1# 楼 3 层",
    },
    {
      id: "applicantUnit",
      label: "报验单位",
      type: "text",
      required: true,
      maxLength: TEXT_LIMIT,
      placeholder: "填写报验单位",
    },
    {
      id: "acceptors",
      label: "验收人员",
      type: "text",
      required: true,
      maxLength: TEXT_LIMIT,
      placeholder: "填写姓名",
    },
    {
      id: "acceptedAt",
      label: "验收时间",
      type: "datetime",
      required: true,
    },
    {
      id: "result",
      label: "验收结果",
      type: "select",
      required: true,
      options: ACCEPTANCE_RESULT_OPTIONS,
    },
    {
      id: "issues",
      label: "存在问题及处理情况",
      type: "textarea",
      required: false,
      maxLength: LONG_TEXT_LIMIT,
      placeholder: "验收结果为不通过时必填",
    },
    {
      id: "rectificationRequirement",
      label: "整改要求",
      type: "textarea",
      required: false,
      maxLength: TEXT_LIMIT,
      placeholder: "填写整改要求",
    },
    {
      id: "rectificationStatus",
      label: "整改情况",
      type: "textarea",
      required: false,
      maxLength: TEXT_LIMIT,
      placeholder: "填写整改情况",
    },
    // 分部/单位工程验收与安全/检验批共用本字段；其是否生成提醒事件立达口径未获取。
    {
      id: "reminderTime",
      label: "提醒时间设置",
      type: "datetime",
      required: false,
    },
  ]
}

const validateAcceptance = (content: Readonly<Record<string, unknown>>): string | null =>
  content["result"] === "fail"
    && String(content["issues"] ?? "").trim().length === 0
    ? "验收结果为不通过时必须填写存在问题及处理情况"
    : null

const validateEquipmentEntry = (content: Readonly<Record<string, unknown>>): string | null => {
  const entryDate = String(content["entryDate"] ?? "")
  const nextCheckDate = String(content["nextCheckDate"] ?? "")
  const exitDate = String(content["exitDate"] ?? "")
  const rejectReason = String(content["rejectReason"] ?? "").trim()
  if (nextCheckDate.length > 0 && entryDate.length > 0 && nextCheckDate < entryDate) {
    return "下次检查日期不得早于进场日期"
  }
  if (exitDate.length > 0 && entryDate.length > 0 && exitDate < entryDate) {
    return "退场日期不得早于进场日期"
  }
  if (content["conclusion"] === "rejected" && rejectReason.length === 0) {
    return "审核结论为不同意进场时必须填写不同意原因"
  }
  if (content["conclusion"] === "approved" && rejectReason.length > 0) {
    return "审核结论为同意进场时不同意原因必须为空"
  }
  return null
}

const hazardAcceptanceFields: readonly RecordFieldDef[] = [
  {
    id: "hazardId",
    label: "危大工程清单序号",
    type: "hazard",
    required: true,
  },
  {
    id: "part",
    label: "验收部位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：1# 楼 3 层",
  },
  {
    id: "inspectionUnit",
    label: "报验单位",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写或选择报验单位",
  },
  {
    id: "inspector",
    label: "参加验收人员",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写姓名",
  },
  {
    id: "acceptanceTime",
    label: "验收时间",
    type: "datetime",
    required: false,
  },
  {
    id: "acceptanceResult",
    label: "验收结果",
    type: "select",
    required: false,
    options: HAZARD_ACCEPTANCE_RESULT_OPTIONS,
  },
  {
    id: "existingProblem",
    label: "存在问题及处理情况",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写存在问题及处理情况",
  },
  {
    id: "rectificationRequirements",
    label: "整改要求",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写整改要求",
  },
]

export const acceptanceGroup: RecordGroupDef = {
  code: "acceptance",
  label: "验收情况",
  enabled: true,
  subTypes: [
    {
      code: "equipment_entry",
      label: "施工机械设备进场验收",
      fields: equipmentEntryFields,
      validate: validateEquipmentEntry,
    },
    {
      code: "safety",
      label: "安全验收",
      fields: acceptanceFields(),
      validate: validateAcceptance,
    },
    {
      code: "inspection_lot",
      label: "检验批·分项工程验收",
      fields: acceptanceFields(),
      validate: validateAcceptance,
    },
    {
      code: "division",
      label: "分部工程验收",
      fields: acceptanceFields(),
      validate: validateAcceptance,
    },
    {
      code: "unit",
      label: "单位工程验收",
      fields: acceptanceFields(),
      validate: validateAcceptance,
    },
    {
      code: "hazard",
      label: "危大工程验收",
      fields: hazardAcceptanceFields,
    },
  ],
}