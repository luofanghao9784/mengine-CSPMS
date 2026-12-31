import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import * as records from "@/components/daily-records/daily-records-api"
import * as client from "@/lib/api/client"

import { ApprovalsPage, formatApprovalDateTime } from "./approvals-page"
import type {
  ApprovalLogItem,
  ApprovalsApi,
  PendingApprovalItem,
  PendingApprovalParams,
} from "./types"

const FULL_PERMISSIONS = new Set(["project.approval.view", "project.approval.decide"])
const VIEW_ONLY_PERMISSIONS = new Set(["project.approval.view"])

const PROJECT_ID = "demo-pid-001"

function makeDaily(index: number, overrides: Partial<PendingApprovalItem> = {}): PendingApprovalItem {
  return {
    id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
    targetType: "daily_record",
    typeLabel: "施工情况 / 工程施工进展情况",
    groupCode: "construction",
    subType: "progress",
    recordDate: "2026-03-01",
    summary: `演示施工进度记录-${index}（测试）`,
    content: {
      constructionPart: `演示施工部位-${index}（测试）`,
      workName: "主体结构钢筋绑扎（测试）",
      progressDescription: "形象进度 30%（测试）",
      labor: [{ type: "木工（测试）", count: 8 }],
      machines: [],
    },
    createdByUserId: "user-inspector",
    createdByName: "测试-监理员（演示）",
    submittedAt: "2026-03-01T02:00:00.000Z",
    ...overrides,
  } as PendingApprovalItem
}

function makeWeekly(): PendingApprovalItem {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    targetType: "weekly_report",
    typeLabel: "监理周报",
    periodStart: "2026-03-02",
    periodEnd: "2026-03-08",
    summary: "2026-03-02 至 2026-03-08",
    weeklyReport: {
      progressCompleted: "完成三层结构（测试）",
      progressNextWeek: "完成四层结构（测试）",
      progressComparison: null,
      constructionSafetyReview: null,
      progressQualityControl: null,
      safetySupervision: null,
      issueProgress: null,
      issueQuality: null,
      issueSafety: null,
      issuePayment: null,
      issueContract: null,
      supervisionFocus: "模板支撑验收（测试）",
      internalManagement: null,
    },
    createdByUserId: "user-inspector",
    createdByName: "测试-监理员（演示）",
    submittedAt: "2026-03-08T09:30:00.000Z",
  }
}

function makeMonthly(): PendingApprovalItem {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    targetType: "monthly_report",
    typeLabel: "监理月报",
    periodStart: "2026-10-01",
    periodEnd: "2026-10-31",
    summary: "2026-10-01 至 2026-10-31",
    monthlyReport: {
      finishedProgress: "完成主体结构二层（测试）",
      nextMonthPlanProgress: "完成主体结构三层（测试）",
      progressComparison: null,
      safetyManagementReview: null,
      progressControlWork: null,
      qualityControlWork: null,
      safetySupervisionWork: null,
      progressControlProblem: null,
      qualityControlProblem: null,
      safetyManagementProblem: null,
      measurementPaymentProblem: null,
      contractManagementProblem: null,
      supervisionEmphasis: "模板支撑验收（测试）",
      internalManagementEmphasis: null,
    },
    createdByUserId: "user-inspector",
    createdByName: "测试-监理员（演示）",
    submittedAt: "2026-10-31T09:30:00.000Z",
  }
}

function makeLog(index: number): ApprovalLogItem {
  return {
    id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
    targetType: index % 2 === 0 ? "weekly_report" : "daily_record",
    typeLabel: index % 2 === 0 ? "监理周报" : "施工情况 / 工程施工进展情况",
    targetSummary: index === 0 ? null : `演示对象摘要-${index}（测试）`,
    targetDeleted: index === 0,
    decision: index === 0 ? "returned" : "approved",
    reason: index === 0 ? "补充资料（测试）" : null,
    decidedByUserId: "user-chief",
    decidedByName: "测试-总监（演示）",
    decidedAt: "2026-03-02T03:00:00.000Z",
    batchId: index === 0 ? null : "44444444-4444-4444-8444-444444444444",
  }
}

