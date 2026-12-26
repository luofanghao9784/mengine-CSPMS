import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { DailyRecordsPage, formatDateTime } from "./daily-records-page"
import { DAILY_RECORD_GROUPS } from "./catalog"
import { RecordContentView } from "./record-content-view"
import type { RecordSubTypeDef } from "./catalog"
import type { DailyRecordItem, DailyRecordsApi } from "./types"

const FULL_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

const OWN_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
])

const READONLY_PERMISSIONS = new Set(["project.record.view"])

function makeRow(overrides: Partial<DailyRecordItem> = {}): DailyRecordItem {
  return {
    id: "r-draft",
    groupCode: "construction",
    subType: "environment",
    recordDate: "2026-03-01",
    content: { weatherOk: true },
    summary: "天气良好，不影响施工",
    status: "draft",
    createdByUserId: "u-inspector",
    createdByName: "测试-监理员（演示）",
    createdByMe: true,
    createdAt: "2026-03-01T02:00:00.000Z",
    updatedAt: "2026-03-01T02:00:00.000Z",
    submittedAt: null,
    decidedAt: null,
    decidedByUserId: null,
    returnReason: null,
    ...overrides,
  }
}

interface ApiHarness {
  readonly api: DailyRecordsApi
  readonly list: ReturnType<typeof vi.fn>
  readonly create: ReturnType<typeof vi.fn>
  readonly update: ReturnType<typeof vi.fn>
  readonly batchDelete: ReturnType<typeof vi.fn>
}

function createApi(items: DailyRecordItem[] = [makeRow()]): ApiHarness {
  const list = vi.fn().mockResolvedValue({
    ok: true,
    data: { items, total: items.length, page: 1, pageSize: 10 },
  })
  const create = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  const update = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  const batchDelete = vi.fn().mockResolvedValue({ ok: true, data: null })
  return {
    api: { list, create, update, batchDelete },
    list,
    create,
    update,
    batchDelete,
  }
}

async function renderPage(
  permissions: ReadonlySet<string> = FULL_PERMISSIONS,
  harness: ApiHarness = createApi(),
) {
  render(
    <DailyRecordsPage projectId="demo-pid-001" permissions={permissions} api={harness.api} />,
  )
  return harness
}

