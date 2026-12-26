import type { RecordGroupDef, RecordUploadFieldDef } from "./types"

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
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写检查单位",
  },
  {
    id: "inspectors",
    label: "检查人员",
    type: "text",
    required: false,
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

/** F-73 外部检查专用上传（立达键名与标签；前端不需要归档目录 id）。 */
const EXTERNAL_UPLOADS: readonly RecordUploadFieldDef[] = [
  { code: "external_check_record", label: "上传外部检查记录", kind: "image", max: Number.POSITIVE_INFINITY },
  { code: "sign_in_photos", label: "上传检查签到表及人员照片", kind: "image", max: Number.POSITIVE_INFINITY },
]

/** F-73 农民工专项检查专用上传（立达键名与标签；四项都只留在记录里，不归档）。 */
const MIGRANT_WORKER_UPLOADS: readonly RecordUploadFieldDef[] = [
  { code: "real_name_roster", label: "上传农民工实名制花名册", kind: "file", max: 3 },
  { code: "attendance_record", label: "上传实名制通道打卡记录", kind: "file", max: 3 },
  { code: "spot_check_form", label: "上传农民工现场抽查表", kind: "file", max: 3 },
  { code: "other_check_record", label: "上传其他检查记录", kind: "file", max: 3 },
]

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
          required: false,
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
      // F-70 立达 check_external：有联系单/通知单与水印，没有公共尾部上传文件、上传图片。
      tail: { noticeForm: true, files: false, images: false, watermark: true },
      uploads: EXTERNAL_UPLOADS,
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
      // F-73 纠正 F-70：立达农民工专项检查没有公共尾部「上传文件:」
      // （上一批把上传框的按钮文字误认成尾部）；四项公共尾部全无，
      // 上传改由表单自带的命名上传框承担。
      tail: { noticeForm: false, files: false, images: false, watermark: false },
      uploads: MIGRANT_WORKER_UPLOADS,
    },
  ],
}