interface ApiHarness {
  readonly api: ApprovalsApi
  readonly listPending: ReturnType<typeof vi.fn>
  readonly approve: ReturnType<typeof vi.fn>
  readonly returnPending: ReturnType<typeof vi.fn>
  readonly listLogs: ReturnType<typeof vi.fn>
}

function createApi(
  pending: PendingApprovalItem[] = [makeDaily(1)],
  logs: ApprovalLogItem[] = [makeLog(1)],
): ApiHarness {
  const listPending = vi.fn(async (_projectId: string, params: PendingApprovalParams) => {
    const filtered = pending.filter(
      (item) =>
        item.targetType === params.targetType
        && (params.periodic === undefined || (item.typeLabel === "监理期报") === params.periodic)
        && (params.groupCode === undefined
          || (item.targetType === "daily_record" && item.groupCode === params.groupCode)),
    )
    return {
      ok: true as const,
      data: {
        items: filtered,
        total: filtered.length,
        page: params.page,
        pageSize: params.pageSize,
      },
    }
  })
  const approve = vi.fn(async (_projectId: string, payload: { ids: readonly string[] }) => ({
    ok: true as const,
    data: { approvedCount: payload.ids.length, batchId: "55555555-5555-4555-8555-555555555555" },
  }))
  const returnPending = vi.fn(async (_projectId: string, payload: { id: string; reason: string }) => ({
    ok: true as const,
    data: { id: payload.id, reason: payload.reason },
  }))
  const listLogs = vi.fn(async (_projectId: string, params: { page: number; pageSize: number }) => ({
    ok: true as const,
    data: {
      items: logs.slice((params.page - 1) * params.pageSize, params.page * params.pageSize),
      total: logs.length,
      page: params.page,
      pageSize: params.pageSize,
    },
  }))
  return {
    api: {
      listPending: listPending as unknown as ApprovalsApi["listPending"],
      approve: approve as unknown as ApprovalsApi["approve"],
      returnPending: returnPending as unknown as ApprovalsApi["returnPending"],
      listLogs: listLogs as unknown as ApprovalsApi["listLogs"],
    },
    listPending,
    approve,
    returnPending,
    listLogs,
  }
}

function renderPage(
  permissions: ReadonlySet<string> = FULL_PERMISSIONS,
  harness: ApiHarness = createApi(),
) {
  render(<ApprovalsPage projectId={PROJECT_ID} permissions={permissions} api={harness.api} />)
  return harness
}

const originalLocation = window.location.href
afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, "", originalLocation)
})

