import type { RecordGroupDef } from "./types"

const TEXT_LIMIT = 500

export const MATERIAL_CATEGORY_OPTIONS = [
  { value: "material", label: "材料" },
  { value: "component", label: "构配件" },
  { value: "equipment", label: "设备" },
] as const

export const materialInspectionGroup: RecordGroupDef = {
  code: "material_inspection",
  label: "报验记录",
  enabled: true,
  subTypes: [
    {
      code: "entry",
      label: "材料、构配件、设备报验",
      // F-70 立达 report_for_inspection：有联系单/通知单、上传文件与水印，没有上传图片。
      tail: { noticeForm: true, files: true, images: false, watermark: true },
      fields: [
        {
          id: "category",
          label: "类型",
          type: "select",
          required: true,
          options: MATERIAL_CATEGORY_OPTIONS,
        },
        {
          id: "name",
          label: "名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：钢筋",
        },
        {
          id: "usagePart",
          label: "使用部位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：3# 楼 5 层",
        },
        {
          id: "specification",
          label: "规格（型号）",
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
          label: "单位",
          type: "text",
          required: true,
          maxLength: 20,
          placeholder: "如：吨",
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
          id: "designRequirement",
          label: "设计要求",
          type: "textarea",
          required: false,
          maxLength: TEXT_LIMIT,
          placeholder: "如：符合设计图纸与规范要求",
        },
        {
          id: "meetsDesign",
          label: "是否满足设计要求",
          type: "boolean",
          required: true,
          defaultBoolean: true,
        },
        {
          id: "entryApproved",
          label: "是否同意进场",
          type: "boolean",
          required: true,
          defaultBoolean: true,
        },
        {
          id: "acceptor",
          label: "监理验收人",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写姓名",
        },
        {
          id: "acceptedAt",
          label: "验收时间",
          type: "datetime",
          required: true,
        },
      ],
    },
  ],
}