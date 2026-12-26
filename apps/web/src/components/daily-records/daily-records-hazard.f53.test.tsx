/**
 * F-53 前端危大子类型：字段顺序、危大下拉、16 项检查单、无危大工程时禁用保存、
 * 只读详情按服务端快照显示名称与内容。
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { HAZARD_INSPECTION_ITEMS } from "./hazard-check-items"
import { DailyRecordsPage } from "./daily-records-page"
import { RecordContentView } from "./record-content-view"
import { findRecordSubType } from "./catalog"
import type { DailyRecordItem, DailyRecordsApi, HazardOption } from "./types"

const FULL_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
])

const HAZARD_OPTION: HazardOption = {
  id: "h-1",
  label: "基坑工程————演示危大内容-甲（测试）————1# 楼基坑（测试）",
  name: "基坑工程",
  content: "演示危大内容-甲（测试）",
}

function makeRow(overrides: Partial<DailyRecordItem> = {}): DailyRecordItem {
  return {
    id: "r-hazard",
    groupCode: "inspection",
    subType: "hazard",
    recordDate: "2026-11-30",
    content: {},
    summary: "危大巡视摘要（测试）",
    status: "submitted",
    createdByUserId: "u-inspector",
    createdByName: "测试-监理员（演示）",
    createdByMe: true,
    createdAt: "2026-11-30T02:00:00.000Z",
    updatedAt: "2026-11-30T02:00:00.000Z",
    submittedAt: "2026-11-30T02:00:00.000Z",
    decidedAt: null,
    decidedByUserId: null,
    returnReason: null,
    ...overrides,
  }
}

interface HazardApiHarness {
  readonly api: DailyRecordsApi
  readonly create: ReturnType<typeof vi.fn>
  readonly hazardOptions: ReturnType<typeof vi.fn>
  readonly contractorOptions: ReturnType<typeof vi.fn>
}

function createHazardApi(options: readonly HazardOption[]): HazardApiHarness {
  const list = vi.fn().mockResolvedValue({
    ok: true,
    data: { items: [], total: 0, page: 1, pageSize: 10 },
  })
  const create = vi.fn().mockResolvedValue({ ok: true, data: makeRow() })
  const update = vi.fn().mockResolvedValue({ ok: true, data: makeRow() })
  const batchDelete = vi.fn().mockResolvedValue({ ok: true, data: null })
  const hazardOptions = vi.fn().mockResolvedValue({ ok: true, data: options })
  const contractorOptions = vi.fn().mockResolvedValue({
    ok: true,
    data: ["演示施工单位-甲（测试）"],
  })
  return {
    api: { list, create, update, batchDelete, hazardOptions, contractorOptions },
    create,
    hazardOptions,
    contractorOptions,
  }
}

describe("F-53 危大子类型字段配置", () => {
  it("三个子类型字段 id、文案、顺序与立达一致", () => {
    expect(findRecordSubType("inspection", "hazard")?.fields.map((field) => field.id)).toEqual([
      "hazardId",
      "part",
      "constructionUnit",
      "monitoringPersonnel",
      "inspectionItems",
      "otherSituation",
      "problemHandle",
      "rectificationRequirements",
    ])
    expect(findRecordSubType("side_station", "hazard")?.fields.map((field) => field.id)).toEqual([
      "hazardId",
      "onsiteSupervisionName",
      "siteContractor",
      "part",
      "startTime",
      "endTime",
      "managementPersonnelOnDuty",
      "personnelInputSituation",
      "materialComponentsInspectionAcceptanceStatus",
      "equipmentQuantity",
      "meetConditions",
      "safetyTestingAndInspection",
      "otherWorkSituations",
      "issuesHandlingSituations",
      "rectificationRequirements",
    ])
    expect(findRecordSubType("acceptance", "hazard")?.fields.map((field) => field.id)).toEqual([
      "hazardId",
      "part",
      "inspectionUnit",
      "inspector",
      "acceptanceTime",
      "acceptanceResult",
      "existingProblem",
      "rectificationRequirements",
    ])
    expect(findRecordSubType("inspection", "hazard")?.fields.find((field) => field.id === "hazardId")?.type).toBe("hazard")
    expect(findRecordSubType("inspection", "hazard")?.fields.find((field) => field.id === "inspectionItems")?.type).toBe("checklist")
  })

  it("旁站危大结束时间早于开始时间时前端拦截", () => {
    const hazard = findRecordSubType("side_station", "hazard")
    expect(
      hazard?.validate?.({
        startTime: "2026-11-30T10:00",
        endTime: "2026-11-30T09:00",
      }),
    ).toBe("旁站结束时间不得早于开始时间")
    expect(
      hazard?.validate?.({
        startTime: "2026-11-30T09:00",
        endTime: "2026-11-30T10:00",
      }),
    ).toBeNull()
  })
})

describe("F-53 危大巡视表单", () => {
  it("选择危大工程后显示名称与内容，16 项逐题单选，保存提交数组", async () => {
    const user = userEvent.setup()
    const harness = createHazardApi([HAZARD_OPTION])
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={FULL_PERMISSIONS}
        api={harness.api}
      />,
    )

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "巡视检查" }))
    await user.click(screen.getByRole("tab", { name: "危大巡视" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    expect(screen.getByText("危险性较大分部分项工程名称")).toBeInTheDocument()
    expect(screen.getByText("危大工程内容")).toBeInTheDocument()

    await user.click(screen.getByRole("combobox", { name: "危大工程清单序号" }))
    await user.click(await screen.findByRole("option", { name: HAZARD_OPTION.label }))
    expect(screen.getByText(HAZARD_OPTION.name)).toBeInTheDocument()
    expect(screen.getByText(HAZARD_OPTION.content)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText("巡视检查部位"), {
      target: { value: "3# 楼基础（测试）" },
    })
    const contractor = screen.getByLabelText("施工单位")
    expect(contractor.getAttribute("list")).toContain("suggestions")

    for (const [index] of HAZARD_INSPECTION_ITEMS.entries()) {
      expect(screen.getByRole("radiogroup", { name: new RegExp(`^${index + 1}\\. `) }))
        .toBeInTheDocument()
    }
    const firstGroup = screen.getByRole("radiogroup", { name: /^1\. 是否已具备/u })
    await user.click(within(firstGroup).getByRole("radio", { name: "具备" }))

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    const call = harness.create.mock.calls[0] as [string, {
      groupCode: string
      subType: string
      action: string
      content: Record<string, unknown>
    }]
    expect(call[1].groupCode).toBe("inspection")
    expect(call[1].subType).toBe("hazard")
    expect(call[1].action).toBe("submit")
    expect(call[1].content["hazardId"]).toBe("h-1")
    expect(call[1].content["part"]).toBe("3# 楼基础（测试）")
    expect(call[1].content["hazardLabel"]).toBeUndefined()
    expect(call[1].content["inspectionItems"]).toHaveLength(16)
    expect((call[1].content["inspectionItems"] as Array<string | null>)[0]).toBe("具备")
    expect((call[1].content["inspectionItems"] as Array<string | null>)[1]).toBeNull()
  })

  it("在建工程入口核对清单后自动打开表单并选中对应工程", async () => {
    const original = window.location.href
    window.history.replaceState({}, "", "?group=inspection&hazard=h-1")
    try {
      const harness = createHazardApi([HAZARD_OPTION])
      render(<DailyRecordsPage projectId="demo-pid-001" permissions={FULL_PERMISSIONS} api={harness.api} />)
      const dialog = await screen.findByRole("dialog", { name: "添加记录" })
      expect(within(dialog).getByRole("combobox", { name: "危大工程清单序号" })).toHaveTextContent(HAZARD_OPTION.label)
    } finally {
      window.history.replaceState({}, "", original)
    }
  })

  it("销项后旧入口不打开表单，即使项目还有其他可填报工程", async () => {
    const original = window.location.href
    window.history.replaceState({}, "", "?group=inspection&hazard=closed-test")
    try {
      const harness = createHazardApi([HAZARD_OPTION])
      render(<DailyRecordsPage projectId="demo-pid-001" permissions={FULL_PERMISSIONS} api={harness.api} />)
      expect(await screen.findByText("该危大工程已销项或不在可填报范围内，请到危大管理查看。")).toBeInTheDocument()
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      await userEvent.click(screen.getByRole("button", { name: "添加记录" }))
      expect(screen.getByRole("dialog", { name: "添加记录" })).toBeInTheDocument()
      expect(screen.getByText("请选择危大工程")).toBeInTheDocument()
    } finally {
      window.history.replaceState({}, "", original)
    }
  })

  it("本项目暂无危大工程时显示提示并禁用保存与暂存", async () => {
    const user = userEvent.setup()
    const harness = createHazardApi([])
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={FULL_PERMISSIONS}
        api={harness.api}
      />,
    )

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "巡视检查" }))
    await user.click(screen.getByRole("tab", { name: "危大巡视" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    expect(screen.getByText("本项目暂无危大工程，请先在危大管理中添加")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "危大工程清单序号" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "提交审批" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "暂存" })).toBeDisabled()
  })
})

describe("F-53 危大记录只读详情", () => {
  it("按服务端 hazardLabel 拆出名称与内容，检查项逐条显示已选答案", () => {
    const subType = findRecordSubType("inspection", "hazard")
    if (subType === undefined) throw new Error("缺少危大巡视定义")
    const answers = HAZARD_INSPECTION_ITEMS.map((_item, index) =>
      index === 0 ? "具备" : null,
    )
    render(
      <RecordContentView
        subType={subType}
        recordDate="2026-11-30"
        content={{
          hazardId: "h-1",
          hazardLabel: HAZARD_OPTION.label,
          part: "3# 楼基础（测试）",
          inspectionItems: answers,
        }}
      />,
    )

    expect(screen.getByText("基坑工程")).toBeInTheDocument()
    expect(screen.getByText("演示危大内容-甲（测试）")).toBeInTheDocument()
    expect(screen.getByText("3# 楼基础（测试）")).toBeInTheDocument()
    const firstItem = screen.getByText("是否已具备必要的合格专项勘察设计文件")
      .closest("li")
    expect(firstItem).not.toBeNull()
    expect(within(firstItem as HTMLElement).getByText("具备")).toBeInTheDocument()
    const secondItem = screen.getByText("专项施工方案完善情况；方案技术交底、安全交底完成情况")
      .closest("li")
    expect(secondItem).not.toBeNull()
    expect(within(secondItem as HTMLElement).getByText("—")).toBeInTheDocument()
  })
})