import type { RecordGroupDef, RecordFieldDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

const issuerField: RecordFieldDef = {
  id: "issuer",
  label: "发文单位",
  type: "text",
  required: true,
  maxLength: TEXT_LIMIT,
  placeholder: "如：某监理单位",
}

const recipientField: RecordFieldDef = {
  id: "recipient",
  label: "发文对象",
  type: "text",
  required: true,
  maxLength: TEXT_LIMIT,
  placeholder: "如：某施工单位",
}

const notesField: RecordFieldDef = {
  id: "notes",
  label: "注意事项",
  type: "textarea",
  required: false,
  maxLength: TEXT_LIMIT,
  placeholder: "填写注意事项",
}

export const documentGroup: RecordGroupDef = {
  code: "document",
  label: "工程单据",
  enabled: true,
  subTypes: [
    {
      code: "contact_sheet",
      label: "工作联系单",
      fields: [
        issuerField,
        recipientField,
        {
          id: "cc",
          label: "抄送单位",
          type: "text",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "填写抄送单位",
        },
        {
          id: "subject",
          label: "事由",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写工作联系事由",
        },
        {
          id: "content",
          label: "内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写工作联系单内容",
        },
        notesField,
        {
          id: "replyRequired",
          label: "是否需要回复",
          type: "boolean",
          required: false,
        },
        {
          id: "replied",
          label: "检查记录是否回复",
          type: "boolean",
          required: true,
          defaultBoolean: false,
        },
        {
          id: "replyStatus",
          label: "回复情况",
          type: "textarea",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "填写回复情况",
        },
      ],
    },
    {
      code: "design_change",
      label: "设计变更通知单",
      fields: [
        issuerField,
        recipientField,
        {
          id: "subject",
          label: "变更事由",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写变更事由",
        },
        {
          id: "content",
          label: "变更内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写设计变更内容",
        },
        { id: "amount", label: "涉及金额（元）", type: "decimal", required: false, currency: true },
        notesField,
      ],
    },
    {
      code: "site_visa",
      label: "工程签证",
      fields: [
        {
          id: "visaParty",
          label: "签证人员（单位）",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写签证人员及单位",
        },
        {
          id: "part",
          label: "部位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：3# 楼主体结构",
        },
        {
          id: "content",
          label: "签证内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写签证内容",
        },
        {
          id: "quantityOrAmount",
          label: "涉及工程量或金额",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：C30 混凝土 12 立方米",
        },
      ],
    },
    {
      code: "price_inquiry",
      label: "询价工作",
      fields: [
        {
          id: "department",
          label: "组织询价部门",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写组织询价部门",
        },
        {
          id: "inquirers",
          label: "询价人员（单位）",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写询价人员及单位",
        },
        {
          id: "content",
          label: "询价内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写询价内容",
        },
        {
          id: "method",
          label: "询价手段",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写询价手段",
        },
        {
          id: "confirmedPrice",
          label: "确认价格（元）",
          type: "decimal",
          required: false,
          currency: true,
        },
      ],
    },
  ],
}