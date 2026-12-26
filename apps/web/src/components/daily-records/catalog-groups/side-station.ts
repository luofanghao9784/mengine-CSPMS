import type { RecordFieldDef, RecordGroupDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

const sideStationFields: RecordGroupDef["subTypes"][number]["fields"] = [
  {
    id: "keyPartProcess",
    label: "旁站关键部位/关键工序",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：土方回填、桩基浇筑、结构混凝土、防水、大体积混凝土、顶管盾构",
  },
  {
    id: "contractor",
    label: "施工单位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写施工单位名称",
  },
  {
    id: "sidePart",
    label: "旁站部位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：1# 楼基础",
  },
  {
    id: "startAt",
    label: "旁站开始时间",
    type: "datetime",
    required: true,
  },
  {
    id: "endAt",
    label: "旁站结束时间",
    type: "datetime",
    required: true,
  },
  {
    id: "managersPresent",
    label: "施工单位管理人员到岗",
    type: "boolean",
    required: true,
    defaultBoolean: true,
  },
  {
    id: "workersInput",
    label: "作业人员投入情况",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "如：木工 8 人、钢筋工 6 人",
  },
  {
    id: "materialCheck",
    label: "材料检查验收情况",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写材料检查验收情况",
  },
  {
    id: "machinery",
    label: "机械设备情况",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写机械设备情况",
  },
  {
    id: "planConformity",
    label: "与方案、设计符合情况",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写与方案、设计的符合情况",
  },
  {
    id: "testingSampling",
    label: "试验检测/见证取样情况",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写试验检测或见证取样情况",
  },
  {
    id: "otherWork",
    label: "其他工作",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写其他工作",
  },
  {
    id: "constructionStatus",
    label: "关键工序施工情况",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写关键工序施工情况",
  },
  {
    id: "issues",
    label: "发现的问题及处理情况",
    type: "textarea",
    required: true,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写发现的问题及处理情况",
  },
  {
    id: "rectification",
    label: "整改要求",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写整改要求",
  },
]

const validate = (content: Readonly<Record<string, unknown>>): string | null => {
  const startAt = String(content["startAt"] ?? "")
  const endAt = String(content["endAt"] ?? "")
  if (startAt.length > 0 && endAt.length > 0 && endAt < startAt) {
    return "旁站结束时间不得早于开始时间"
  }
  return null
}

const hazardSideStationFields: readonly RecordFieldDef[] = [
  {
    id: "hazardId",
    label: "危大工程清单序号",
    type: "hazard",
    required: true,
  },
  {
    id: "onsiteSupervisionName",
    label: "旁站的关键部位、关键工序",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写旁站的关键部位、关键工序",
  },
  {
    id: "siteContractor",
    label: "施工单位",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写或选择施工单位",
  },
  {
    id: "part",
    label: "旁站部位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：1# 楼基础",
  },
  {
    id: "startTime",
    label: "旁站开始时间",
    type: "datetime",
    required: false,
  },
  {
    id: "endTime",
    label: "旁站结束时间",
    type: "datetime",
    required: false,
  },
  {
    id: "managementPersonnelOnDuty",
    label: "管理人员到岗情况",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写管理人员到岗情况",
  },
  {
    id: "personnelInputSituation",
    label: "施工作业人员投入情况",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写施工作业人员投入情况",
  },
  {
    id: "materialComponentsInspectionAcceptanceStatus",
    label: "安全措施主要材料构配件及检查验收情况",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写材料构配件及检查验收情况",
  },
  {
    id: "equipmentQuantity",
    label: "施工机械设备种类及数量",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写施工机械设备种类及数量",
  },
  {
    id: "meetConditions",
    label: "施工与方案、设计的符合情况",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写施工与方案、设计的符合情况",
  },
  {
    id: "safetyTestingAndInspection",
    label: "安全试验检测",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写安全试验检测情况",
  },
  {
    id: "otherWorkSituations",
    label: "安全旁站监理其他工作情况",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写安全旁站监理其他工作情况",
  },
  {
    id: "issuesHandlingSituations",
    label: "发现的问题及处理情况",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写发现的问题及处理情况",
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

const validateHazard = (content: Readonly<Record<string, unknown>>): string | null => {
  const startTime = String(content["startTime"] ?? "")
  const endTime = String(content["endTime"] ?? "")
  if (startTime.length > 0 && endTime.length > 0 && endTime < startTime) {
    return "旁站结束时间不得早于开始时间"
  }
  return null
}

export const sideStationGroup: RecordGroupDef = {
  code: "side_station",
  label: "旁站",
  enabled: true,
  subTypes: [
    {
      code: "quality",
      label: "质量旁站",
      fields: sideStationFields,
      validate,
    },
    {
      code: "safety",
      label: "安全旁站",
      fields: sideStationFields,
      validate,
    },
    {
      code: "hazard",
      label: "危大旁站",
      fields: hazardSideStationFields,
      validate: validateHazard,
    },
  ],
}