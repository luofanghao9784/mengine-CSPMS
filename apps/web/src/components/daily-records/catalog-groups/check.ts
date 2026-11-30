import type { RecordGroupDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const CHECK_CATEGORY_OPTIONS = [
  { value: "quality", label: "质量类" },
  { value: "safety", label: "安全类" },
] as const

const PROBLEM_COLUMNS = [
  {
    id: "description",
    label: "问题描述",
    type: "textarea",
    required: true,
    maxLength: LONG_TEXT_LIMIT,
  },
  {
    id: "requirement",
    label: "整改要求",
    type: "textarea",
    required: true,
    maxLength: TEXT_LIMIT,
  },
  {
    id: "responsibleUnit",
    label: "责任单位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
  },
] as const

const replyDateRule = (content: Readonly<Record<string, unknown>>): string | null => {
  const checkDate = String(content["checkDate"] ?? "")
  const replyDate = String(content["replyDate"] ?? "")
  return checkDate.length > 0 && replyDate.length > 0 && replyDate < checkDate
    ? "回复日期不得早于检查日期"
    : null
}

const PERIOD_FIELDS = [
  {
    id: "topic",
    label: "检查主题",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写检查主题",
  },
  {
    id: "organizer",
    label: "组织检查单位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写组织检查单位",
  },
  {
    id: "checkUnit",
    label: "检查单位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写检查单位",
  },
  {
    id: "inspectors",
    label: "检查人员",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写姓名，多人用顿号分隔",
  },
  {
    id: "checkDate",
    label: "检查日期",
    type: "date",
    required: true,
  },
  {
    id: "problems",
    label: "检查问题",
    type: "table",
    required: true,
    addLabel: "添加问题",
    maxRows: 20,
    columns: PROBLEM_COLUMNS,
  },
  {
    id: "replyDate",
    label: "回复日期",
    type: "date",
    required: false,
  },
  {
    id: "handling",
    label: "处理情况",
    type: "textarea",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写处理情况",
  },
] as const

export const checkGroup: RecordGroupDef = {
  code: "check",
  label: "检查",
  enabled: true,
  subTypes: [
    {
      code: "periodic",
      label: "周期检查",
      fields: PERIOD_FIELDS,
      validate: replyDateRule,
      // F-70 立达 check_period：有联系单/通知单、有上传图片和水印，没有上传文件。
      tail: { noticeForm: true, files: false, images: true, watermark: true },
    },
    {
      code: "special",
      label: "专项检查",
      fields: [
        {
          id: "category",
          label: "类别",
          type: "select",
          required: true,
          options: CHECK_CATEGORY_OPTIONS,
        },
        ...PERIOD_FIELDS,
      ],
      validate: replyDateRule,
      // F-70 立达 check_special_project：同周期检查，没有上传文件。
      tail: { noticeForm: true, files: false, images: true, watermark: true },
    },
    {
      code: "external",
      label: "外部检查",
      fields: [
        {
          id: "reason",
          label: "检查事由",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写检查事由",
        },
        {
          id: "category",
          label: "类别",
          type: "select",
          required: true,
          options: CHECK_CATEGORY_OPTIONS,
        },
        {
          id: "checkUnit",
          label: "检查单位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写检查单位",
        },
        {
          id: "checkDate",
          label: "检查日期",
          type: "date",
          required: true,
        },
        {
          id: "record",
          label: "外部检查记录",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写检查内容及问题",
        },
        {
          id: "replyDate",
          label: "回复日期",
          type: "date",
          required: false,
        },
        {
          id: "handling",
          label: "处理情况",
          type: "textarea",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "填写处理情况",
        },
      ],
      validate: replyDateRule,
      // F-70 立达 check_external：有联系单/通知单与水印，没有上传文件、上传图片。
      tail: { noticeForm: true, files: false, images: false, watermark: true },
    },
    {
      code: "migrant_worker",
      label: "农民工专项检查",
      fields: [
        {
          id: "inspector",
          label: "检查人",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写姓名",
        },
        {
          id: "checkDate",
          label: "检查日期",
          type: "date",
          required: true,
        },
        {
          id: "content",
          label: "检查内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写检查内容",
        },
        {
          id: "issues",
          label: "存在问题及处理情况",
          type: "textarea",
          required: false,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写存在问题及处理情况",
        },
        {
          id: "replied",
          label: "检查记录是否回复",
          type: "boolean",
          required: true,
          defaultBoolean: false,
        },
      ],
      // F-70 立达 check_migrant_worker：只有上传文件。
      tail: { noticeForm: false, files: true, images: false, watermark: false },
    },
  ],
}