describe("DailyRecordsPage 正向与反向权限", () => {
  it("正向：有权限时显示分组、子类型页签与添加按钮，本人暂存记录可查看/编辑/删除", async () => {
    const harness = createApi([makeRow()])
    await renderPage(FULL_PERMISSIONS, harness)

    expect(screen.queryByRole("button", { name: "现场影像" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "安全验证" })).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "每日记录" })).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole("button", { name: "选择记录分组" }))
    expect(screen.getByRole("tablist", { name: "每日记录分组" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "施工情况" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("tab", { name: "巡视检查" })).toBeInTheDocument()
    await userEvent.setup().keyboard("{Escape}")
    expect(screen.getByRole("tab", { name: "施工环境情况" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("button", { name: "添加记录" })).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByText("天气良好，不影响施工")).toBeInTheDocument()
    })
    const row = screen.getByText("天气良好，不影响施工").closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const actions = openActions(within(row as HTMLElement))
    expect(actions.getByRole("button", { name: "查看" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "编辑" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "删除" })).toBeInTheDocument()
  })

  it("反向：只读角色看不到添加、编辑、删除与勾选，只能查看", async () => {
    const harness = createApi([makeRow()])
    await renderPage(READONLY_PERMISSIONS, harness)

    await waitFor(() => {
      expect(screen.getByText("天气良好，不影响施工")).toBeInTheDocument()
    })
    expect(screen.queryByRole("button", { name: "添加记录" })).not.toBeInTheDocument()
    const row = screen.getByText("天气良好，不影响施工").closest<HTMLElement>('[role="row"]')
    expect(within(row as HTMLElement).getByRole("button", { name: "查看" })).toBeInTheDocument()
    expect(within(row as HTMLElement).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(within(row as HTMLElement).queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
  })

  it("有管理权限可编辑和删除他人待审批记录，已通过记录只提供查看和作废", async () => {
    const othersSubmitted = makeRow({
      id: "r-other-submitted",
      createdByMe: false,
      status: "submitted",
      summary: "他人提交的巡视记录",
      submittedAt: "2026-03-02T02:00:00.000Z",
    })
    const approved = makeRow({
      id: "r-approved",
      createdByMe: true,
      status: "approved",
      summary: "已通过的施工记录",
    })
    const harness = createApi([othersSubmitted, approved])
    await renderPage(FULL_PERMISSIONS, harness)

    await waitFor(() => {
      expect(screen.getByText("他人提交的巡视记录")).toBeInTheDocument()
    })
    const otherRow = screen.getByText("他人提交的巡视记录").closest<HTMLElement>('[role="row"]')
    const actions = openActions(within(otherRow as HTMLElement))
    expect(actions.getByRole("button", { name: "编辑" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "删除" })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole("dialog", { name: "更多操作" }), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "更多操作" })).not.toBeInTheDocument())

    const approvedRow = screen.getByText("已通过的施工记录").closest<HTMLElement>('[role="row"]')
    const approvedActions = openActions(within(approvedRow as HTMLElement))
    expect(approvedActions.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(approvedActions.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    expect(approvedActions.queryByRole("button", { name: "更正" })).not.toBeInTheDocument()
    fireEvent.click(approvedActions.getByRole("button", { name: "作废" }))
    const dialog = await screen.findByRole("dialog", { name: "申请作废记录" })
    expect(within(dialog).getByRole("button", { name: "提交作废申请" })).toBeDisabled()
  })

  it("本人可删除已退回的记录，不能删除他人、已作废或带已批单据的待审批记录", async () => {
    await renderPage(OWN_PERMISSIONS, createApi([
      makeRow({ id: "other", summary: "测试-他人提交", status: "submitted", createdByMe: false }),
      makeRow({ id: "voided", summary: "测试-已作废记录", status: "voided" }),
      makeRow({ id: "locked", summary: "测试-单据已批", status: "submitted", hasApprovedForm: true }),
      makeRow({ id: "pending", summary: "测试-作废审核", status: "approved", pendingChange: "void" }),
      makeRow({ id: "returned", summary: "测试-退回", status: "returned" }),
    ]))
    for (const summary of ["测试-他人提交", "测试-已作废记录", "测试-单据已批", "测试-作废审核"]) {
      const row = (await screen.findByText(summary)).closest<HTMLElement>('[role="row"]')!
      expect(within(row).getByRole("button", { name: "查看" })).toBeInTheDocument()
      expect(within(row).getAllByRole("button")).toHaveLength(1)
    }
    const returned = screen.getByText("测试-退回").closest<HTMLElement>('[role="row"]')!
    expect(openActions(within(returned)).getByRole("button", { name: "删除" })).toBeInTheDocument()
  })
})

