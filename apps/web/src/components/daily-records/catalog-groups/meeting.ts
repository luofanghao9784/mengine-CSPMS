import type { RecordFieldDef, RecordGroupDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const MEETING_CATEGORY_OPTIONS = [
  { value: "quality", label: "质量类" },
  { value: "safety", label: "安全类" },
] as const

function meetingBaseFields(): readonly RecordFieldDef[] {
  return [
    {
      id: "meetingAt",
      label: "会议时间",
      type: "datetime",
      required: true,
    },
    {
      id: "location",
      label: "会议地点",
      type: "text",
      required: true,
      maxLength: TEXT_LIMIT,
      placeholder: "填写会议地点",
    },
    {
      id: "host",
      label: "会议主持人",
      type: "text",
      required: true,
      maxLength: TEXT_LIMIT,
      placeholder: "填写姓名",
    },
    {
      id: "recorder",
      label: "会议记录人",
      type: "text",
      required: true,
      maxLength: TEXT_LIMIT,
      placeholder: "填写姓名",
    },
  ]
}

const meetingContent: RecordFieldDef = {
  id: "content",
  label: "会议内容",
  type: "textarea",
  required: false,
  maxLength: LONG_TEXT_LIMIT,
}

const reminderFields: RecordFieldDef[] = [
  { id: "reminderContent", label: "需提醒事件内容", type: "textarea", required: false, maxLength: LONG_TEXT_LIMIT },
  { id: "reminderTime", label: "提醒时间设置", type: "datetime", required: false },
]

export const meetingGroup: RecordGroupDef = {
  code: "meeting",
  label: "会议情况",
  enabled: true,
  subTypes: [
    {
      code: "first_site",
      label: "第一次工地会议",
      fields: [
        {
          id: "topic",
          label: "会议主题",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写会议主题",
        },
        ...meetingBaseFields(),
        meetingContent,
      ],
    },
    {
      code: "regular",
      label: "监理例会",
      fields: [
        {
          id: "meetingName",
          label: "会议名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：监理例会",
        },
        {
          id: "session",
          label: "会议期数",
          type: "integer",
          required: true,
          min: 1,
        },
        ...meetingBaseFields(),
        ...reminderFields,
        meetingContent,
      ],
    },
    {
      code: "topic",
      label: "专题会议",
      fields: [
        {
          id: "topic",
          label: "会议主题",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写会议主题",
        },
        {
          id: "category",
          label: "类别",
          type: "select",
          required: true,
          options: MEETING_CATEGORY_OPTIONS,
        },
        ...meetingBaseFields(),
        ...reminderFields,
        meetingContent,
      ],
    },
  ],
}