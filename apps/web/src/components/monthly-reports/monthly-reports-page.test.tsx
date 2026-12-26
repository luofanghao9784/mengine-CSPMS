import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { MonthlyReportsPage, formatDateTime, formatPeriodRange } from "./monthly-reports-page"
import type {
  MonthlyReportDetail,
  MonthlyReportListItem,
  MonthlyReportList,
  MonthlyReportsApi,
} from "./types"

const UPDATE_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
])
const CHIEF_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])
const READONLY_PERMISSIONS = new Set(["project.record.view"])

const MONTHLY_LABELS = [
  "截止本月末完成形象进度（各单体工程或专项工程）",
  "下月计划完成形象进度",
  "本月实际进度与计划进度比较",
  "施工单位安全生产管理工作评述",
  "工程进度控制的工作情况",
  "工程质量控制的工作情况",
  "安全生产管理的监理工作情况",
  "工程进度控制的主要问题分析及处理情况",
  "工程质量控制的主要问题分析及处理情况",
  "施工单位安全生产管理的主要问题分析及处理情况",
  "工程计量与工程款支付的主要问题分析及处理情况",
  "合同管理及其他事项的主要问题分析及处理情况",
  "工程监理的工作重点",
  "项目监理机构内部管理的工作重点",
] as const

function listItem(overrides: Partial<MonthlyReportListItem>): MonthlyReportListItem {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    periodStart: "2026-10-01",
    periodEnd: "2026-10-31",
    status: "draft",
    createdByUserId: "user-1",
    createdByDisplayName: "测试-填写人甲（演示）",
    createdAt: "2026-10-31T08:00:00.000Z",
    updatedAt: "2026-10-31T09:00:00.000Z",
    submittedAt: null,
    decidedAt: null,
    returnReason: null,
    isOwn: true,
    ...overrides,
  }
}

function detailOf(row: MonthlyReportListItem): MonthlyReportDetail {
  return {
    ...row,
    tenantId: "tenant-1",
    projectId: "demo-pid-001",
    finishedProgress: "演示-本月完成主体结构二层（测试）",
    nextMonthPlanProgress: "演示-下月完成主体结构三层（测试）",
    progressComparison: "演示-实际与计划一致（测试）",
    safetyManagementReview: "演示-安全评述（测试）",
    progressControlWork: "演示-进度控制（测试）",
    qualityControlWork: "演示-质量控制（测试）",
    safetySupervisionWork: "演示-安全监理（测试）",
    progressControlProblem: "演示-进度问题（测试）",
    qualityControlProblem: "演示-质量问题（测试）",
    safetyManagementProblem: "演示-安全问题（测试）",
    measurementPaymentProblem: "演示-计量支付问题（测试）",
    contractManagementProblem: "演示-合同问题（测试）",
    supervisionEmphasis: "演示-模板支撑检查（测试）",
    internalManagementEmphasis: "演示-内部管理重点（测试）",
  }
}

function createApi(rows: MonthlyReportListItem[], listError = false) {
  const list = vi.fn().mockImplementation(async (): Promise<{ ok: true; data: MonthlyReportList }> => ({
    ok: true,
    data: { items: rows, total: rows.length, page: 1, pageSize: 10 },
  }))
  if (listError) {
    list.mockResolvedValue({ ok: false, error: { message: "月报列表加载失败" } })
  }
  const create = vi.fn().mockResolvedValue({ ok: true, data: detailOf(listItem({ id: "new-id" })) })
  const update = vi.fn().mockResolvedValue({ ok: true, data: detailOf(listItem({})) })
  const batchDelete = vi.fn().mockResolvedValue({ ok: true, data: undefined })
  const detail = vi.fn().mockImplementation(async (_pid: string, id: string) => {
    const row = rows.find((item) => item.id === id) ?? listItem({ id })
    return { ok: true as const, data: detailOf(row) }
  })
  const api: MonthlyReportsApi = { list, detail, create, update, batchDelete }
  return { api, list, create, update, batchDelete, detail }
}

async function renderPage(
  rows: MonthlyReportListItem[],
  permissions: ReadonlySet<string> = UPDATE_PERMISSIONS,
  options: { readonly listError?: boolean } = {},
) {
  const harness = createApi(rows, options.listError)
  render(<MonthlyReportsPage pid="demo-pid-001" permissions={permissions} api={harness.api} />)
  if (!options.listError) {
    await waitFor(() => {
      expect(harness.list).toHaveBeenCalledWith("demo-pid-001", expect.objectContaining({ periodic: false }))
    })
  }
  return harness
}