describe("DailyRecordsPage 表单与批量操作", () => {
  it("暂存调用 action=draft，提交审批调用 action=submit，并带上选中的子类型与内容", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "巡视检查" }))
    await user.click(screen.getByRole("tab", { name: "质量巡视" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-03-10" } })
    fireEvent.change(screen.getByLabelText(/巡查部位/u), { target: { value: "演示巡查部位（测试）" } })
    fireEvent.change(screen.getByLabelText(/施工工作名称/u), { target: { value: "演示工作（测试）" } })
    fireEvent.change(screen.getByLabelText(/主要巡查内容/u), { target: { value: "主要巡查内容（测试）" } })
    fireEvent.change(screen.getByLabelText(/存在问题及处理情况/u), { target: { value: "无问题（测试）" } })
    fireEvent.change(screen.getByLabelText(/整改要求/u), { target: { value: "无需整改（测试）" } })
    await user.click(screen.getByRole("button", { name: "暂存" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "inspection",
        subType: "quality",
        recordDate: "2026-03-10",
        action: "draft",
        content: expect.objectContaining({
          inspectionPart: "演示巡查部位（测试）",
          workName: "演示工作（测试）",
          inspectionContent: "主要巡查内容（测试）",
        }),
      }),
    )
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })

    expect(await screen.findByText("每日记录已保存，当前状态为「暂存」")).toBeInTheDocument()
    harness.create.mockResolvedValueOnce({ ok: true, data: makeRow({ status: "submitted" }) })
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-03-11" } })
    fireEvent.change(screen.getByLabelText(/巡查部位/u), { target: { value: "演示巡查部位二（测试）" } })
    fireEvent.change(screen.getByLabelText(/施工工作名称/u), { target: { value: "演示工作二（测试）" } })
    fireEvent.change(screen.getByLabelText(/主要巡查内容/u), { target: { value: "主要巡查内容二（测试）" } })
    fireEvent.change(screen.getByLabelText(/存在问题及处理情况/u), { target: { value: "无问题（测试）" } })
    fireEvent.change(screen.getByLabelText(/整改要求/u), { target: { value: "无需整改（测试）" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(2)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({ action: "submit", recordDate: "2026-03-11" }),
    )
    expect(await screen.findByText("每日记录已保存，当前状态为「待审批」")).toBeInTheDocument()
  })

  it("批量删除需勾选并确认，确认后调用接口并刷新列表", async () => {
    const user = userEvent.setup()
    const draft = makeRow({ id: "r-batch-draft" })
    const harness = createApi([draft])
    await renderPage(OWN_PERMISSIONS, harness)

    await waitFor(() => {
      expect(screen.getByText("天气良好，不影响施工")).toBeInTheDocument()
    })
    const listCallsBefore = harness.list.mock.calls.length
    await user.click(screen.getByRole("checkbox", { name: `选择第 1 行` }))
    await user.click(screen.getByRole("button", { name: "批量删除" }))
    expect(screen.getByRole("dialog", { name: "删除所选记录" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledWith("demo-pid-001", [draft.id])
    })
    await waitFor(() => {
      expect(harness.list.mock.calls.length).toBeGreaterThan(listCallsBefore)
    })
  })
})

describe("DailyRecordsPage 暂存按钮显隐", () => {
  it("编辑已提交/已退回记录时无暂存；新建与编辑暂存记录时有暂存", async () => {
    const user = userEvent.setup()
    const submitted = makeRow({
      id: "r-submitted",
      status: "submitted",
      summary: "本人已提交记录",
      submittedAt: "2026-03-02T02:00:00.000Z",
    })
    const returned = makeRow({
      id: "r-returned",
      status: "returned",
      summary: "本人已退回记录",
      submittedAt: "2026-03-03T02:00:00.000Z",
      returnReason: "请补充整改要求（测试）",
    })
    const draft = makeRow({ id: "r-draft-edit", status: "draft", summary: "本人暂存记录" })
    const harness = createApi([submitted, returned, draft])
    await renderPage(FULL_PERMISSIONS, harness)

    await waitFor(() => {
      expect(screen.getByText("本人已提交记录")).toBeInTheDocument()
    })

    for (const summary of ["本人已提交记录", "本人已退回记录"]) {
      const row = screen.getByText(summary).closest<HTMLElement>('[role="row"]')
      await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
      const dialog = screen.getByRole("dialog", { name: "编辑记录" })
      expect(within(dialog).queryByRole("button", { name: "暂存" })).not.toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: "取消" })).toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: summary === "本人已退回记录" ? "重新提交" : "更新送审" })).toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: "取消" }))
    }

    const draftRow = screen.getByText("本人暂存记录").closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(draftRow as HTMLElement)).getByRole("button", { name: "编辑" }))
    const draftDialog = screen.getByRole("dialog", { name: "编辑记录" })
    expect(within(draftDialog).getByRole("button", { name: "暂存" })).toBeInTheDocument()
    await user.click(within(draftDialog).getByRole("button", { name: "取消" }))

    await user.click(screen.getByRole("button", { name: "添加记录" }))
    const createDialog = screen.getByRole("dialog", { name: "添加记录" })
    expect(within(createDialog).getByRole("button", { name: "暂存" })).toBeInTheDocument()
  })
})

