import type { RecordFieldDef, RecordGroupDef, RecordSubTypeDef } from "./types"

import { HAZARD_INSPECTION_ITEMS } from "../hazard-check-items"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

const hazardInspectionFields: readonly RecordFieldDef[] = [
  {
    id: "hazardId",
    label: "危大工程清单序号",
    type: "hazard",
    required: true,
  },
  {
    id: "part",
    label: "巡视检查部位",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "如：3# 楼 5 层",
  },
  {
    id: "constructionUnit",
    label: "施工单位",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写或选择施工单位",
  },
  {
    id: "monitoringPersonnel",
    label: "巡视检查人员",
    type: "text",
    required: false,
    maxLength: TEXT_LIMIT,
    placeholder: "填写姓名",
  },
  {
    id: "inspectionItems",
    label: "巡视检查情况",
    type: "checklist",
    required: false,
    items: HAZARD_INSPECTION_ITEMS,
  },
  {
    id: "otherSituation",
    label: "其他评价",
    type: "textarea",
    required: false,
    maxLength: LONG_TEXT_LIMIT,
    placeholder: "填写其他评价",
  },
  {
    id: "problemHandle",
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

const hazardInspection: RecordSubTypeDef = {
  code: "hazard",
  label: "危大巡视",
  fields: hazardInspectionFields,
}

export const inspectionGroup: RecordGroupDef = {
  code: "inspection",
  label: "巡视检查",
  enabled: true,
  subTypes: [
    {
      code: "quality",
      label: "质量巡视",
      fields: [
        {
          id: "inspectionPart",
          label: "巡查部位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：3# 楼 5 层",
        },
        {
          id: "workName",
          label: "施工工作名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：主体结构钢筋绑扎",
        },
        {
          id: "inspectionContent",
          label: "主要巡查内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "如：检查钢筋间距与保护层",
        },
        {
          id: "issues",
          label: "存在问题及处理情况",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "如：一处保护层偏小，已要求整改",
        },
        {
          id: "rectification",
          label: "整改要求",
          type: "textarea",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：复查并留存照片",
        },
        {
          id: "reminderTime",
          label: "提醒时间设置",
          type: "datetime",
          required: false,
        },
      ],
    },
    {
      code: "safety",
      label: "安全巡视",
      fields: [
        {
          id: "inspectionPart",
          label: "巡查部位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：3# 楼 5 层",
        },
        {
          id: "workName",
          label: "施工工作名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：临边作业",
        },
        {
          id: "inspectionContent",
          label: "主要巡查内容",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "如：检查临边防护与安全帽佩戴",
        },
        {
          id: "issues",
          label: "存在问题及处理情况",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "如：一处防护缺失，已当场整改",
        },
        {
          id: "rectification",
          label: "整改要求",
          type: "textarea",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：复查防护恢复情况",
        },
        {
          id: "reminderTime",
          label: "提醒时间设置",
          type: "datetime",
          required: false,
        },
      ],
    },
    hazardInspection,
  ],
}