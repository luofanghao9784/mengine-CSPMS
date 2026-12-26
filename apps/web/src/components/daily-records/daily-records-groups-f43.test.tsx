import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import { findRecordGroup, findRecordSubType } from "./catalog"
import type { DailyRecordItem, DailyRecordsApi } from "./types"

const OWN_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
])

function makeRow(overrides: Partial<DailyRecordItem> = {}): DailyRecordItem {
  return {
    id: "r-f43",
    groupCode: "construction",
    subType: "environment",
    recordDate: "2026-11-30",
    content: { weatherOk: true },
    summary: "天气良好，不影响施工",
    status: "draft",
    createdByUserId: "u-inspector",
    createdByName: "测试-监理员（演示）",
    createdByMe: true,
    createdAt: "2026-11-30T02:00:00.000Z",
    updatedAt: "2026-11-30T02:00:00.000Z",
    submittedAt: null,
    decidedAt: null,
    decidedByUserId: null,
    returnReason: null,
    ...overrides,
  }
}

function createApi(items: DailyRecordItem[] = []): {
  readonly api: DailyRecordsApi
  readonly create: ReturnType<typeof vi.fn>
} {
  const create = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  return {
    api: {
      list: vi.fn().mockResolvedValue({
        ok: true,
        data: { items, total: items.length, page: 1, pageSize: 10 },
      }),
      create,
      update: vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() }),
      batchDelete: vi.fn().mockResolvedValue({ ok: true, data: null }),
    },
    create,
  }
}

async function renderPage(api: DailyRecordsApi) {
  render(<DailyRecordsPage projectId="demo-pid-001" permissions={OWN_PERMISSIONS} api={api} />)
}

describe("F-43 前端分组注册表", () => {
  it("工程款支付及索赔五个子类型与字段顺序、类型、必填符合口径", () => {
    const group = findRecordGroup("payment_claim")
    expect(group?.enabled).toBe(true)
    expect(group?.subTypes.map((subType) => [subType.code, subType.label])).toEqual([
      ["construction_payment", "施工款项支付情况"],
      ["other_payment", "其他款项支付情况"],
      ["investment_advice", "投资建议书"],
      ["cost_claim", "费用索赔"],
      ["schedule_claim", "工期索赔"],
    ])

    const construction = findRecordSubType("payment_claim", "construction_payment")
    expect(construction?.fields.map((field) => [field.id, field.type, field.required])).toEqual([
      ["contractFileId", "text", false],
      ["requestUnit", "text", true],
      ["totalInvestment", "decimal", false],
      ["contractAmount", "decimal", true],
      ["periodNo", "integer", true],
      ["declaredValue", "decimal", true],
      ["supervisorApprovedValue", "decimal", true],
      ["auditApprovedValue", "decimal", false],
      ["ownerAuditValue", "decimal", false],
      ["paymentRatio", "percent", true],
      ["payableAmount", "decimal", false],
      ["actualPaidAmount", "decimal", true],
      ["supervisorOpinion", "textarea", false],
      ["notes", "text", false],
    ])
    expect(construction?.fields.find((field) => field.id === "periodNo")).toMatchObject({ min: 1 })
    expect(construction?.fields.find((field) => field.id === "contractAmount")).toMatchObject({
      currency: true,
      label: "合同金额（元）",
    })

    const otherPayment = findRecordSubType("payment_claim", "other_payment")
    expect(otherPayment?.fields[0]).toMatchObject({
      id: "paymentType",
      type: "select",
      required: true,
      options: [
        { value: "design", label: "设计单位" },
        { value: "survey", label: "勘察单位" },
        { value: "monitoring", label: "监测单位" },
        { value: "supervision", label: "监理单位" },
        { value: "other", label: "其他单位" },
      ],
    })

    const schedule = findRecordSubType("payment_claim", "schedule_claim")
    expect(schedule?.fields.map((field) => field.id)).toEqual([
      "claimUnit",
      "part",
      "claimDate",
      "claimDays",
      "reason",
      "supervisorOpinion",
      "ownerOpinion",
      "auditOpinion",
      "approvalDate",
      "approvedDays",
    ])
    expect(schedule?.fields.find((field) => field.id === "claimDays")).toMatchObject({
      type: "integer",
      required: true,
      min: 1,
    })
  })

  it("工程单据与其他分组的子类型代码、中文名与关键字段符合口径", () => {
    expect(findRecordGroup("document")?.subTypes.map((subType) => subType.code)).toEqual([
      "contact_sheet",
      "design_change",
      "site_visa",
      "price_inquiry",
    ])
    expect(findRecordSubType("document", "contact_sheet")?.fields.map((field) => field.id)).toEqual([
      "issuer",
      "recipient",
      "cc",
      "subject",
      "content",
      "notes",
      "replyRequired",
      "replied",
      "replyStatus",
    ])
    expect(findRecordSubType("document", "price_inquiry")?.fields.find((field) => field.id === "confirmedPrice"))
      .toMatchObject({ type: "decimal", required: false, currency: true })

    expect(findRecordGroup("other")?.subTypes.map((subType) => [subType.code, subType.label])).toEqual([
      ["other", "其他"],
      ["summary", "总结"],
    ])
    expect(findRecordSubType("other", "summary")?.fields.map((field) => field.id)).toEqual([
      "projectName",
      "agency",
      "contractPerformance",
      "effectiveness",
      "issuesHandling",
      "suggestions",
    ])
    expect(findRecordSubType("other", "summary")?.fields.at(-1)).toMatchObject({ required: false })
  })

  it("费用索赔与工期索赔前端校验：审批日期不得早于索赔时间", () => {
    const cost = findRecordSubType("payment_claim", "cost_claim")
    expect(
      cost?.validate?.({
        claimUnit: "演示施工单位-甲（测试）",
        claimDate: "2026-11-20",
        approvalDate: "2026-11-19",
      }),
    ).toBe("审批日期不得早于索赔时间")
    expect(
      cost?.validate?.({
        claimUnit: "演示施工单位-甲（测试）",
        claimDate: "2026-11-20",
        approvalDate: "2026-11-20",
      }),
    ).toBeNull()

    const schedule = findRecordSubType("payment_claim", "schedule_claim")
    expect(
      schedule?.validate?.({
        claimUnit: "演示施工单位-甲（测试）",
        claimDate: "2026-11-20",
        approvalDate: "2026-11-01",
      }),
    ).toBe("审批日期不得早于索赔时间")
  })
})

