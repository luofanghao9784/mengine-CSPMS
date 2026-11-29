import type { RecordGroupDef } from "./types"

const TEXT_LIMIT = 500
const LABOR_COLUMNS = [
  { id: "type", label: "类型", type: "text", required: true, maxLength: TEXT_LIMIT },
  { id: "count", label: "数量", type: "integer", required: true, min: 0, max: 9999 },
] as const

export const constructionGroup: RecordGroupDef = {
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
          placeholder: "天气影响施工时填写，如：降雨导致停工",
        },
      ],
      validate: (content) =>
        content["weatherOk"] === false
          && String(content["impactReason"] ?? "").trim().length === 0
          ? "天气影响施工时必须填写影响原因"
          : null,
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
          placeholder: "如：3# 楼 5 层",
        },
        {
          id: "workName",
          label: "工作名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：主体结构钢筋绑扎",
        },
        {
          id: "progressDescription",
          label: "形象进度",
          type: "textarea",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：混凝土浇筑完成 60%",
        },
        {
          id: "labor",
          label: "管理人员及劳动力",
          type: "table",
          required: false,
          addLabel: "添加劳动力",
          columns: LABOR_COLUMNS,
          maxRows: 20,
        },
        {
          id: "machines",
          label: "施工机械设备",
          type: "table",
          required: false,
          addLabel: "添加机械设备",
          columns: LABOR_COLUMNS,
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
          placeholder: "如：3# 楼 5 层",
        },
        {
          id: "workName",
          label: "工作名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：临边防护检查",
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
          placeholder: "如：现场安全防护到位",
        },
      ],
    },
  ],
}