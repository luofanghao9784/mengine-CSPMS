import { describe, expect, it } from "vitest"

import {
  DAILY_RECORD_GROUPS,
  findRecordGroup,
  findRecordSubType,
  recordGroupLabel,
  recordTailCapability,
  recordUploadFields,
} from "./catalog"

describe("F-40 前端每日记录分组注册表", () => {
  it("12 个分组按固定顺序排列，12 个已全部启用", () => {
    expect(DAILY_RECORD_GROUPS.map((group) => group.code)).toEqual([
      "construction",
      "inspection",
      "side_station",
      "material_inspection",
      "sampling",
      "review",
      "acceptance",
      "check",
      "meeting",
      "payment_claim",
      "document",
      "other",
    ])
    expect(DAILY_RECORD_GROUPS.filter((group) => group.enabled).map((group) => group.code)).toEqual([
      "construction",
      "inspection",
      "side_station",
      "material_inspection",
      "sampling",
      "review",
      "acceptance",
      "check",
      "meeting",
      "payment_claim",
      "document",
      "other",
    ])
    for (const group of DAILY_RECORD_GROUPS.filter((item) => !item.enabled)) {
      expect(group.subTypes).toEqual([])
    }
  })

  it("巡视检查危大子类型已启用，无待接入占位", () => {
    expect(findRecordGroup("inspection")?.pendingSubTypes).toBeUndefined()
    expect(findRecordSubType("inspection", "hazard")?.label).toBe("危大巡视")
    expect(findRecordGroup("construction")?.pendingSubTypes).toBeUndefined()
  })

  it("两个新分组字段 id、类型与必填符合口径", () => {
    const entry = findRecordSubType("material_inspection", "entry")
    expect(entry?.label).toBe("材料、构配件、设备报验")
    expect(entry?.fields.map((field) => [field.id, field.type, field.required])).toEqual([
      ["category", "select", true],
      ["name", "text", true],
      ["usagePart", "text", true],
      ["specification", "text", false],
      ["quantity", "decimal", true],
      ["unit", "text", true],
      ["manufacturer", "text", false],
      ["designRequirement", "textarea", false],
      ["meetsDesign", "boolean", true],
      ["entryApproved", "boolean", true],
      ["acceptor", "text", true],
      ["acceptedAt", "datetime", true],
    ])
    expect(findRecordSubType("material_inspection", "entry")?.fields[0]).toMatchObject({
      options: [
        { value: "material", label: "材料" },
        { value: "component", label: "构配件" },
        { value: "equipment", label: "设备" },
      ],
    })

    const witness = findRecordSubType("sampling", "witness")
    expect(witness?.fields.map((field) => field.id)).toEqual([
      "sampleName",
      "samplingPart",
      "sampleModel",
      "quantity",
      "unit",
      "manufacturer",
      "witness",
      "sampledAt",
      "sentAt",
      "reportDueDate",
      "meetsDesign",
    ])
    expect(witness?.fields.find((field) => field.id === "reportDueDate")?.type).toBe("date")
    expect(witness?.fields.find((field) => field.id === "meetsDesign")?.required).toBe(false)

    const parallel = findRecordSubType("sampling", "parallel")
    expect(parallel?.fields.find((field) => field.id === "result")).toMatchObject({
      type: "select",
      options: [
        { value: "pass", label: "合格" },
        { value: "fail", label: "不合格" },
      ],
    })
    expect(parallel?.fields.find((field) => field.id === "testContent")?.type).toBe("textarea")
  })

  it("分组中文名从注册表取", () => {
    expect(recordGroupLabel("material_inspection")).toBe("报验记录")
    expect(recordGroupLabel("sampling")).toBe("见证取样和平行检验")
    expect(recordGroupLabel("unknown")).toBe("")
  })

  it("F-70 尾部能力例外与立达口径逐条一致，其余子表单四项全有", () => {
    const exceptions = Object.fromEntries(
      DAILY_RECORD_GROUPS.flatMap((group) =>
        group.subTypes
          .filter((subType) => subType.tail !== undefined)
          .map((subType) => [`${group.code}.${subType.code}`, subType.tail]),
      ),
    )
    // 后端 `apps/api/src/data/daily-records-catalog.test.ts` 用同一张期望表锁定，防止两边漂移。
    expect(exceptions).toEqual({
      "payment_claim.investment_advice": {
        noticeForm: false,
        files: false,
        images: false,
        watermark: false,
      },
      "check.periodic": {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      "check.special": {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      "check.external": {
        noticeForm: true,
        files: false,
        images: false,
        watermark: true,
      },
      "check.migrant_worker": {
        noticeForm: false,
        files: false,
        images: false,
        watermark: false,
      },
      "material_inspection.entry": {
        noticeForm: true,
        files: true,
        images: false,
        watermark: true,
      },
      "other.summary": {
        noticeForm: false,
        files: true,
        images: true,
        watermark: true,
      },
      "acceptance.division": {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      "acceptance.unit": {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      "review.personnel_qualification": {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
      "review.construction_plan": {
        noticeForm: true,
        files: false,
        images: true,
        watermark: true,
      },
    })
    expect(recordTailCapability(findRecordSubType("inspection", "quality"))).toEqual({
      noticeForm: true,
      files: true,
      images: true,
      watermark: true,
    })
    expect(recordTailCapability(undefined)).toEqual({
      noticeForm: true,
      files: true,
      images: true,
      watermark: true,
    })
  })

  it("F-71/F-73 专用上传字段与后端预期表逐条一致，其余子表单没有", () => {
    const allUploads = Object.fromEntries(
      DAILY_RECORD_GROUPS.flatMap((group) =>
        group.subTypes
          .filter((subType) => (subType.uploads?.length ?? 0) > 0)
          .map((subType) => [`${group.code}.${subType.code}`, subType.uploads]),
      ),
    )
    // 后端 `apps/api/src/data/daily-records-catalog.test.ts` 用同一张期望表锁定，防止两边漂移。
    expect(allUploads).toEqual({
      "acceptance.division": [
        { code: "engineering_quality_assessment_report", label: "质量评估报告、验收方案", kind: "file", max: 3 },
        { code: "inspection_report", label: "验收报验资料", kind: "file", max: 3 },
        { code: "acceptance_record_form_of_the_supervisory_department", label: "主管部门验收记录单", kind: "file", max: 3 },
        { code: "meeting_minutes", label: "会议纪要", kind: "file", max: 3 },
        { code: "rectification_reply", label: "整改回复", kind: "file", max: 3 },
      ],
      "acceptance.unit": [
        { code: "engineering_quality_assessment_report", label: "工程质量评估报告", kind: "file", max: 3 },
        { code: "acceptance_plan", label: "验收方案", kind: "file", max: 3 },
        { code: "acceptance_reporting_material", label: "验收报验资料", kind: "file", max: 3 },
        { code: "supervisory_department_acceptance_record", label: "主管部门验收记录单", kind: "file", max: 3 },
        { code: "meeting_minutes", label: "会议纪要", kind: "file", max: 3 },
        { code: "rectification_reply", label: "整改回复", kind: "file", max: 3 },
        { code: "archiv", label: "备案表", kind: "file", max: 3 },
      ],
      "review.personnel_qualification": [
        { code: "system_roster", label: "上传系统花名册文件", kind: "file", max: 3 },
        { code: "original_roster", label: "上传原始花名册文件", kind: "file", max: 3 },
        { code: "qualification_verification_of_unit_personnel", label: "人员资格报审表及报审资料", kind: "file", max: 3 },
        { code: "statistics_of_construction_personnel", label: "施工人员统计表", kind: "file", max: 3 },
      ],
      "review.construction_plan": [
        { code: "organization_design_review", label: "施工组织设计审验记录表及报审资料", kind: "file", max: 3 },
        { code: "non_major_construction_plan_review", label: "施工方案(非危大)审验记录表及报审资料", kind: "file", max: 3 },
        { code: "project_start_review", label: "工程开工报审表及报审资料", kind: "file", max: 3 },
        { code: "project_resume_review", label: "工程复工报审表及报审资料", kind: "file", max: 3 },
        { code: "inspection_plan_review", label: "施工检测计划、检测方案审验记录表及报审资料", kind: "file", max: 3 },
        { code: "schedule_plan_review", label: "施工进度计划报审表及报审资料", kind: "file", max: 3 },
      ],
      "check.external": [
        { code: "external_check_record", label: "上传外部检查记录", kind: "image", max: Number.POSITIVE_INFINITY },
        { code: "sign_in_photos", label: "上传检查签到表及人员照片", kind: "image", max: Number.POSITIVE_INFINITY },
      ],
      "check.migrant_worker": [
        { code: "real_name_roster", label: "上传农民工实名制花名册", kind: "file", max: 3 },
        { code: "attendance_record", label: "上传实名制通道打卡记录", kind: "file", max: 3 },
        { code: "spot_check_form", label: "上传农民工现场抽查表", kind: "file", max: 3 },
        { code: "other_check_record", label: "上传其他检查记录", kind: "file", max: 3 },
      ],
    })
    expect(recordUploadFields(findRecordSubType("inspection", "quality"))).toEqual([])
    expect(recordUploadFields(undefined)).toEqual([])
    expect(recordUploadFields(findRecordSubType("review", "company_qualification"))).toEqual([])
  })
})