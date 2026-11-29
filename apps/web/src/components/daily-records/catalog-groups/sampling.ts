import type { RecordGroupDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const PARALLEL_RESULT_OPTIONS = [
  { value: "pass", label: "合格" },
  { value: "fail", label: "不合格" },
] as const

export const samplingGroup: RecordGroupDef = {
  code: "sampling",
  label: "见证取样和平行检验",
  enabled: true,
  subTypes: [
    {
      code: "witness",
      label: "见证取样",
      fields: [
        {
          id: "sampleName",
          label: "样品名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：钢筋",
        },
        {
          id: "samplingPart",
          label: "取样部位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：3# 楼 5 层",
        },
        {
          id: "sampleModel",
          label: "样品型号",
          type: "text",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "如：HRB400E φ20",
        },
        {
          id: "quantity",
          label: "数量",
          type: "decimal",
          required: true,
        },
        {
          id: "unit",
          label: "样品单位",
          type: "text",
          required: true,
          maxLength: 20,
          placeholder: "如：组",
        },
        {
          id: "manufacturer",
          label: "生产厂家",
          type: "text",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "如：某钢厂",
        },
        {
          id: "witness",
          label: "见证人",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写姓名",
        },
        {
          id: "sampledAt",
          label: "取样时间",
          type: "datetime",
          required: true,
        },
        {
          id: "sentAt",
          label: "送样时间",
          type: "datetime",
          required: false,
        },
        {
          id: "reportDueDate",
          label: "复检/监测报告日期",
          type: "date",
          required: false,
        },
        {
          id: "meetsDesign",
          label: "是否满足设计要求",
          type: "boolean",
          required: false,
        },
      ],
      validate: (content) => {
        const sampledAt = String(content["sampledAt"] ?? "")
        const sentAt = String(content["sentAt"] ?? "")
        if (sampledAt.length > 0 && sentAt.length > 0 && sentAt < sampledAt) {
          return "送样时间不得早于取样时间"
        }
        return null
      },
    },
    {
      code: "parallel",
      label: "平行检验",
      fields: [
        {
          id: "testPart",
          label: "检验部位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：3# 楼 5 层",
        },
        {
          id: "testItem",
          label: "检验项目",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：钢筋保护层厚度",
        },
        {
          id: "quantity",
          label: "检验数量",
          type: "text",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "如：5 处",
        },
        {
          id: "inspector",
          label: "检验人员",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写姓名",
        },
        {
          id: "testContent",
          label: "检验内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "如：抽测钢筋保护层厚度",
        },
        {
          id: "result",
          label: "检验结果",
          type: "select",
          required: true,
          options: PARALLEL_RESULT_OPTIONS,
        },
        {
          id: "issues",
          label: "存在问题及处理情况",
          type: "textarea",
          required: false,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "检验结果为不合格时必填",
        },
        {
          id: "rectification",
          label: "整改要求",
          type: "textarea",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "如：复查并留存记录",
        },
      ],
      validate: (content) =>
        content["result"] === "fail"
          && String(content["issues"] ?? "").trim().length === 0
          ? "检验结果为不合格时必须填写存在问题及处理情况"
          : null,
    },
  ],
}