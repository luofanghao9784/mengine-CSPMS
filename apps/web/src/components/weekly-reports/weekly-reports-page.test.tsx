import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { WeeklyReportsPage, formatDateTime } from "./weekly-reports-page"
import type {
  WeeklyReportDetail,
  WeeklyReportListItem,
  WeeklyReportList,
  WeeklyReportsApi,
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

function listItem(overrides: Partial<WeeklyReportListItem>): WeeklyReportListItem {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    periodStart: "2026-03-02",
    periodEnd: "2026-03-08",
    status: "draft",
    createdByUserId: "user-1",
    createdByDisplayName: "测试-填写人（演示）",
    createdAt: "2026-03-02T08:00:00.000Z",
    updatedAt: "2026-03-02T09:00:00.000Z",
    submittedAt: null,
    decidedAt: null,
    returnReason: null,
    isOwn: true,
    ...overrides,
  }
}

function detailOf(row: WeeklyReportListItem): WeeklyReportDetail {
  return {
    ...row,
    tenantId: "tenant-1",
    projectId: "demo-pid-001",
    progressCompleted: "演示-本周完成主体结构二层（测试）",
    progressNextWeek: "演示-下周完成主体结构三层（测试）",
    progressComparison: "演示-实际与计划一致（测试）",
    constructionSafetyReview: "演示-安全评述（测试）",
    progressQualityControl: "演示-质量控制（测试）",
    safetySupervision: "演示-安全监理（测试）",
    issueProgress: "演示-进度问题（测试）",
    issueQuality: null,
    issueSafety: null,
    issuePayment: null,
    issueContract: null,
    supervisionFocus: "演示-模板支撑检查（测试）",
    internalManagement: null,
  }
}

function createApi(rows: WeeklyReportListItem[], listError = false) {
  const list = vi.fn().mockImplementation(async (): Promise<{ ok: true; data: WeeklyReportList }> => ({
    ok: true,
    data: { items: rows, total: rows.length, page: 1, pageSize: 10 },
  }))
  if (listError) {
    list.mockResolvedValue({ ok: false, error: { message: "周报列表加载失败" } })
  }
  const create = vi.fn().mockResolvedValue({ ok: true, data: detailOf(listItem({ id: "new-id" })) })
  const update = vi.fn().mockResolvedValue({ ok: true, data: detailOf(listItem({})) })
  const batchDelete = vi.fn().mockResolvedValue({ ok: true, data: undefined })
  const detail = vi.fn().mockImplementation(async (_pid: string, id: string) => {
    const row = rows.find((item) => item.id === id) ?? listItem({ id })
    return { ok: true as const, data: detailOf(row) }
  })
  const api: WeeklyReportsApi = { list, detail, create, update, batchDelete }
  return { api, list, create, update, batchDelete, detail }
}

async function renderPage(
  rows: WeeklyReportListItem[],
  permissions: ReadonlySet<string> = UPDATE_PERMISSIONS,
  options: { readonly listError?: boolean } = {},
) {
  const harness = createApi(rows, options.listError)
  render(<WeeklyReportsPage pid="demo-pid-001" permissions={permissions} api={harness.api} />)
  if (!options.listError) {
    await waitFor(() => {
      expect(harness.list).toHaveBeenCalled()
    })
  }
  return harness
}