describe("审批弹窗的现场照片", () => {
  const record = makeDaily(1, {
    groupCode: "check",
    subType: "external",
    typeLabel: "检查 / 外部检查",
    summary: "测试-带照片的外部检查",
    content: {},
    attachments: [
      { id: "test-photo", fileName: "测试现场.JPG", fieldCode: "external_check_record" },
      { id: "test-pdf", fileName: "测试说明.pdf" },
    ],
  })

  async function openInspection(permissions: ReadonlySet<string>) {
    renderPage(permissions, createApi([record]))
    const row = (await screen.findByText(record.summary)).closest('[role="row"]')
    const actions = openActions(within(row as HTMLElement))
    await userEvent.setup().click(actions.getByRole("button", { name: "查看" }))
    return within(await screen.findByRole("dialog", { name: "查看审批内容" }))
  }

  it("有记录查看权限时直接显示分栏照片，保留文档操作", async () => {
    vi.stubGlobal("URL", class extends URL {
      static override createObjectURL = vi.fn(() => "blob:test-inspection")
      static override revokeObjectURL = vi.fn()
    })
    try {
      const preview = vi.spyOn(records, "previewRecordAttachment").mockResolvedValue({
        ok: true, blob: new Blob(["测试图片"], { type: "image/jpeg" }),
      })
      const dialog = await openInspection(new Set([...FULL_PERMISSIONS, "project.record.view"]))
      expect(await dialog.findByRole("img", { name: "外部检查记录" })).toHaveAttribute("src", "blob:test-inspection")
      expect(dialog.queryByText("测试现场.JPG")).not.toBeInTheDocument()
      const actions = openActions(dialog)
      expect(actions.getByRole("button", { name: "预览 测试说明.pdf" })).toBeInTheDocument()
      expect(actions.getByRole("button", { name: "下载 测试说明.pdf" })).toBeInTheDocument()
      await userEvent.setup().keyboard("{Escape}")
      expect(preview).toHaveBeenCalledExactlyOnceWith(PROJECT_ID, "test-photo")
      fireEvent.click(dialog.getByRole("button", { name: "关闭" }))
      await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test-inspection"))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("只有审批权限时，不请求照片或提供下载入口", async () => {
    const preview = vi.spyOn(records, "previewRecordAttachment")
    const dialog = await openInspection(FULL_PERMISSIONS)
    expect(dialog.getByText("提交附件")).toBeInTheDocument()
    expect(dialog.queryByRole("img", { name: "外部检查记录" })).not.toBeInTheDocument()
    expect(dialog.queryByRole("button", { name: "更多操作" })).not.toBeInTheDocument()
    expect(dialog.queryByRole("button", { name: /下载/u })).not.toBeInTheDocument()
    expect(preview).not.toHaveBeenCalled()
  })
})

describe("ApprovalsPage 页签与列表", () => {
  it("正向：总监看到六个页签（通知单-即时审批可用），列表含类型、上传人员与北京时间", async () => {
    const user = userEvent.setup()
    const harness = renderPage(FULL_PERMISSIONS, createApi([makeDaily(1), makeWeekly()]))
    expect(screen.getByRole("heading", { level: 2, name: "总监审批" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "每日记录审批" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    expect(screen.getByRole("tab", { name: "监理周报审批" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "监理月报审批" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "监理期报审批" })).toBeInTheDocument()
    const noticeTab = screen.getByRole("tab", { name: /通知单-即时审批/u })
    expect(noticeTab).not.toHaveAttribute("aria-disabled", "true")
    expect(within(noticeTab).queryByText("待接入")).not.toBeInTheDocument()
    const tabs = within(screen.getByRole("tablist", { name: "审批类型" })).getAllByRole("tab")
    expect(tabs).toHaveLength(6)
    expect(tabs[4]).toBe(noticeTab)
    expect(tabs[5]).toHaveAccessibleName("更正与作废审批")
    expect(screen.queryByRole("button", { name: "更正与作废审批" })).not.toBeInTheDocument()

    await screen.findByText("演示施工进度记录-1（测试）")
    expect(screen.getByText("施工情况 / 工程施工进展情况")).toBeInTheDocument()
    expect(screen.getByText("测试-监理员（演示）")).toBeInTheDocument()
    expect(screen.getByText("2026-03-01 10:00")).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "全选当前页" })).toBeInTheDocument()
    const row = screen.getByText("演示施工进度记录-1（测试）").closest<HTMLElement>('[role="row"]')
    const actions = openActions(within(row as HTMLElement))
    expect(actions.getByRole("button", { name: "查看" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "退回" })).toBeInTheDocument()

    await user.click(screen.getByRole("tab", { name: "监理周报审批" }))
    await screen.findByText("2026-03-02 至 2026-03-08")
    expect(harness.listPending).toHaveBeenLastCalledWith(
      PROJECT_ID,
      expect.objectContaining({ targetType: "weekly_report", page: 1 }),
    )
    expect(screen.getByText("监理周报")).toBeInTheDocument()
  })

  it("更正与作废审批与其他类型同级，切换后独立加载申请，返回每日记录时恢复分组", async () => {
    const user = userEvent.setup()
    const request = vi.spyOn(client, "apiRequest").mockResolvedValue({ ok: true, data: { items: [] } })
    renderPage()
    await screen.findByText("演示施工进度记录-1（测试）")
    const ledger = screen.getByRole("tab", { name: "更正与作废审批" })
    await user.click(ledger)
    expect(ledger).toHaveAttribute("aria-selected", "true")
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("ledger")
    expect(screen.queryByText("记录分组")).not.toBeInTheDocument()
    expect(await screen.findByText("暂无更正或作废申请")).toBeInTheDocument()
    expect(request).toHaveBeenCalledWith(`/projects/${PROJECT_ID}/payment-changes`, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    await user.click(screen.getByRole("tab", { name: "每日记录审批" }))
    expect(screen.getByText("记录分组")).toBeInTheDocument()
    expect(await screen.findByText("演示施工进度记录-1（测试）")).toBeInTheDocument()
  })

  it("反向：只有 view 权限时看不到勾选、批量通过与退回，只能查看和打开审批记录", async () => {
    window.history.replaceState(null, "", "?tab=ledger")
    const request = vi.spyOn(client, "apiRequest")
    renderPage(VIEW_ONLY_PERMISSIONS)
    expect(screen.queryByRole("tab", { name: "更正与作废审批" })).not.toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "每日记录审批" })).toHaveAttribute("aria-selected", "true")
    expect(request).not.toHaveBeenCalledWith(`/projects/${PROJECT_ID}/payment-changes`, expect.anything())
    await screen.findByText("演示施工进度记录-1（测试）")
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "批量退回" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "批量通过" })).not.toBeInTheDocument()
    const row = screen.getByText("演示施工进度记录-1（测试）").closest<HTMLElement>('[role="row"]')
    expect(within(row as HTMLElement).getByRole("button", { name: "查看" })).toBeInTheDocument()
    expect(within(row as HTMLElement).queryByRole("button", { name: "通过" })).not.toBeInTheDocument()
    expect(within(row as HTMLElement).queryByRole("button", { name: "退回" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "审批记录" })).toBeInTheDocument()
    await userEvent.setup().click(within(row as HTMLElement).getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看审批内容" })
    expect(within(dialog).queryByRole("button", { name: "通过此条" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "退回" })).not.toBeInTheDocument()
  })

  it("分组筛选只列已启用的 12 个分组，新分组记录按注册表显示类型与只读内容", async () => {
    const user = userEvent.setup()
    const materialSummary = "材料｜演示钢筋（测试）｜3# 楼 5 层（测试）｜12.50吨｜同意进场：是"
    const material = makeDaily(9, {
      groupCode: "material_inspection",
      subType: "entry",
      typeLabel: "报验记录 / 材料、构配件、设备报验",
      summary: materialSummary,
      content: {
        category: "material",
        name: "演示钢筋（测试）",
        usagePart: "3# 楼 5 层（测试）",
        quantity: "12.50",
        unit: "吨",
        meetsDesign: true,
        entryApproved: true,
        acceptor: "测试-验收人（演示）",
        acceptedAt: "2026-11-30T10:30",
      },
    })
    renderPage(FULL_PERMISSIONS, createApi([material]))
    await screen.findByText(materialSummary)
    expect(screen.getByText("报验记录 / 材料、构配件、设备报验")).toBeInTheDocument()

    await user.click(screen.getByRole("combobox", { name: "记录分组" }))
    const options = await screen.findAllByRole("option")
    expect(options.map((option) => option.textContent)).toEqual([
      "全部分组",
      "施工情况",
      "巡视检查",
      "旁站",
      "报验记录",
      "见证取样和平行检验",
      "审查审核",
      "验收情况",
      "检查",
      "会议情况",
      "工程款支付及索赔",
      "工程单据",
      "其他/工作记录及总结",
    ])
    await user.keyboard("{Escape}")

    const row = screen.getByText(materialSummary).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看审批内容" })
    expect(within(dialog).getByText("填写日期")).toBeInTheDocument()
    expect(within(dialog).getByText("类型")).toBeInTheDocument()
    expect(within(dialog).getByText("材料")).toBeInTheDocument()
    expect(within(dialog).getByText("12.50")).toBeInTheDocument()
    expect(within(dialog).getByText("2026-11-30 10:30")).toBeInTheDocument()
    expect(within(dialog).getByText("是否同意进场")).toBeInTheDocument()
  })

  it("按记录分组筛选时带上 groupCode 并回到第一页", async () => {
    const user = userEvent.setup()
    const harness = renderPage(FULL_PERMISSIONS, createApi([makeDaily(1), makeDaily(2)]))
    await screen.findByText("演示施工进度记录-1（测试）")

    await user.click(screen.getByRole("combobox", { name: "记录分组" }))
    await user.click(await screen.findByRole("option", { name: "巡视检查" }))

    await waitFor(() => {
      expect(harness.listPending).toHaveBeenLastCalledWith(
        PROJECT_ID,
        expect.objectContaining({ targetType: "daily_record", groupCode: "inspection", page: 1 }),
      )
    })
  })
})