describe("监理期报", () => {
  it("可按时间段填写期报专属字段，月报进度字段不混入", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    render(<MonthlyReportsPage periodic pid="demo-pid-001" permissions={UPDATE_PERMISSIONS} api={harness.api} />)
    await user.click(await screen.findByRole("button", { name: "写期报" }))
    expect(harness.list).toHaveBeenCalledWith("demo-pid-001", expect.objectContaining({ periodic: true }))
    fireEvent.change(screen.getByLabelText(/开始日期/), { target: { value: "2026-12-01" } })
    fireEvent.change(screen.getByLabelText(/结束日期/), { target: { value: "2026-12-15" } })
    await user.type(screen.getByLabelText("工程进展情况"), "测试-期内进展")
    expect(screen.queryByLabelText("下月计划完成形象进度")).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "暂存" }))
    expect(await screen.findByText("期报已保存，当前状态为「暂存」")).toBeInTheDocument()
    expect(harness.create.mock.calls[0]?.[1].periodicFields.periodProgress).toBe("测试-期内进展")
    expect(harness.create.mock.calls[0]?.[1]).not.toHaveProperty("finishedProgress")
  })

  it("只读用户不能新建期报", async () => {
    const harness = createApi([])
    render(<MonthlyReportsPage periodic pid="demo-pid-001" permissions={READONLY_PERMISSIONS} api={harness.api} />)
    expect(await screen.findByText("暂无期报")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "写期报" })).not.toBeInTheDocument()
  })
})

