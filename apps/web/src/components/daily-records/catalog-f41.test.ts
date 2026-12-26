import { describe, expect, it } from "vitest"

import { findRecordGroup, findRecordSubType } from "./catalog"

describe("F-41 前端每日记录分组注册表", () => {
  it("旁站两个子类型字段一致，危大旁站已启用", () => {
    const group = findRecordGroup("side_station")
    expect(group?.enabled).toBe(true)
    expect(group?.pendingSubTypes).toBeUndefined()
    expect(findRecordSubType("side_station", "hazard")?.label).toBe("危大旁站")

    const quality = findRecordSubType("side_station", "quality")
    const safety = findRecordSubType("side_station", "safety")
    expect(quality?.label).toBe("质量旁站")
    expect(safety?.label).toBe("安全旁站")
    expect(quality?.fields.map((field) => [field.id, field.type, field.required])).toEqual([
      ["keyPartProcess", "text", true],
      ["contractor", "text", true],
      ["sidePart", "text", true],
      ["startAt", "datetime", true],
      ["endAt", "datetime", true],
      ["managersPresent", "boolean", true],
      ["workersInput", "text", false],
      ["materialCheck", "textarea", false],
      ["machinery", "textarea", false],
      ["planConformity", "textarea", false],
      ["testingSampling", "textarea", false],
      ["otherWork", "textarea", false],
      ["constructionStatus", "textarea", false],
      ["issues", "textarea", true],
      ["rectification", "textarea", false],
    ])
    expect(safety?.fields).toEqual(quality?.fields)
  })

  it("旁站结束时间早于开始时间时前端拦截", () => {
    const quality = findRecordSubType("side_station", "quality")
    expect(
      quality?.validate?.({
        startAt: "2026-11-30T10:00",
        endAt: "2026-11-30T09:00",
      }),
    ).toBe("旁站结束时间不得早于开始时间")
    expect(
      quality?.validate?.({
        startAt: "2026-11-30T09:00",
        endAt: "2026-11-30T10:00",
      }),
    ).toBeNull()
  })

  it("验收情况六个子类型字段与危大工程验收已启用", () => {
    const group = findRecordGroup("acceptance")
    expect(group?.enabled).toBe(true)
    expect(group?.pendingSubTypes).toBeUndefined()
    expect(group?.subTypes.map((subType) => [subType.code, subType.label])).toEqual([
      ["equipment_entry", "施工机械设备进场验收"],
      ["safety", "安全验收"],
      ["inspection_lot", "检验批·分项工程验收"],
      ["division", "分部工程验收"],
      ["unit", "单位工程验收"],
      ["hazard", "危大工程验收"],
    ])

    const equipment = findRecordSubType("acceptance", "equipment_entry")
    expect(equipment?.fields.map((field) => [field.id, field.type, field.required])).toEqual([
      ["equipmentName", "text", true],
      ["specification", "text", false],
      ["quantity", "decimal", true],
      ["unit", "text", true],
      ["manufacturer", "text", false],
      ["ownerUnit", "text", false],
      ["installUnit", "text", false],
      ["applicantUnit", "text", true],
      ["acceptor", "text", true],
      ["entryDate", "date", true],
      ["acceptanceDate", "date", false],
      ["usagePart", "text", false],
      ["annualInspectionUntil", "date", false],
      ["nextCheckDate", "date", false],
      ["exitDate", "date", false],
      ["conclusion", "select", true],
      ["rejectReason", "textarea", false],
    ])
    expect(equipment?.fields.find((field) => field.id === "conclusion")).toMatchObject({
      options: [
        { value: "approved", label: "同意进场" },
        { value: "rejected", label: "不同意进场" },
      ],
    })

    const unit = findRecordSubType("acceptance", "unit")
    expect(unit?.fields.find((field) => field.id === "result")).toMatchObject({
      options: [
        { value: "pass", label: "通过" },
        { value: "fail", label: "不通过" },
      ],
    })
  })

  it("验收情况跨字段规则与后端一致", () => {
    const equipment = findRecordSubType("acceptance", "equipment_entry")
    expect(
      equipment?.validate?.({
        entryDate: "2026-11-01",
        nextCheckDate: "2026-10-31",
        conclusion: "approved",
      }),
    ).toBe("下次检查日期不得早于进场日期")
    expect(
      equipment?.validate?.({
        entryDate: "2026-11-01",
        exitDate: "2026-10-31",
        conclusion: "approved",
      }),
    ).toBe("退场日期不得早于进场日期")
    expect(
      equipment?.validate?.({
        entryDate: "2026-11-01",
        conclusion: "rejected",
      }),
    ).toBe("审核结论为不同意进场时必须填写不同意原因")
    expect(
      equipment?.validate?.({
        entryDate: "2026-11-01",
        conclusion: "approved",
        rejectReason: "不符合要求",
      }),
    ).toBe("审核结论为同意进场时不同意原因必须为空")
    expect(
      equipment?.validate?.({
        entryDate: "2026-11-01",
        conclusion: "approved",
      }),
    ).toBeNull()

    const safety = findRecordSubType("acceptance", "safety")
    expect(safety?.validate?.({ result: "fail" })).toBe(
      "验收结果为不通过时必须填写存在问题及处理情况",
    )
    expect(safety?.validate?.({ result: "fail", issues: "已整改" })).toBeNull()
    expect(safety?.validate?.({ result: "pass" })).toBeNull()
  })

  it("F-61 提醒时间设置：巡视与验收表单出现在整改字段之后，选填日期时间", () => {
    for (const code of ["quality", "safety"]) {
      const fields = findRecordSubType("inspection", code)?.fields ?? []
      const ids = fields.map((field) => field.id)
      expect(ids.indexOf("reminderTime")).toBe(ids.indexOf("rectification") + 1)
      expect(fields.find((field) => field.id === "reminderTime")).toEqual({
        id: "reminderTime",
        label: "提醒时间设置",
        type: "datetime",
        required: false,
      })
    }
    for (const code of ["safety", "inspection_lot", "division", "unit"]) {
      const fields = findRecordSubType("acceptance", code)?.fields ?? []
      const ids = fields.map((field) => field.id)
      expect(ids.indexOf("reminderTime")).toBe(ids.indexOf("rectificationStatus") + 1)
      expect(fields.find((field) => field.id === "reminderTime")?.type).toBe("datetime")
    }
  })

  it("会议情况三个子类型的额外字段符合口径", () => {
    const group = findRecordGroup("meeting")
    expect(group?.enabled).toBe(true)
    expect(group?.subTypes.map((subType) => subType.code)).toEqual([
      "first_site",
      "regular",
      "topic",
    ])

    const common = ["meetingAt", "location", "host", "recorder"]
    expect(
      findRecordSubType("meeting", "first_site")?.fields.map((field) => field.id),
    ).toEqual(["topic", ...common, "content"])

    const regular = findRecordSubType("meeting", "regular")
    expect(regular?.fields.map((field) => field.id)).toEqual([
      "meetingName",
      "session",
      ...common,
      "reminderContent",
      "reminderTime",
      "content",
    ])
    expect(regular?.fields.find((field) => field.id === "session")).toMatchObject({
      type: "integer",
      required: true,
      min: 1,
    })

    const topic = findRecordSubType("meeting", "topic")
    expect(topic?.fields.map((field) => field.id)).toEqual(["topic", "category", ...common, "reminderContent", "reminderTime", "content"])
    expect(topic?.fields.find((field) => field.id === "category")).toMatchObject({
      type: "select",
      options: [
        { value: "quality", label: "质量类" },
        { value: "safety", label: "安全类" },
      ],
    })
  })
})