describe("F-43 新分组表单", () => {
  it("施工款项支付情况：金额、比例、期数按口径提交，暂存 action=draft", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness.api)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "工程款支付及索赔" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    fireEvent.change(screen.getByLabelText(/请款单位/u), { target: { value: "演示施工单位-甲（测试）" } })
    fireEvent.change(screen.getByLabelText(/合同金额/u), { target: { value: "15000000.00" } })
    fireEvent.change(screen.getByLabelText(/申报期数/u), { target: { value: "3" } })
    fireEvent.change(screen.getByLabelText(/申报产值/u), { target: { value: "1200000.00" } })
    fireEvent.change(screen.getByLabelText(/监理审核产值/u), { target: { value: "1150000.00" } })
    fireEvent.change(screen.getByLabelText(/合同支付比例/u), { target: { value: "80.00" } })
    fireEvent.change(screen.getByLabelText(/实际本期支付金额/u), { target: { value: "920000.00" } })
    fireEvent.change(screen.getByLabelText(/监理单位审核意见/u), { target: { value: "审核意见：同意支付（测试）" } })
    await user.click(screen.getByRole("button", { name: "暂存" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "payment_claim",
        subType: "construction_payment",
        recordDate: "2026-11-30",
        action: "draft",
        content: expect.objectContaining({
          requestUnit: "演示施工单位-甲（测试）",
          contractAmount: "15000000.00",
          periodNo: 3,
          declaredValue: "1200000.00",
          supervisorApprovedValue: "1150000.00",
          paymentRatio: "80.00",
          actualPaidAmount: "920000.00",
          supervisorOpinion: "审核意见：同意支付（测试）",
        }),
      }),
    )
  })

  it("工期索赔：审批日期早于索赔时间时前端提示且不提交，改正后按保存提交", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness.api)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "工程款支付及索赔" }))
    await user.click(screen.getByRole("tab", { name: "工期索赔" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    fireEvent.change(screen.getByLabelText(/索赔单位/u), { target: { value: "演示施工单位-甲（测试）" } })
    fireEvent.change(screen.getByLabelText(/^部位/u), { target: { value: "3# 楼主体结构（测试）" } })
    fireEvent.change(screen.getByLabelText(/索赔时间/u), { target: { value: "2026-11-20" } })
    fireEvent.change(screen.getByLabelText(/索赔工期/u), { target: { value: "10" } })
    fireEvent.change(screen.getByLabelText(/索赔事由/u), { target: { value: "工期索赔事由（测试）" } })
    fireEvent.change(screen.getByLabelText(/监理审核意见/u), { target: { value: "同意（测试）" } })
    fireEvent.change(screen.getByLabelText(/审批日期/u), { target: { value: "2026-11-19" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    expect(screen.getByRole("alert")).toHaveTextContent("审批日期不得早于索赔时间")
    expect(harness.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/审批日期/u), { target: { value: "2026-11-25" } })
    fireEvent.change(screen.getByLabelText(/审批工期/u), { target: { value: "8" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "payment_claim",
        subType: "schedule_claim",
        action: "submit",
        content: expect.objectContaining({
          part: "3# 楼主体结构（测试）",
          claimDays: 10,
          approvedDays: 8,
          approvalDate: "2026-11-25",
        }),
      }),
    )
  })

  it("工程签证：自由文字与长文本按口径提交", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness.api)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "工程单据" }))
    await user.click(screen.getByRole("tab", { name: "工程签证" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    fireEvent.change(screen.getByLabelText(/签证人员（单位）/u), { target: { value: "演示施工单位-甲（测试）" } })
    fireEvent.change(screen.getByLabelText(/^部位/u), { target: { value: "3# 楼基础（测试）" } })
    fireEvent.change(screen.getByLabelText(/签证内容/u), { target: { value: "签证内容：基础加深处理（测试）" } })
    fireEvent.change(screen.getByLabelText(/涉及工程量或金额/u), { target: { value: "C30 混凝土 12 立方米（测试）" } })
    await user.click(screen.getByRole("button", { name: "暂存" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "document",
        subType: "site_visa",
        action: "draft",
        content: {
          visaParty: "演示施工单位-甲（测试）",
          part: "3# 楼基础（测试）",
          content: "签证内容：基础加深处理（测试）",
          quantityOrAmount: "C30 混凝土 12 立方米（测试）",
        },
      }),
    )
  })

  it("总结：长文本必填项全部提交", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    render(<DailyRecordsPage projectId="demo-pid-001" projectName="演示项目-甲（测试）" permissions={OWN_PERMISSIONS} api={harness.api} />)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "其他/工作记录及总结" }))
    await user.click(screen.getByRole("tab", { name: "总结" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    expect(screen.getByLabelText(/项目名/u)).toHaveValue("演示项目-甲（测试）")
    fireEvent.change(screen.getByLabelText(/项目名/u), { target: { value: "演示项目-甲（测试）" } })
    fireEvent.change(screen.getByLabelText(/项目监理机构/u), { target: { value: "演示监理项目部（测试）" } })
    fireEvent.change(screen.getByLabelText(/建设工程监理合同履约情况/u), { target: { value: "合同履约情况：正常（测试）" } })
    fireEvent.change(screen.getByLabelText(/监理工作成效/u), { target: { value: "监理工作成效：质量安全受控（测试）" } })
    fireEvent.change(screen.getByLabelText(/监理工作中发现的问题及处理情况/u), { target: { value: "问题处理情况：已闭环（测试）" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "other",
        subType: "summary",
        action: "submit",
        content: expect.objectContaining({
          projectName: "演示项目-甲（测试）",
          agency: "演示监理项目部（测试）",
          effectiveness: "监理工作成效：质量安全受控（测试）",
        }),
      }),
    )
  })

  it("只读查看：工程款记录的金额、比例与日期显示正确", async () => {
    const user = userEvent.setup()
    const summary = "施工单位｜演示施工单位-甲（测试）｜第3期｜实际支付 920000.00 元"
    const row = makeRow({
      id: "r-payment",
      groupCode: "payment_claim",
      subType: "construction_payment",
      summary,
      content: {
        requestUnit: "演示施工单位-甲（测试）",
        contractAmount: "15000000.00",
        periodNo: 3,
        declaredValue: "1200000.00",
        supervisorApprovedValue: "1150000.00",
        paymentRatio: "80.00",
        actualPaidAmount: "920000.00",
        supervisorOpinion: "审核意见：同意支付（测试）",
      },
    })
    await renderPage(createApi([row]).api)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "工程款支付及索赔" }))
    await user.click(openActions().getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看记录" })
    expect(within(dialog).getByText("请款单位")).toBeInTheDocument()
    expect(within(dialog).getByText("演示施工单位-甲（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("¥15,000,000.00")).toBeInTheDocument()
    expect(within(dialog).getByText("80.00%")).toBeInTheDocument()
  })
})