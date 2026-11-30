import type { RecordGroupDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const otherGroup: RecordGroupDef = {
  code: "other",
  label: "其他/工作记录及总结",
  enabled: true,
  subTypes: [
    {
      code: "other",
      label: "其他",
      fields: [
        {
          id: "unit",
          label: "单位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写单位",
        },
        {
          id: "person",
          label: "人员",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写人员",
        },
        {
          id: "content",
          label: "内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写记录内容",
        },
      ],
    },
    {
      code: "summary",
      label: "总结",
      // F-70 立达 company_daily/summary：有上传文件、上传图片与水印，没有联系单/通知单。
      tail: { noticeForm: false, files: true, images: true, watermark: true },
      fields: [
        {
          id: "projectName",
          label: "项目名",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写项目名",
        },
        {
          id: "agency",
          label: "项目监理机构",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写项目监理机构",
        },
        {
          id: "contractPerformance",
          label: "建设工程监理合同履约情况",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写合同履约情况",
        },
        {
          id: "effectiveness",
          label: "监理工作成效",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写监理工作成效",
        },
        {
          id: "issuesHandling",
          label: "监理工作中发现的问题及处理情况",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写发现的问题及处理情况",
        },
        {
          id: "suggestions",
          label: "说明和建议",
          type: "textarea",
          required: false,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写说明和建议",
        },
      ],
    },
  ],
}