describe("WeeklyReportsPage 权限与列表", () => {
  it("正向：有创建/修改权限时显示添加、本人暂存行可编辑删除，状态色正确", async () => {
    const rows = [
      listItem({ id: "draft-1", status: "draft", isOwn: true }),
      listItem({
        id: "submit-1",
        createdByDisplayName: "测试-同事周报（演示）",
        status: "submitted",
        isOwn: false,
        createdByUserId: "user-2",
        submittedAt: "2026-03-09T02:00:00.000Z",
      }),
      listItem({ id: "apprv-1", status: "approved", isOwn: false, createdByUserId: "user-2" }),
      listItem({
        id: "ret-1",
        status: "returned",
        isOwn: true,
        returnReason: "演示-请补充安全问题（测试）",
      }),
      listItem({ id: "ownsub-1", status: "submitted", isOwn: true, createdByDisplayName: "测试-本人周报（演示）" }),
    ]
    await renderPage(rows)

    expect(screen.getByRole("button", { name: "写周报" })).toBeInTheDocument()
    expect(screen.getByText("退回原因：演示-请补充安全问题（测试）")).toBeInTheDocument()
    expect(screen.getByText("暂存").closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("gray")
    for (const node of screen.getAllByText("待审批")) {
      expect(node.closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("sky")
    }
    expect(screen.getByText("已通过").closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("emerald")
    expect(screen.getByText("已退回").closest("[data-slot='status-tag']")?.getAttribute("data-tone")).toBe("rose")

    const draftRow = screen.getByText("暂存").closest<HTMLElement>('[role="row"]')
    const actions = openActions(within(draftRow as HTMLElement))
    expect(actions.getByRole("button", { name: "编辑" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "删除" })).toBeInTheDocument()

    const submittedRow = screen.getByText("测试-同事周报（演示）").closest<HTMLElement>('[role="row"]')
    expect(within(submittedRow as HTMLElement).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(within(submittedRow as HTMLElement).queryByRole("button", { name: "删除" })).not.toBeInTheDocument()

    // 本人已提交但没有 update_any：前端不显示编辑；服务端同样 403（见接口用例）。
    const ownSubmittedRow = screen.getByText("测试-本人周报（演示）").closest<HTMLElement>('[role="row"]')
    expect(within(ownSubmittedRow as HTMLElement).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(within(ownSubmittedRow as HTMLElement).queryByRole("button", { name: "删除" })).not.toBeInTheDocument()

    const approvedRow = screen.getByText("已通过").closest<HTMLElement>('[role="row"]')
    expect(within(approvedRow as HTMLElement).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
  })

  it("反向：只读权限没有添加、编辑、删除、勾选与批量删除", async () => {
    await renderPage([listItem({ id: "draft-1", status: "draft", isOwn: true })], READONLY_PERMISSIONS)

    expect(screen.queryByRole("button", { name: "写周报" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox", { name: /选择/ })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "查看" })).toBeInTheDocument()
  })

  it("总监可编辑他人待审批记录，不能编辑已通过记录", async () => {
    await renderPage(
      [
        listItem({ id: "submit-1", status: "submitted", isOwn: false, createdByUserId: "user-2", createdByDisplayName: "测试-同事周报（演示）" }),
        listItem({ id: "apprv-1", status: "approved", isOwn: false, createdByUserId: "user-2" }),
      ],
      CHIEF_PERMISSIONS,
    )

    const submittedRow = screen.getByText("测试-同事周报（演示）").closest<HTMLElement>('[role="row"]')
    expect(openActions(within(submittedRow as HTMLElement)).getByRole("button", { name: "编辑" })).toBeInTheDocument()
    const approvedRow = screen.getByText("已通过").closest<HTMLElement>('[role="row"]')
    expect(within(approvedRow as HTMLElement).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
  })
})

describe("WeeklyReportsPage 表单与状态", () => {
  it("保存时前端校验三项必填，不调用接口", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([])
    await user.click(screen.getByRole("button", { name: "写周报" }))

    fireEvent.change(screen.getByLabelText(/开始日期/), { target: { value: "2026-03-02" } })
    fireEvent.change(screen.getByLabelText(/结束日期/), { target: { value: "2026-03-08" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    expect(screen.getAllByRole("alert").some((node) => node.textContent === "请填写此项")).toBe(true)
    expect(harness.create).not.toHaveBeenCalled()
  })

  it("暂存发 action=draft，提交审批发 action=submit，提供上传文件按钮", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([])

    await user.click(screen.getByRole("button", { name: "写周报" }))
    expect(screen.getByRole("button", { name: "上传文件" })).toBeEnabled()
    fireEvent.change(screen.getByLabelText(/开始日期/), { target: { value: "2026-03-02" } })
    fireEvent.change(screen.getByLabelText(/结束日期/), { target: { value: "2026-03-08" } })
    await user.click(screen.getByRole("button", { name: "暂存" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledWith(
        "demo-pid-001",
        expect.objectContaining({ action: "draft", periodStart: "2026-03-02", periodEnd: "2026-03-08" }),
      )
    })

    expect(await screen.findByText("周报已保存，当前状态为「暂存」")).toBeInTheDocument()
    harness.create.mockResolvedValueOnce({ ok: true, data: detailOf(listItem({ status: "submitted" })) })
    await user.click(screen.getByRole("button", { name: "写周报" }))
    fireEvent.change(screen.getByLabelText(/开始日期/), { target: { value: "2026-03-09" } })
    fireEvent.change(screen.getByLabelText(/结束日期/), { target: { value: "2026-03-15" } })
    await user.type(screen.getByLabelText(/截止本周末完成形象进度/), "演示-本周进度（测试）")
    await user.type(screen.getByLabelText(/下周计划完成形象进度/), "演示-下周进度（测试）")
    await user.type(screen.getByLabelText(/工程监理的工作重点/), "演示-工作重点（测试）")
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenLastCalledWith(
        "demo-pid-001",
        expect.objectContaining({ action: "submit", progressCompleted: "演示-本周进度（测试）" }),
      )
    })
    expect(await screen.findByText("周报已保存，当前状态为「待审批」")).toBeInTheDocument()
  })

  it("查看为只读弹窗，显示内容且没有可编辑控件", async () => {
    const user = userEvent.setup()
    await renderPage([listItem({ id: "draft-1", status: "draft", isOwn: true })])

    await user.click(openActions().getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看周报" })
    expect(within(dialog).getByText("演示-本周完成主体结构二层（测试）")).toBeInTheDocument()
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument()
    expect(within(dialog).getByText("暂存")).toBeInTheDocument()
  })

  it("批量删除把勾选的 id 一次性提交", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([listItem({ id: "draft-1", status: "draft", isOwn: true })])

    await user.click(screen.getByRole("checkbox", { name: "选择第 1 行" }))
    await user.click(screen.getByRole("button", { name: "批量删除" }))
    expect(screen.getByRole("dialog", { name: "删除周报？" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledWith("demo-pid-001", ["draft-1"])
    })
  })

  it("空状态与错误状态", async () => {
    await renderPage([])
    expect(screen.getByText("暂无周报")).toBeInTheDocument()
  })

  it("错误状态显示可重试提示", async () => {
    await renderPage([], UPDATE_PERMISSIONS, { listError: true })
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("周报列表暂时无法显示")
    })
  })

  it("查询把起止日期传给列表，重置后清空条件", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([listItem({ id: "draft-1" })])

    fireEvent.change(screen.getByLabelText("查询时间（开始）"), {
      target: { value: "2026-03-01" },
    })
    fireEvent.change(screen.getByLabelText("查询时间（结束）"), {
      target: { value: "2026-03-31" },
    })
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        "demo-pid-001",
        expect.objectContaining({ from: "2026-03-01", to: "2026-03-31", page: 1 }),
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

  it("编辑暂存记录走 update 接口，提交审批发 action=submit", async () => {
    const user = userEvent.setup()
    const harness = await renderPage([listItem({ id: "draft-1", status: "draft", isOwn: true })])

    const row = screen.getByText("暂存").closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    expect(await screen.findByRole("dialog", { name: "编辑监理周报" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledWith(
        "demo-pid-001",
        "draft-1",
        expect.objectContaining({ action: "submit", periodStart: "2026-03-02", periodEnd: "2026-03-08" }),
      )
    })
  })

  it("新建和编辑暂存记录显示暂存；编辑已提交、已退回记录不显示暂存", async () => {
    const user = userEvent.setup()
    await renderPage(
      [
        listItem({ id: "submit-1", status: "submitted", isOwn: false, createdByUserId: "user-2", createdByDisplayName: "测试-同事周报（演示）" }),
        listItem({
          id: "ret-1",
          status: "returned",
          isOwn: true,
          returnReason: "演示-请补充安全问题（测试）",
        }),
        listItem({ id: "draft-1", status: "draft", isOwn: true }),
      ],
      CHIEF_PERMISSIONS,
    )

    await user.click(screen.getByRole("button", { name: "写周报" }))
    const createDialog = await screen.findByRole("dialog", { name: "新增监理周报" })
    expect(within(createDialog).getByRole("button", { name: "暂存" })).toBeInTheDocument()
    await user.click(within(createDialog).getByRole("button", { name: "取消" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "新增监理周报" })).not.toBeInTheDocument()
    })

    const draftRow = screen.getByText("暂存").closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(draftRow as HTMLElement)).getByRole("button", { name: "编辑" }))
    const draftDialog = await screen.findByRole("dialog", { name: "编辑监理周报" })
    expect(within(draftDialog).getByRole("button", { name: "暂存" })).toBeInTheDocument()
    await user.click(within(draftDialog).getByRole("button", { name: "取消" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑监理周报" })).not.toBeInTheDocument()
    })

    for (const status of ["待审批", "已退回"]) {
      const row = screen.getByText(status).closest<HTMLElement>('[role="row"]')
      await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
      const dialog = await screen.findByRole("dialog", { name: "编辑监理周报" })
      expect(within(dialog).queryByRole("button", { name: "暂存" })).not.toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: "取消" })).toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: status === "已退回" ? "重新提交" : "更新送审" })).toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: "取消" }))
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "编辑监理周报" })).not.toBeInTheDocument()
      })
    }
  })

  it("时间统一按 Asia/Shanghai 显示，UTC 16:30 为次日 00:30", () => {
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