describe("F-40b 审批页只读整数显示", () => {
  it("查看工程施工进展记录时劳动力数量正常显示", async () => {
    const user = userEvent.setup()
    renderPage(FULL_PERMISSIONS, createApi([makeDaily(1)]))
    const summary = await screen.findByText("演示施工进度记录-1（测试）")
    const row = summary.closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "查看" }))

    const dialog = await screen.findByRole("dialog", { name: "查看审批内容" })
    const laborTable = within(dialog).getByRole("table", { name: "管理人员及劳动力" })
    expect(within(laborTable).getByRole("cell", { name: "木工（测试）" })).toBeInTheDocument()
    expect(within(laborTable).getByRole("cell", { name: "8" })).toBeInTheDocument()
  })
})

describe("ApprovalsPage 批量通过与退回", () => {
  it("行内通过仅确认当前行，取消不提交且保留其他行勾选", async () => {
    const user = userEvent.setup()
    const first = makeDaily(1)
    const second = makeDaily(2)
    const harness = renderPage(FULL_PERMISSIONS, createApi([first, second]))
    const firstRow = await screen.findByRole("row", { name: /演示施工进度记录-1/ })
    const secondRow = screen.getByRole("row", { name: /演示施工进度记录-2/ })
    const other = within(firstRow).getByRole("checkbox")
    const approve = () => openActions(within(secondRow)).getByRole("button", { name: "通过" })
    await user.click(other)
    await user.click(approve())
    const dialog = await screen.findByRole("dialog", { name: "单条审批" })
    await user.click(within(dialog).getByRole("button", { name: "取消" }))
    expect(harness.approve).not.toHaveBeenCalled()
    expect(other).toBeChecked()

    await user.click(approve())
    const confirmation = await screen.findByRole("dialog", { name: "单条审批" })
    await user.click(within(confirmation).getByRole("button", { name: "确认通过" }))
    expect(harness.approve).toHaveBeenCalledTimes(1)
    expect(harness.approve).toHaveBeenCalledWith(PROJECT_ID, {
      targetType: "daily_record",
      ids: [second.id],
      expectedStatus: "submitted",
    })
  })

  it("详情确认只通过正在查看的记录，取消时不提交，也不带上列表中已勾选的另一条", async () => {
    const user = userEvent.setup()
    const first = makeDaily(1)
    const second = makeDaily(2)
    const harness = renderPage(FULL_PERMISSIONS, createApi([first, second]))
    const otherRow = (await screen.findByText("演示施工进度记录-1（测试）")).closest<HTMLElement>('[role="row"]')
    const targetRow = screen.getByText("演示施工进度记录-2（测试）").closest<HTMLElement>('[role="row"]')
    await user.click(within(otherRow as HTMLElement).getByRole("checkbox"))
    await user.click(openActions(within(targetRow as HTMLElement)).getByRole("button", { name: "查看" }))
    const dialog = within(await screen.findByRole("dialog", { name: "查看审批内容" }))

    await user.click(dialog.getByRole("button", { name: "通过此条" }))
    await user.click(dialog.getByRole("button", { name: "取消" }))
    expect(harness.approve).not.toHaveBeenCalled()
    await user.click(dialog.getByRole("button", { name: "通过此条" }))
    await user.click(dialog.getByRole("button", { name: "确认通过" }))
    expect(harness.approve).toHaveBeenCalledTimes(1)
    expect(harness.approve).toHaveBeenCalledWith(PROJECT_ID, {
      targetType: "daily_record",
      ids: [second.id],
      expectedStatus: "submitted",
    })
  })

  it("勾选 3 条后批量通过：确认弹窗显示条数，调用正确接口并刷新提示", async () => {
    const user = userEvent.setup()
    const harness = renderPage(
      FULL_PERMISSIONS,
      createApi([makeDaily(1), makeDaily(2), makeDaily(3), makeWeekly()]),
    )
    await screen.findByText("演示施工进度记录-1（测试）")

    await user.click(screen.getByRole("checkbox", { name: "全选当前页" }))
    expect(screen.getByRole("toolbar", { name: "批量操作" }).querySelector("b")?.textContent).toBe("已选 3 项")
    await user.click(screen.getByRole("button", { name: "批量通过" }))
    const dialog = screen.getByRole("dialog", { name: "批量通过" })
    expect(dialog).toHaveTextContent("确认通过所选 3 条每日记录")
    expect(within(dialog).queryByRole("button", { name: "确认删除" })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "确认通过" }))

    await waitFor(() => {
      expect(harness.approve).toHaveBeenCalledTimes(1)
    })
    expect(harness.approve).toHaveBeenCalledWith(PROJECT_ID, {
      targetType: "daily_record",
      ids: [makeDaily(1).id, makeDaily(2).id, makeDaily(3).id],
      expectedStatus: "submitted",
    })
    expect(await screen.findByText("已通过 3 条每日记录。")).toBeInTheDocument()
    expect(harness.listPending).toHaveBeenCalledTimes(2)
  })

  it("批量退回仅提交勾选项，共用去空白后的原因，成功后清空并刷新", async () => {
    const user = userEvent.setup()
    const harness = renderPage(FULL_PERMISSIONS, createApi([makeDaily(1), makeDaily(2), makeDaily(3)]))
    const all = await screen.findByRole("checkbox", { name: "全选当前页" })
    expect(screen.queryByRole("button", { name: "批量退回" })).not.toBeInTheDocument()
    await user.click(all)
    await user.click(within(screen.getByText("演示施工进度记录-2（测试）").closest('[role="row"]') as HTMLElement).getByRole("checkbox"))
    await user.click(screen.getByRole("button", { name: "批量退回" }))
    const dialog = within(await screen.findByRole("dialog", { name: "批量退回" }))
    expect(dialog.getByText("已选 2 条每日记录")).toBeInTheDocument()
    await user.click(dialog.getByRole("button", { name: "确认退回" }))
    expect(dialog.getByRole("alert")).toHaveTextContent("请填写退回原因")
    expect(harness.returnPending).not.toHaveBeenCalled()
    fireEvent.change(dialog.getByLabelText("退回原因"), { target: { value: "  测试-补充说明  " } })
    harness.returnPending.mockResolvedValueOnce({ ok: true, data: { returnedCount: 2, reason: "测试-补充说明", decision: "returned" } })
    await user.click(dialog.getByRole("button", { name: "确认退回" }))
    expect(harness.returnPending).toHaveBeenCalledTimes(1)
    expect(harness.returnPending).toHaveBeenCalledWith(PROJECT_ID, {
      targetType: "daily_record", ids: [makeDaily(1).id, makeDaily(3).id],
      expectedStatus: "submitted", reason: "测试-补充说明",
    })
    expect(await screen.findByText("已退回 2 条每日记录。")).toBeInTheDocument()
    expect(harness.listPending).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole("toolbar", { name: "批量操作" })).not.toBeInTheDocument()
  })

  it("批量退回周报未收到完整回执不报成功，刷新后重新核对", async () => {
    const user = userEvent.setup()
    const harness = renderPage(FULL_PERMISSIONS, createApi([makeWeekly(), { ...makeWeekly(), id: "test-week-2" }]))
    await user.click(screen.getByRole("tab", { name: "监理周报审批" }))
    await user.click(await screen.findByRole("checkbox", { name: "全选当前页" }))
    await user.click(screen.getByRole("button", { name: "批量退回" }))
    const dialog = within(await screen.findByRole("dialog", { name: "批量退回" }))
    expect(dialog.getByText("已选 2 份周报")).toBeInTheDocument()
    fireEvent.change(dialog.getByLabelText("退回原因"), { target: { value: "测试-补充说明" } })
    harness.returnPending.mockResolvedValueOnce({ ok: true, data: { returnedCount: 1, reason: "测试-补充说明", decision: "returned" } })
    await user.click(dialog.getByRole("button", { name: "确认退回" }))
    expect(harness.returnPending).toHaveBeenCalledWith(PROJECT_ID, {
      targetType: "weekly_report", ids: [makeWeekly().id, "test-week-2"],
      expectedStatus: "submitted", reason: "测试-补充说明",
    })
    expect(await screen.findByText("未确认退回结果，请核对审批状态。")).toBeInTheDocument()
    expect(screen.queryByText("已退回 2 份周报。")).not.toBeInTheDocument()
    expect(screen.queryByRole("toolbar", { name: "批量操作" })).not.toBeInTheDocument()
  })

  it("退回：空原因与超过 500 字都提示，有效原因调用接口并显示成功提示", async () => {
    const user = userEvent.setup()
    const harness = renderPage()
    await screen.findByText("演示施工进度记录-1（测试）")
    const row = screen.getByText("演示施工进度记录-1（测试）").closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "退回" }))

    const dialog = await screen.findByRole("dialog", { name: "退回审批对象" })
    await user.click(within(dialog).getByRole("button", { name: "确认退回" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("请填写退回原因")

    fireEvent.change(within(dialog).getByLabelText("退回原因"), {
      target: { value: "长".repeat(501) },
    })
    await user.click(within(dialog).getByRole("button", { name: "确认退回" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("退回原因不能超过 500 字")

    fireEvent.change(within(dialog).getByLabelText("退回原因"), {
      target: { value: "  请补充现场影像（测试）  " },
    })
    await user.click(within(dialog).getByRole("button", { name: "确认退回" }))

    await waitFor(() => {
      expect(harness.returnPending).toHaveBeenCalledTimes(1)
    })
    expect(harness.returnPending).toHaveBeenCalledWith(PROJECT_ID, {
      targetType: "daily_record",
      id: makeDaily(1).id,
      reason: "请补充现场影像（测试）",
      expectedStatus: "submitted",
    })
    expect(await screen.findByText("已退回 1 条每日记录。")).toBeInTheDocument()
    expect(screen.queryByRole("dialog", { name: "退回审批对象" })).not.toBeInTheDocument()
  })
})

describe("ApprovalsPage 审批记录", () => {
  it("打开审批记录弹窗、显示已删除对象并翻页", async () => {
    const user = userEvent.setup()
    const logs = Array.from({ length: 11 }, (_, index) => makeLog(index))
    const harness = renderPage(FULL_PERMISSIONS, createApi([makeDaily(1)], logs))
    await screen.findByText("演示施工进度记录-1（测试）")

    await user.click(screen.getByRole("button", { name: "审批记录" }))
    const dialog = await screen.findByRole("dialog", { name: "审批记录" })
    expect(await within(dialog).findByText("对象已删除")).toBeInTheDocument()
    expect(within(dialog).getByText("已退回")).toBeInTheDocument()
    expect(within(dialog).getByText("补充资料（测试）")).toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "第 2 页" }))
    await waitFor(() => {
      expect(harness.listLogs).toHaveBeenLastCalledWith(
        PROJECT_ID,
        expect.objectContaining({ page: 2, pageSize: 10 }),
      )
    })
    expect(await within(dialog).findByText("演示对象摘要-10（测试）")).toBeInTheDocument()
  })

  it("通知单即时审批日志显示「通知单」类型与「未通过」决定", async () => {
    const user = userEvent.setup()
    const log: ApprovalLogItem = {
      ...makeLog(1),
      targetType: "notice_contact_form",
      typeLabel: "通知单",
      targetSummary: "演示通知事由（测试）",
      targetDeleted: false,
      decision: "rejected",
      reason: null,
      batchId: null,
    }
    renderPage(FULL_PERMISSIONS, createApi([makeDaily(1)], [log]))
    await screen.findByText("演示施工进度记录-1（测试）")

    await user.click(screen.getByRole("button", { name: "审批记录" }))
    const dialog = await screen.findByRole("dialog", { name: "审批记录" })
    expect(await within(dialog).findByText("通知单")).toBeInTheDocument()
    expect(within(dialog).getByText("未通过")).toBeInTheDocument()
    expect(within(dialog).getByText("演示通知事由（测试）")).toBeInTheDocument()
    expect(within(dialog).queryByText("对象已删除")).not.toBeInTheDocument()
  })
})

