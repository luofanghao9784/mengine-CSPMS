import type { RecordGroupDef, RecordFieldDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const PAYMENT_TYPE_OPTIONS = [
  { value: "design", label: "设计单位" },
  { value: "survey", label: "勘察单位" },
  { value: "monitoring", label: "监测单位" },
  { value: "supervision", label: "监理单位" },
  { value: "other", label: "其他单位" },
] as const

const paymentFields: readonly RecordFieldDef[] = [
  {
    id: "requestUnit",
    label: "请款单位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：某施工单位",
  },
  {
    id: "totalInvestment",
    label: "建安总投资（元）",
    type: "decimal",
    required: false,
    currency: true,
  },
  {
    id: "contractAmount",
    label: "合同金额（元）",
    type: "decimal",
    required: true,
    currency: true,
  },
  {
    id: "periodNo",
    label: "申报期数",
    type: "integer",
    required: true,
    min: 1,
  },
  {
    id: "declaredValue",
    label: "申报产值（元）",
    type: "decimal",
    required: true,
    currency: true,
  },
  {
    id: "supervisorApprovedValue",
    label: "监理审核产值（元）",
    type: "decimal",
    required: true,
    currency: true,
  },
  {
    id: "auditApprovedValue",
    label: "审计审核产值（元）",
    type: "decimal",
    required: false,
    currency: true,
  },
  {
    id: "ownerAuditValue",
    label: "业主审计产值（元）",
    type: "decimal",
    required: false,
    currency: true,
  },
  {
    id: "paymentRatio",
    label: "合同支付比例（%）",
    type: "percent",
    required: true,
  },
  {
    id: "payableAmount",
    label: "本期应支付金额（元）",
    type: "decimal",
    required: false,
    currency: true,
  },
  {
    id: "actualPaidAmount",
    label: "实际本期支付金额（元）",
    type: "decimal",
    required: true,
    currency: true,
  },
  {
    id: "supervisorOpinion",
    label: "监理单位审核意见",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写监理单位审核意见",
  },
]

const claimUnitField: RecordFieldDef = {
  id: "claimUnit",
  label: "索赔单位",
  type: "text",
  required: true,
  maxLength: TEXT_LIMIT,
  placeholder: "如：某施工单位",
}

const claimDateField: RecordFieldDef = {
  id: "claimDate",
  label: "索赔时间",
  type: "date",
  required: true,
}

const claimTailFields: readonly RecordFieldDef[] = [
  {
    id: "reason",
    label: "索赔事由",
    type: "textarea",
    required: true,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写索赔事由",
  },
  {
    id: "supervisorOpinion",
    label: "监理审核意见",
    type: "textarea",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写监理审核意见",
  },
  {
    id: "ownerOpinion",
    label: "建设单位审批意见",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写建设单位审批意见",
  },
  {
    id: "auditOpinion",
    label: "审计审核意见",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写审计审核意见",
  },
  {
    id: "approvalDate",
    label: "审批日期",
    type: "date",
    required: false,
  },
]

function approvalDateRule(content: Readonly<Record<string, unknown>>): string | null {
  const claimDate = String(content["claimDate"] ?? "")
  const approvalDate = String(content["approvalDate"] ?? "")
  if (claimDate.length > 0 && approvalDate.length > 0 && approvalDate < claimDate) {
    return "审批日期不得早于索赔时间"
  }
  return null
}

const costClaimFields: readonly RecordFieldDef[] = [
  claimUnitField,
  claimDateField,
  {
    id: "claimAmount",
    label: "索赔金额（元）",
    type: "decimal",
    required: true,
    currency: true,
  },
  ...claimTailFields,
  {
    id: "approvedAmount",
    label: "审批金额（元）",
    type: "decimal",
    required: false,
    currency: true,
  },
]

const scheduleClaimFields: readonly RecordFieldDef[] = [
  claimUnitField,
  {
    id: "part",
    label: "部位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：3# 楼主体结构",
  },
  claimDateField,
  {
    id: "claimDays",
    label: "索赔工期（天）",
    type: "integer",
    required: true,
    min: 1,
  },
  ...claimTailFields,
  {
    id: "approvedDays",
    label: "审批工期（天）",
    type: "integer",
    required: false,
    min: 1,
  },
]

export const paymentClaimGroup: RecordGroupDef = {
  code: "payment_claim",
  label: "工程款支付及索赔",
  enabled: true,
  subTypes: [
    {
      code: "construction_payment",
      label: "施工款项支付情况",
      fields: [
        { id: "contractFileId", label: "关联合同", type: "text", required: false, maxLength: 36 },
        ...paymentFields,
        { id: "notes", label: "备注", type: "text", required: false, maxLength: TEXT_LIMIT },
      ],
    },
    {
      code: "other_payment",
      label: "其他款项支付情况",
      fields: [
        {
          id: "paymentType",
          label: "款项类型",
          type: "select",
          required: true,
          options: PAYMENT_TYPE_OPTIONS,
        },
        ...paymentFields,
      ],
    },
    {
      code: "investment_advice",
      label: "投资建议书",
      // F-70 立达 notice_investment：没有联系单/通知单、上传文件、上传图片、水印内容。
      tail: { noticeForm: false, files: false, images: false, watermark: false },
      fields: [
        {
          id: "number",
          label: "编号",
          type: "text",
          required: false,
          maxLength: TEXT_LIMIT,
        },
        {
          id: "reason",
          label: "事由",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写投资控制事由",
        },
        {
          id: "amount",
          label: "涉及金额（元）",
          type: "decimal",
          required: false,
          currency: true,
        },
        {
          id: "advice",
          label: "投资控制建议",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写投资控制建议",
        },
        {
          id: "recipient",
          label: "发文对象",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写发文对象",
        },
        {
          id: "content",
          label: "内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写建议书内容",
        },
        {
          id: "archived",
          label: "是否归档",
          type: "boolean",
          required: true,
          defaultBoolean: false,
        },
        {
          id: "majorQualityDefect",
          label: "是否重大质量缺陷",
          type: "boolean",
          required: true,
          defaultBoolean: false,
        },
        {
          id: "majorSafetyHazard",
          label: "是否重大安全隐患",
          type: "boolean",
          required: true,
          defaultBoolean: false,
        },
      ],
    },
    {
      code: "cost_claim",
      label: "费用索赔",
      fields: costClaimFields,
      validate: approvalDateRule,
    },
    {
      code: "schedule_claim",
      label: "工期索赔",
      fields: scheduleClaimFields,
      validate: approvalDateRule,
    },
  ],
}