describe("MonthlyReportsPage 列表与权限", () => {
  it("正向：列名、期间文本、四态标签与附件数量；有权限可建/删本人暂存", async () => {
    const rows = [
      listItem({ id: "draft-1", status: "draft", isOwn: true }),
      listItem({
        id: "submit-1",
        status: "submitted",
        isOwn: false,
        createdByDisplayName: "测试-填写人乙（演示）",
      }),
      listItem({
        id: "apprv-1",
        status: "approved",
        isOwn: false,
        createdByDisplayName: "测试-填写人丙（演示）",
      }),
      listItem({
        id: "ret-1",
        status: "returned",
        isOwn: true,
        createdByDisplayName: "测试-填写人丁（演示）",
        returnReason: "演示-请补充安全问题（测试）",
      }),
    ]
    await renderPage(rows)

    for (const header of ["上传人员", "上传时间", "状态", "附件", "操作"]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument()
    }
    expect(screen.getByRole("button", { name: "写月报" })).toBeInTheDocument()
    expect(screen.getAllByText("2026.10.1-2026.10.31").length).toBeGreaterThan(0)
    expect(screen.getAllByText("无附件").length).toBe(rows.length)
    expect(screen.getByText("暂存").closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("gray")
    for (const node of screen.getAllByText("待审批")) {
      expect(node.closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("sky")
    }
    expect(screen.getByText("已通过").closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("emerald")
    expect(screen.getByText("已退回").closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("rose")
    expect(screen.getByText("退回原因：演示-请补充安全问题（测试）")).toBeInTheDocument()

    // 操作列只有立达的「查看」「删除」；编辑从查看弹窗进入。
    const draftRow = screen.getByText("测试-填写人甲（演示）").closest<HTMLElement>('[role="row"]')
    const actions = openActions(within(draftRow as HTMLElement))
    expect(actions.getByRole("button", { name: "查看" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "删除" })).toBeInTheDocument()
    expect(actions.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()

    const submittedRow = screen.getByText("测试-填写人乙（演示）").closest<HTMLElement>('[role="row"]')
    expect(within(submittedRow as HTMLElement).queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
  })

  it("反向：只读权限没有添加、删除、勾选与批量删除", async () => {
    await renderPage([listItem({ id: "draft-1" })], READONLY_PERMISSIONS)

    expect(screen.queryByRole("button", { name: "写月报" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "批量删除" })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox", { name: /选择/ })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "查看" })).toBeInTheDocument()
  })
})

describe("MonthlyReportsPage 表单与状态", () => {
  it("表单文案与立达逐字一致，保存时只把工程监理的工作重点设为必填", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([])
    await user.click(screen.getByRole("button", { name: "写月报" }))

    expect(screen.getByText("月报记录填写时间")).toBeInTheDocument()
    for (const label of MONTHLY_LABELS) {
      expect(screen.getByLabelText(new RegExp(label.replace(/[（）]/gu, "."), "u"))).toBeInTheDocument()
    }
    expect(screen.getAllByText("上传文件")).toHaveLength(15)
    expect(screen.getByRole("group", { name: "整份报告附件" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "暂存" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "提交审批" })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/开始日期/), { target: { value: "2026-10-01" } })
    fireEvent.change(screen.getByLabelText(/结束日期/), { target: { value: "2026-10-31" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    expect(screen.getByText("请填写此项")).toBeInTheDocument()
    expect(harness.create).not.toHaveBeenCalled()
  })

  it("暂存发 action=draft；填写工作重点后提交审批发 action=submit", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([])

    await user.click(screen.getByRole("button", { name: "写月报" }))
    fireEvent.change(screen.getByLabelText(/开始日期/), { target: { value: "2026-10-01" } })
    fireEvent.change(screen.getByLabelText(/结束日期/), { target: { value: "2026-10-31" } })
    await user.click(screen.getByRole("button", { name: "暂存" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledWith(
        "demo-pid-001",
        expect.objectContaining({ action: "draft", periodStart: "2026-10-01", periodEnd: "2026-10-31" }),
      )
    })

    expect(await screen.findByText("月报已保存，当前状态为「暂存」")).toBeInTheDocument()
    harness.create.mockResolvedValueOnce({ ok: true, data: detailOf(listItem({ status: "submitted" })) })
    await user.click(screen.getByRole("button", { name: "写月报" }))
    fireEvent.change(screen.getByLabelText(/开始日期/), { target: { value: "2026-11-01" } })
    fireEvent.change(screen.getByLabelText(/结束日期/), { target: { value: "2026-11-30" } })
    await user.type(screen.getByLabelText(/工程监理的工作重点/), "演示-工作重点（测试）")
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenLastCalledWith(
        "demo-pid-001",
        expect.objectContaining({
          action: "submit",
          supervisionEmphasis: "演示-工作重点（测试）",
        }),
      )
    })
    expect(await screen.findByText("月报已保存，当前状态为「待审批」")).toBeInTheDocument()
  })

  it("查看为只读弹窗，显示 14 项内容且没有可编辑控件；暂存记录可从弹窗进入编辑", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([listItem({ id: "draft-1", status: "draft" })])

    await user.click(openActions().getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看月报" })
    expect(within(dialog).getByText("演示-本月完成主体结构二层（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("演示-内部管理重点（测试）")).toBeInTheDocument()
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "编辑" }))
    expect(await screen.findByRole("dialog", { name: "编辑监理月报" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledWith(
        "demo-pid-001",
        "draft-1",
        expect.objectContaining({ action: "submit", periodStart: "2026-10-01", periodEnd: "2026-10-31" }),
      )
    })
  })

  it("已通过月报查看弹窗没有编辑入口", async () => {
    const user = userEvent.setup()
    await renderPage(
      [
        listItem({
          id: "apprv-1",
          status: "approved",
          isOwn: false,
          createdByDisplayName: "测试-填写人乙（演示）",
        }),
      ],
      CHIEF_PERMISSIONS,
    )

    await user.click(screen.getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看月报" })
    expect(within(dialog).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
  })

  it("批量删除把勾选的 id 一次性提交", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([listItem({ id: "draft-1" })])

    await user.click(screen.getByRole("checkbox", { name: "选择第 1 行" }))
    await user.click(screen.getByRole("button", { name: "批量删除" }))
    expect(screen.getByRole("dialog", { name: "删除月报？" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledWith("demo-pid-001", ["draft-1"])
    })
  })

  it("查询把起止日期传给列表，重置后清空条件；空/错误状态", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([listItem({ id: "draft-1" })])

    fireEvent.change(screen.getByLabelText("查询时间（开始）"), { target: { value: "2026-10-01" } })
    fireEvent.change(screen.getByLabelText("查询时间（结束）"), { target: { value: "2026-10-31" } })
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        "demo-pid-001",
        expect.objectContaining({ from: "2026-10-01", to: "2026-10-31", page: 1 }),
      )
    })
    await user.click(screen.getByRole("button", { name: "重置" }))
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        "demo-pid-001",
        expect.objectContaining({ from: undefined, to: undefined, page: 1 }),
      )
    })
  })

  it("空状态显示暂无月报", async () => {
    await renderPage([])
    expect(screen.getByText("暂无月报")).toBeInTheDocument()
  })

  it("错误状态显示可重试提示", async () => {
    await renderPage([], UPDATE_PERMISSIONS, { listError: true })
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("月报列表暂时无法显示")
    })
  })

  it("期间文本按立达格式显示，时间统一按 Asia/Shanghai", () => {
    expect(formatPeriodRange("2026-10-01", "2026-10-31")).toBe("2026.10.1-2026.10.31")
    expect(formatPeriodRange("2026-01-05", "2026-12-09")).toBe("2026.1.5-2026.12.9")

    const originalTimeZone = process.env.TZ
    process.env.TZ = "UTC"
    try {
      expect(formatDateTime("2026-11-29T16:30:00Z")).toBe("2026-11-30 00:30")
    } finally {
      if (originalTimeZone === undefined) {
        delete process.env.TZ
      } else {
        process.env.TZ = originalTimeZone
      }
    }
  })
})