describe("DailyRecordsPage 正式占位文案", () => {
  it("目录内所有占位文字不含测试、演示、假等字样", () => {
    const placeholders = DAILY_RECORD_GROUPS.flatMap((group) =>
      group.subTypes.flatMap((subType) =>
        subType.fields.flatMap((field) =>
          field.placeholder === undefined ? [] : [field.placeholder],
        ),
      ),
    )
    expect(placeholders.length).toBeGreaterThan(0)
    for (const placeholder of placeholders) {
      expect(placeholder).not.toMatch(/测试|演示|假/u)
    }
  })
})

describe("F-40 新分组表单", () => {
  it("报验记录：下拉、数量字符串与验收时间按口径提交，暂存 action=draft", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "报验记录" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    const group = screen.getByRole("radiogroup", { name: "类型" })
    await user.click(within(group).getByRole("radio", { name: "材料" }))
    fireEvent.change(screen.getByLabelText(/名称/u), { target: { value: "演示钢筋（测试）" } })
    fireEvent.change(screen.getByLabelText(/使用部位/u), { target: { value: "3# 楼 5 层（测试）" } })
    fireEvent.change(screen.getByLabelText(/^数量/u), { target: { value: "12.50" } })
    fireEvent.change(screen.getByLabelText(/^单位/u), { target: { value: "吨" } })
    fireEvent.change(screen.getByLabelText(/监理验收人/u), { target: { value: "测试-验收人（演示）" } })
    fireEvent.change(screen.getByLabelText(/验收时间/u), { target: { value: "2026-11-30T10:30" } })
    await user.click(screen.getByRole("button", { name: "暂存" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "material_inspection",
        subType: "entry",
        recordDate: "2026-11-30",
        action: "draft",
        content: expect.objectContaining({
          category: "material",
          name: "演示钢筋（测试）",
          usagePart: "3# 楼 5 层（测试）",
          quantity: "12.50",
          unit: "吨",
          meetsDesign: true,
          entryApproved: true,
          acceptor: "测试-验收人（演示）",
          acceptedAt: "2026-11-30T10:30",
        }),
      }),
    )
  })

  it("见证取样：送样早于取样时前端提示且不提交，改正后按 action=submit 提交", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "见证取样和平行检验" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/样品名称/u), { target: { value: "演示钢筋（测试）" } })
    fireEvent.change(screen.getByLabelText(/取样部位/u), { target: { value: "3# 楼 5 层（测试）" } })
    fireEvent.change(screen.getByLabelText(/^数量/u), { target: { value: "3.00" } })
    fireEvent.change(screen.getByLabelText(/样品单位/u), { target: { value: "组" } })
    fireEvent.change(screen.getByLabelText(/见证人/u), { target: { value: "测试-见证人（演示）" } })
    fireEvent.change(screen.getByLabelText(/取样时间/u), { target: { value: "2026-11-30T10:00" } })
    fireEvent.change(screen.getByLabelText(/送样时间/u), { target: { value: "2026-11-30T09:00" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    expect(screen.getByRole("alert")).toHaveTextContent("送样时间不得早于取样时间")
    expect(harness.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/送样时间/u), { target: { value: "2026-11-30T10:30" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "sampling",
        subType: "witness",
        action: "submit",
        content: expect.objectContaining({
          sampleName: "演示钢筋（测试）",
          sampledAt: "2026-11-30T10:00",
          sentAt: "2026-11-30T10:30",
        }),
      }),
    )
  })

  it("平行检验：结果为不合格且未填问题时前端提示且不提交", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "见证取样和平行检验" }))
    await user.click(screen.getByRole("tab", { name: "平行检验" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/检验部位/u), { target: { value: "3# 楼 5 层（测试）" } })
    fireEvent.change(screen.getByLabelText(/检验项目/u), { target: { value: "钢筋保护层（测试）" } })
    fireEvent.change(screen.getByLabelText(/检验人员/u), { target: { value: "测试-检验人（演示）" } })
    fireEvent.change(screen.getByLabelText(/检验内容/u), { target: { value: "抽测钢筋保护层（测试）" } })
    const group = screen.getByRole("radiogroup", { name: "检验结果" })
    await user.click(within(group).getByRole("radio", { name: "不合格" }))
    await user.click(screen.getByRole("button", { name: "暂存" }))

    expect(screen.getByRole("alert")).toHaveTextContent(
      "检验结果为不合格时必须填写存在问题及处理情况",
    )
    expect(harness.create).not.toHaveBeenCalled()
  })
})