describe("ApprovalsPage 空状态与错误状态", () => {
  it("没有待审批对象时显示空状态", async () => {
    renderPage(FULL_PERMISSIONS, createApi([]))
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("暂无待审批的每日记录")
    })
  })

  it("加载失败时显示错误状态，重试会再次请求", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    harness.listPending.mockResolvedValue({ ok: false, error: { message: "服务暂不可用" } })
    renderPage(FULL_PERMISSIONS, harness)

    expect(await screen.findByText("加载失败")).toBeInTheDocument()
    expect(screen.getByText("服务暂不可用")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "重试" }))
    await waitFor(() => {
      expect(harness.listPending).toHaveBeenCalledTimes(2)
    })
  })
})

describe("ApprovalsPage 月报审批", () => {
  it("月报与期报切换时重新按类型查询，不沿用月报的批量勾选", async () => {
    const user = userEvent.setup()
    const harness = renderPage(FULL_PERMISSIONS, createApi([makeMonthly()]))
    await user.click(screen.getByRole("tab", { name: "监理月报审批" }))
    await user.click(await screen.findByRole("checkbox", { name: "全选当前页" }))
    expect(screen.getByRole("button", { name: "批量通过" })).toBeInTheDocument()
    await user.click(screen.getByRole("tab", { name: "监理期报审批" }))
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("periodic")
    expect(harness.listPending).toHaveBeenLastCalledWith(
      PROJECT_ID, expect.objectContaining({ targetType: "monthly_report", periodic: true, page: 1 }),
    )
    expect(await screen.findByText("暂无待审批的期报")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "批量通过" })).not.toBeInTheDocument()
  })

  it("月报页签拉取 monthly_report，查看显示 14 项内容并可退回", async () => {
    const user = userEvent.setup()
    const harness = renderPage(FULL_PERMISSIONS, createApi([makeMonthly()]))

    await user.click(screen.getByRole("tab", { name: "监理月报审批" }))
    const summary = await screen.findByText("2026-10-01 至 2026-10-31")
    expect(harness.listPending).toHaveBeenLastCalledWith(
      PROJECT_ID,
      expect.objectContaining({ targetType: "monthly_report", periodic: false, page: 1 }),
    )

    const row = summary.closest<HTMLElement>('[role="row"]')
    expect(within(row as HTMLElement).getByText("监理月报")).toBeInTheDocument()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看审批内容" })
    expect(within(dialog).getByText("截止本月末完成形象进度（各单体工程或专项工程）")).toBeInTheDocument()
    expect(within(dialog).getByText("完成主体结构二层（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("模板支撑验收（测试）")).toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "关闭" }))
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "退回" }))
    const returnDialog = await screen.findByRole("dialog", { name: "退回审批对象" })
    fireEvent.change(within(returnDialog).getByLabelText("退回原因"), {
      target: { value: "演示-请补充本月安全问题（测试）" },
    })
    await user.click(within(returnDialog).getByRole("button", { name: "确认退回" }))
    await waitFor(() => {
      expect(harness.returnPending).toHaveBeenCalledWith(
        PROJECT_ID,
        expect.objectContaining({ targetType: "monthly_report", reason: "演示-请补充本月安全问题（测试）" }),
      )
    })
  })

  it("只读权限能看到月报但看不到退回按钮", async () => {
    const user = userEvent.setup()
    const harness = renderPage(VIEW_ONLY_PERMISSIONS, createApi([makeMonthly()]))
    await user.click(screen.getByRole("tab", { name: "监理月报审批" }))
    const summary = await screen.findByText("2026-10-01 至 2026-10-31")
    const row = summary.closest<HTMLElement>('[role="row"]')
    expect(within(row as HTMLElement).getByRole("button", { name: "查看" })).toBeInTheDocument()
    expect(within(row as HTMLElement).queryByRole("button", { name: "退回" })).not.toBeInTheDocument()
    expect(harness.listPending).toHaveBeenLastCalledWith(
      PROJECT_ID,
      expect.objectContaining({ targetType: "monthly_report" }),
    )
  })
})

describe("formatApprovalDateTime", () => {
  it("TZ=UTC 时输入仍按 Asia/Shanghai 显示", () => {
    const originalTimeZone = process.env.TZ
    process.env.TZ = "UTC"
    try {
      expect(formatApprovalDateTime("2026-03-01T02:00:00.000Z")).toBe("2026-03-01 10:00")
      expect(formatApprovalDateTime("2026-03-01T20:30:00.000Z")).toBe("2026-03-02 04:30")
      expect(formatApprovalDateTime(null)).toBe("—")
    } finally {
      if (originalTimeZone === undefined) {
        delete process.env.TZ
      } else {
        process.env.TZ = originalTimeZone
      }
    }
  })
})
