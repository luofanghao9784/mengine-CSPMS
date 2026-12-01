import type { RecordGroupDef, RecordUploadFieldDef } from "./types"

const TEXT_LIMIT = 500
const LONG_TEXT_LIMIT = 2000

export const REVIEW_ITEM_RESULT_OPTIONS = [
  { value: "conform", label: "符合" },
  { value: "nonconform", label: "不符合" },
] as const

const REVIEW_TAIL_FIELDS = [
  {
    id: "reviewer",
    label: "审查人（专监）",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写姓名",
  },
  {
    id: "approver",
    label: "审核人（总监）",
    type: "text",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写姓名",
  },
  {
    id: "conclusion",
    label: "审核结论",
    type: "textarea",
    required: true,
    maxLength: TEXT_LIMIT,
    placeholder: "填写审核结论",
  },
] as const

const ID_CARD_PATTERN = /^(\d{15}|\d{17}[\dX])$/u

/** 与后端一致：身份证号可空，非空须为 15 位数字或 17 位数字+数字/X（大小写不敏感）。 */
function validatePersonnelIdCards(content: Readonly<Record<string, unknown>>): string | null {
  const rows = content["personnel"]
  if (!Array.isArray(rows)) return null
  for (const [index, item] of rows.entries()) {
    if (typeof item !== "object" || item === null) continue
    const raw = (item as Record<string, unknown>)["idCard"]
    const value = typeof raw === "string" ? raw.trim().toUpperCase() : ""
    if (value.length > 0 && !ID_CARD_PATTERN.test(value)) {
      return `进场人员信息表第 ${index + 1} 行身份证号格式不正确`
    }
  }
  return null
}

/**
 * F-72 非危大施工方案审查专用上传（立达键名与标签；前端不需要归档目录 id）。
 *
 * 六项「不归档」是我方口径：立达代码把它们传到目录 42～46，但这些 id 在立达自己的
 * 目录树里是「监理工作总结 / 其它 / 监理机构人员资料 / 工程开工令 / 工程暂停令」，
 * 与字段不符；同名目录（f64～f69）属于推断，未经确认，不使用。
 */
const CONSTRUCTION_PLAN_UPLOADS: readonly RecordUploadFieldDef[] = [
  { code: "organization_design_review", label: "施工组织设计审验记录表及报审资料", kind: "file", max: 3 },
  { code: "non_major_construction_plan_review", label: "施工方案(非危大)审验记录表及报审资料", kind: "file", max: 3 },
  { code: "project_start_review", label: "工程开工报审表及报审资料", kind: "file", max: 3 },
  { code: "project_resume_review", label: "工程复工报审表及报审资料", kind: "file", max: 3 },
  { code: "inspection_plan_review", label: "施工检测计划、检测方案审验记录表及报审资料", kind: "file", max: 3 },
  { code: "schedule_plan_review", label: "施工进度计划报审表及报审资料", kind: "file", max: 3 },
]

/**
 * F-72 人员资格审查专用上传（立达新增页口径）。
 * 两个花名册字段同立达不归档；报审表与统计表按立达新增页目录 71/72 归档。
 */
const PERSONNEL_UPLOADS: readonly RecordUploadFieldDef[] = [
  { code: "system_roster", label: "上传系统花名册文件", kind: "file", max: 3 },
  { code: "original_roster", label: "上传原始花名册文件", kind: "file", max: 3 },
  { code: "qualification_verification_of_unit_personnel", label: "人员资格报审表及报审资料", kind: "file", max: 3 },
  { code: "statistics_of_construction_personnel", label: "施工人员统计表", kind: "file", max: 3 },
]

/** F-72 立达这两张表没有公共尾部「上传文件:」，其余三项保持。 */
const REVIEW_FORM_TAIL = {
  noticeForm: true,
  files: false,
  images: true,
  watermark: true,
} as const

export const reviewGroup: RecordGroupDef = {
  code: "review",
  label: "审查审核",
  enabled: true,
  specialTabs: [
    { code: "construction_personnel", label: "施工人员管理", afterSubType: "personnel_qualification" },
  ],
  subTypes: [
    {
      code: "company_qualification",
      label: "公司资质审查",
      fields: [
        {
          id: "applicantUnit",
          label: "报审单位（资质单位名称）",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写资质单位名称",
        },
        {
          id: "contractScope",
          label: "承包范围及内容",
          type: "textarea",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写承包范围及内容",
        },
        {
          id: "items",
          label: "审查内容",
          type: "table",
          required: true,
          addLabel: "添加审查项",
          maxRows: 20,
          columns: [
            {
              id: "itemName",
              label: "审查项",
              type: "text",
              required: true,
              maxLength: TEXT_LIMIT,
            },
            {
              id: "result",
              label: "结果",
              type: "select",
              required: true,
              options: REVIEW_ITEM_RESULT_OPTIONS,
            },
            {
              id: "remark",
              label: "说明",
              type: "text",
              required: false,
              maxLength: TEXT_LIMIT,
            },
          ],
        },
        ...REVIEW_TAIL_FIELDS,
      ],
    },
    {
      code: "personnel_qualification",
      label: "人员资格审查",
      fields: [
        {
          id: "unit",
          label: "所属单位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写所属单位名称",
        },
        {
          id: "personnel",
          label: "进场人员信息表",
          type: "table",
          required: true,
          addLabel: "添加人员",
          maxRows: 50,
          columns: [
            {
              id: "post",
              label: "岗位名称",
              type: "text",
              required: true,
              maxLength: TEXT_LIMIT,
            },
            {
              id: "name",
              label: "姓名",
              type: "text",
              required: true,
              maxLength: TEXT_LIMIT,
            },
            {
              id: "phone",
              label: "电话号码",
              type: "text",
              required: false,
              maxLength: 20,
            },
            {
              id: "idCard",
              label: "身份证号",
              type: "text",
              required: false,
              maxLength: 18,
            },
            {
              id: "certificateName",
              label: "证书名称",
              type: "text",
              required: false,
              maxLength: TEXT_LIMIT,
            },
            {
              id: "certificateNo",
              label: "证书编号",
              type: "text",
              required: false,
              maxLength: 50,
            },
            {
              id: "validUntil",
              label: "证书有效期限",
              type: "date",
              required: false,
            },
          ],
        },
        ...REVIEW_TAIL_FIELDS,
      ],
      validate: validatePersonnelIdCards,
      uploads: PERSONNEL_UPLOADS,
      tail: REVIEW_FORM_TAIL,
    },
    {
      code: "construction_plan",
      label: "非危大施工方案审查",
      fields: [
        {
          id: "planName",
          label: "方案名称",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "如：模板工程专项施工方案",
        },
        {
          id: "applicantUnit",
          label: "报审单位",
          type: "text",
          required: true,
          maxLength: TEXT_LIMIT,
          placeholder: "填写报审单位名称",
        },
        {
          id: "reviewContent",
          label: "审查内容及意见",
          type: "textarea",
          required: true,
          maxLength: LONG_TEXT_LIMIT,
          placeholder: "填写审查内容及意见",
        },
        ...REVIEW_TAIL_FIELDS,
      ],
      uploads: CONSTRUCTION_PLAN_UPLOADS,
      tail: REVIEW_FORM_TAIL,
    },
  ],
}