describe("F-40 施工情况回归：通用表格提交结构不变", () => {
  it("工程施工进展情况提交的 labor / machines 结构与 F-37 一致", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "施工情况" }))
    await user.click(screen.getByRole("tab", { name: "工程施工进展情况" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    fireEvent.change(screen.getByLabelText(/施工部位/u), { target: { value: "3# 楼 5 层（测试）" } })
    fireEvent.change(screen.getByLabelText(/工作名称/u), { target: { value: "钢筋绑扎（测试）" } })
    fireEvent.change(screen.getByLabelText(/形象进度/u), { target: { value: "完成 60%（测试）" } })
    await user.click(screen.getByRole("button", { name: "添加劳动力" }))
    fireEvent.change(screen.getByLabelText("类型"), { target: { value: "木工（测试）" } })
    fireEvent.change(screen.getByLabelText("数量"), { target: { value: "8" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "construction",
        subType: "progress",
        action: "submit",
        content: {
          constructionPart: "3# 楼 5 层（测试）",
          workName: "钢筋绑扎（测试）",
          progressDescription: "完成 60%（测试）",
          labor: [{ type: "木工（测试）", count: 8 }],
          machines: [],
        },
      }),
    )
  })
})

describe("F-41 旁站、验收情况、会议情况表单", () => {
  it("旁站：子类型与危大旁站已启用，结束时间早于开始时拦截，改正后提交", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "旁站" }))
    expect(screen.getByRole("tab", { name: "质量旁站" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "安全旁站" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "危大旁站" })).toBeEnabled()

    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    fireEvent.change(screen.getByLabelText(/旁站关键部位\/关键工序/u), {
      target: { value: "土方回填（测试）" },
    })
    fireEvent.change(screen.getByLabelText("施工单位"), {
      target: { value: "演示施工单位-甲（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/旁站部位/u), { target: { value: "1# 楼基础（测试）" } })
    fireEvent.change(screen.getByLabelText(/旁站开始时间/u), {
      target: { value: "2026-11-30T10:00" },
    })
    fireEvent.change(screen.getByLabelText(/旁站结束时间/u), {
      target: { value: "2026-11-30T09:00" },
    })
    fireEvent.change(screen.getByLabelText(/关键工序施工情况/u), {
      target: { value: "分层回填夯实（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/发现的问题及处理情况/u), {
      target: { value: "无（测试）" },
    })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    expect(screen.getByRole("alert")).toHaveTextContent("旁站结束时间不得早于开始时间")
    expect(harness.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/旁站结束时间/u), {
      target: { value: "2026-11-30T12:00" },
    })
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "side_station",
        subType: "quality",
        action: "submit",
        content: expect.objectContaining({
          keyPartProcess: "土方回填（测试）",
          startAt: "2026-11-30T10:00",
          endAt: "2026-11-30T12:00",
          managersPresent: true,
          constructionStatus: "分层回填夯实（测试）",
          issues: "无（测试）",
        }),
      }),
    )
  })

  it("验收情况：不同意进场未填原因时拦截，填原因后按 action=draft 提交", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "验收情况" }))
    await user.click(screen.getByRole("tab", { name: "施工机械设备进场验收" }))
    expect(screen.getByRole("tab", { name: "危大工程验收" })).toBeEnabled()

    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    fireEvent.change(screen.getByLabelText(/设备名称/u), { target: { value: "演示塔吊（测试）" } })
    fireEvent.change(screen.getByLabelText(/^数量/u), { target: { value: "2.00" } })
    fireEvent.change(screen.getByLabelText(/^单位/u), { target: { value: "台" } })
    fireEvent.change(screen.getByLabelText(/报验单位/u), {
      target: { value: "演示施工单位-甲（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/监理验收人/u), {
      target: { value: "测试-验收人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/进场日期/u), { target: { value: "2026-11-01" } })
    const group = screen.getByRole("radiogroup", { name: "审核结论" })
    await user.click(within(group).getByRole("radio", { name: "不同意进场" }))
    await user.click(screen.getByRole("button", { name: "暂存" }))

    expect(screen.getByRole("alert")).toHaveTextContent(
      "审核结论为不同意进场时必须填写不同意原因",
    )
    expect(harness.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/不同意原因/u), {
      target: { value: "资料不齐全（测试）" },
    })
    await user.click(screen.getByRole("button", { name: "暂存" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "acceptance",
        subType: "equipment_entry",
        action: "draft",
        content: expect.objectContaining({
          equipmentName: "演示塔吊（测试）",
          quantity: "2.00",
          unit: "台",
          entryDate: "2026-11-01",
          conclusion: "rejected",
          rejectReason: "资料不齐全（测试）",
        }),
      }),
    )
  })

  it("会议情况：监理例会期数按整数提交", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    await renderPage(OWN_PERMISSIONS, harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "会议情况" }))
    await user.click(screen.getByRole("tab", { name: "监理例会" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))
    fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-11-30" } })
    fireEvent.change(screen.getByLabelText(/会议时间/u), {
      target: { value: "2026-11-30T09:00" },
    })
    fireEvent.change(screen.getByLabelText(/会议地点/u), {
      target: { value: "演示会议室（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/会议主持人/u), {
      target: { value: "测试-主持人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/会议记录人/u), {
      target: { value: "测试-记录人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/会议内容/u), { target: { value: "会议内容（测试）" } })
    fireEvent.change(screen.getByLabelText(/会议名称/u), {
      target: { value: "演示监理例会（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/会议期数/u), { target: { value: "3" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "meeting",
        subType: "regular",
        action: "submit",
        content: expect.objectContaining({
          meetingAt: "2026-11-30T09:00",
          location: "演示会议室（测试）",
          meetingName: "演示监理例会（测试）",
          session: 3,
        }),
      }),
    )
  })

  it("会议情况：只读查看显示中文选项", async () => {
    const user = userEvent.setup()
    const readOnly = createApi([
      makeRow({
        id: "r-meeting-readonly",
        groupCode: "meeting",
        subType: "topic",
        status: "submitted",
        createdByMe: false,
        summary: "专题会议｜演示专题（测试）｜2026-11-30 09:00｜演示会议室（测试）",
        content: {
          topic: "演示专题（测试）",
          category: "quality",
          meetingAt: "2026-11-30T09:00",
          location: "演示会议室（测试）",
          host: "测试-主持人（演示）",
          recorder: "测试-记录人（演示）",
          content: "会议内容（测试）",
        },
      }),
    ])
    await renderPage(READONLY_PERMISSIONS, readOnly)
    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "会议情况" }))
    await user.click(screen.getByRole("tab", { name: "专题会议" }))
    const row = screen.getByText(
      "专题会议｜演示专题（测试）｜2026-11-30 09:00｜演示会议室（测试）",
    ).closest<HTMLElement>('[role="row"]')
    await user.click(within(row as HTMLElement).getByRole("button", { name: "查看" }))
    const dialog = screen.getByRole("dialog", { name: "查看记录" })
    expect(within(dialog).getByText("质量类")).toBeInTheDocument()
    expect(within(dialog).getByText("演示专题（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("2026-11-30 09:00")).toBeInTheDocument()
  })
})

describe("F-40b 只读查看整数显示", () => {
  it("工程施工进展情况查看时劳动力数量 3 显示 3、0 显示 0", async () => {
    const user = userEvent.setup()
    const harness = createApi([
      makeRow({
        id: "r-progress",
        subType: "progress",
        summary: "演示施工进度记录（测试）",
        content: {
          constructionPart: "3# 楼 5 层（测试）",
          workName: "钢筋绑扎（测试）",
          progressDescription: "完成 60%（测试）",
          labor: [
            { type: "木工（测试）", count: 3 },
            { type: "普工（测试）", count: 0 },
          ],
          machines: [],
        },
      }),
    ])
    await renderPage(READONLY_PERMISSIONS, harness)

    await user.click(screen.getByRole("tab", { name: "工程施工进展情况" }))
    const summary = await screen.findByText("演示施工进度记录（测试）")
    const row = summary.closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(within(row as HTMLElement).getByRole("button", { name: "查看" }))

    const dialog = await screen.findByRole("dialog", { name: "查看记录" })
    const laborTable = within(dialog).getByRole("table", { name: "管理人员及劳动力" })
    const laborRows = within(laborTable).getAllByRole("row")
    expect(within(laborRows[1] as HTMLElement).getByRole("cell", { name: "3" })).toBeInTheDocument()
    expect(within(laborRows[2] as HTMLElement).getByRole("cell", { name: "0" })).toBeInTheDocument()
  })

  it("顶层 integer 字段只读显示数字，0 不显示为 —", () => {
    const subType: RecordSubTypeDef = {
      code: "demo_integer",
      label: "整数字段演示（测试）",
      fields: [
        {
          id: "meetingCount",
          label: "会议期数",
          type: "integer",
          required: true,
          min: 0,
        },
      ],
    }

    render(
      <RecordContentView subType={subType} content={{ meetingCount: 0 }} recordDate="2026-03-01" />,
    )
    expect(screen.getByText("会议期数").closest("div")?.querySelector("dd")).toHaveTextContent("0")
    expect(screen.queryByText("—")).not.toBeInTheDocument()
  })
})

describe("formatDateTime 固定上海时区", () => {
  it("UTC 2026-11-29T16:30:00Z 显示为上海时间 2026-11-30 00:30", () => {
    expect(formatDateTime("2026-11-29T16:30:00Z")).toBe("2026-11-30 00:30")
  })
})

describe("DailyRecordsPage 导航、空状态与错误状态", () => {
  it("监理周报、监理月报链接地址正确；期报链接可用，12 个分组全部可用", async () => {
    await renderPage(READONLY_PERMISSIONS, createApi([]))

    expect(screen.queryByRole("button", { name: "现场影像" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "安全验证" })).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "监理周报" })).toHaveAttribute(
      "href",
      "/projects/demo-pid-001/records/weekly",
    )
    expect(screen.getByRole("link", { name: "监理月报" })).toHaveAttribute(
      "href",
      "/projects/demo-pid-001/records/monthly",
    )
    expect(screen.getByRole("link", { name: "监理期报" })).toHaveAttribute(
      "href",
      "/projects/demo-pid-001/records/periodic",
    )

    await userEvent.setup().click(screen.getByRole("button", { name: "选择记录分组" }))
    expect(screen.getByRole("tab", { name: "报验记录" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "见证取样和平行检验" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "工程款支付及索赔" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "工程单据" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "其他/工作记录及总结" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "审查审核" })).toBeEnabled()
    expect(screen.getByRole("tab", { name: "检查" })).toBeEnabled()
    fireEvent.click(screen.getByRole("tab", { name: "巡视检查" }))
    expect(screen.getByRole("tab", { name: "危大巡视" })).toBeEnabled()

    await userEvent.setup().click(screen.getByRole("button", { name: "选择记录分组" }))
    fireEvent.click(screen.getByRole("tab", { name: "审查审核" }))
    expect(screen.getByRole("tab", { name: "施工人员管理" })).toBeEnabled()

    await userEvent.setup().click(screen.getByRole("button", { name: "选择记录分组" }))
    const allGroups = [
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
    ]
    for (const label of allGroups) {
      expect(screen.getByRole("tab", { name: label })).toBeEnabled()
    }
  })

  it("空状态显示当前子类型的空提示", async () => {
    await renderPage(READONLY_PERMISSIONS, createApi([]))
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("还没有施工环境情况记录")
    })
  })

  it("列表请求失败时显示错误状态与重试按钮", async () => {
    const list = vi.fn().mockResolvedValue({
      ok: false,
      error: { message: "网络不可用（测试）" },
    })
    const harness: ApiHarness = {
      api: {
        list,
        create: vi.fn().mockResolvedValue({ ok: false, error: { message: "未实现" } }),
        update: vi.fn().mockResolvedValue({ ok: false, error: { message: "未实现" } }),
        batchDelete: vi.fn().mockResolvedValue({ ok: false, error: { message: "未实现" } }),
      },
      list,
      create: vi.fn(),
      update: vi.fn(),
      batchDelete: vi.fn(),
    }
    await renderPage(READONLY_PERMISSIONS, harness)
    expect(await screen.findByText("网络不可用（测试）")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument()
  })
})
