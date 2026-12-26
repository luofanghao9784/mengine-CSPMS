import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import type {
  DailyRecordItem,
  DailyRecordsApi,
  NoticeContactFormRecord,
} from "./types"

const PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

const NOTICE: NoticeContactFormRecord = {
  id: "form-notice",
  approvalStatus: "pending",
  processingTime: "2026-03-06",
  recipient: "演示施工单位（测试）",
  cc: "演示建设单位（测试）",
  reason: "演示通知事由（测试）",
  content: "演示通知内容（测试）",
  archive: true,
  isQuality: true,
  isSafety: false,
}

const CONTACT: NoticeContactFormRecord = {
  id: "form-contact",
  approvalStatus: "pending",
  processingTime: "2026-03-05",
  recipient: "演示建设单位（测试）",
  cc: null,
  reason: "演示联系事由（测试）",
  content: "演示联系内容（测试）",
  archive: false,
  isQuality: false,
  isSafety: true,
}

function makeRow(overrides: Partial<DailyRecordItem> = {}): DailyRecordItem {
  return {
    id: "r-1",
    groupCode: "construction",
    subType: "environment",
    recordDate: "2026-03-01",
    projectName: "演示项目-甲（测试）",
    content: { weatherOk: true },
    summary: "天气良好（测试）",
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
  readonly get: ReturnType<typeof vi.fn>
  readonly create: ReturnType<typeof vi.fn>
  readonly update: ReturnType<typeof vi.fn>
  readonly unitOptions: ReturnType<typeof vi.fn>
}

function createApi(items: DailyRecordItem[], detail?: DailyRecordItem): ApiHarness {
  const list = vi.fn().mockResolvedValue({
    ok: true,
    data: { items, total: items.length, page: 1, pageSize: 10 },
  })
  const get = vi.fn().mockResolvedValue({ ok: true, data: detail ?? items[0] ?? makeRow() })
  const create = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  const update = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  const unitOptions = vi.fn().mockResolvedValue({
    ok: true,
    data: ["演示建设单位（测试）", "演示施工单位（测试）"],
  })
  return {
    api: {
      list,
      get,
      create,
      update,
      batchDelete: vi.fn().mockResolvedValue({ ok: true, data: null }),
      unitOptions,
    },
    list,
    get,
    create,
    update,
    unitOptions,
  }
}

async function openAdd(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "添加记录" }))
  fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-03-10" } })
  await screen.findByRole("dialog", { name: "添加记录" })
}

function region(name: string): HTMLElement {
  return screen.getByRole("region", { name })
}

describe("F-56 工作联系单 / 通知单表单", () => {
  it("默认「否」收起；选「是」展开立达字段，预览按 tyDanJu 排版", async () => {
    const user = userEvent.setup()
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createApi([]).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await openAdd(user)
    const contact = region("工作联系单")

    expect(within(contact).getByText("是否生成工作联系单:")).toBeInTheDocument()
    expect(within(contact).queryByLabelText("处理时间")).not.toBeInTheDocument()
    expect(within(contact).getByRole("switch", { name: "是否生成工作联系单:" })).toHaveAttribute("aria-checked", "false")

    await user.click(within(contact).getByRole("switch", { name: "是否生成工作联系单:" }))
    fireEvent.change(within(contact).getByLabelText("处理时间"), { target: { value: "2026-03-05" } })
    fireEvent.change(within(contact).getByLabelText("发文对象"), { target: { value: CONTACT.recipient } })
    fireEvent.change(within(contact).getByLabelText("抄送单位"), { target: { value: "演示抄送单位（测试）" } })
    fireEvent.change(within(contact).getByLabelText("事由"), { target: { value: CONTACT.reason } })
    fireEvent.change(within(contact).getByLabelText("内容"), { target: { value: CONTACT.content } })
    await user.click(within(contact).getByRole("checkbox", { name: "安全" }))
    expect(within(contact).getByText("上传图片：")).toBeInTheDocument()

    await user.click(within(contact).getByRole("button", { name: "预览" }))
    const dialog = await screen.findByRole("dialog", { name: "预览" })
    expect(within(dialog).getByRole("heading", { name: "监理联系单" })).toBeInTheDocument()
    expect(within(dialog).getByText("工程名称：演示项目-甲（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("致:演示建设单位（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("抄送:演示抄送单位（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("事由:演示联系事由（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("内容:演示联系内容（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("项目监理机构(盖章)")).toBeInTheDocument()
    expect(within(dialog).getByText("总/专业监理工程师(签字):")).toBeInTheDocument()
    expect(within(dialog).getByText("2026-03-05")).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "关闭" }))
  })

  it("选「是」但缺处理时间或事由时阻止保存，前后端一致", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={harness.api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await openAdd(user)
    await user.click(within(region("通知单")).getByRole("switch", { name: "是否生成通知单:" }))
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("通知单：请选择合法的处理时间")
    expect(harness.create).not.toHaveBeenCalled()

    fireEvent.change(within(region("通知单")).getByLabelText("处理时间"), {
      target: { value: "2026-03-06" },
    })
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("通知单：请填写事由")
    expect(harness.create).not.toHaveBeenCalled()
  })

  it("同时生成联系单和通知单时把两个对象一起提交，归档与质量/安全按勾选写入", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={harness.api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await openAdd(user)

    const notice = region("通知单")
    await user.click(within(notice).getByRole("switch", { name: "是否生成通知单:" }))
    fireEvent.change(within(notice).getByLabelText("处理时间"), { target: { value: NOTICE.processingTime } })
    fireEvent.change(within(notice).getByLabelText("发文对象"), { target: { value: NOTICE.recipient } })
    fireEvent.change(within(notice).getByLabelText("抄送单位"), { target: { value: NOTICE.cc } })
    fireEvent.change(within(notice).getByLabelText("事由"), { target: { value: NOTICE.reason } })
    fireEvent.change(within(notice).getByLabelText("内容"), { target: { value: NOTICE.content } })
    await user.click(within(notice).getByRole("switch", { name: "是否归档" }))
    await user.click(within(notice).getByRole("checkbox", { name: "质量" }))

    const contact = region("工作联系单")
    await user.click(within(contact).getByRole("switch", { name: "是否生成工作联系单:" }))
    fireEvent.change(within(contact).getByLabelText("处理时间"), { target: { value: CONTACT.processingTime } })
    fireEvent.change(within(contact).getByLabelText("事由"), { target: { value: CONTACT.reason } })
    await user.click(within(contact).getByRole("checkbox", { name: "安全" }))

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        action: "submit",
        notice: expect.objectContaining({
          processingTime: NOTICE.processingTime,
          reason: NOTICE.reason,
          content: NOTICE.content,
          archive: true,
          isQuality: true,
          isSafety: false,
        }),
        contactForm: expect.objectContaining({
          processingTime: CONTACT.processingTime,
          reason: CONTACT.reason,
          content: null,
          archive: false,
          isQuality: false,
          isSafety: true,
        }),
      }),
    )
    expect(harness.update).not.toHaveBeenCalled()
  })
})

describe("F-56 记录只读详情与编辑回显", () => {
  it("有单据时显示两个小节与预览按钮；预览标题随 kind 变化", async () => {
    const user = userEvent.setup()
    const row = makeRow({ status: "submitted", contactForm: CONTACT, notice: NOTICE })
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createApi([row], row).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await waitFor(() => {
      expect(screen.getByText("天气良好（测试）")).toBeInTheDocument()
    })
    await user.click(openActions().getByRole("button", { name: "查看" }))

    const notice = await screen.findByRole("region", { name: "通知单" })
    expect(within(notice).getByText("演示通知事由（测试）")).toBeInTheDocument()
    expect(within(notice).getByText("质量")).toBeInTheDocument()
    const contact = screen.getByRole("region", { name: "工作联系单" })
    expect(within(contact).getByText("演示联系事由（测试）")).toBeInTheDocument()

    await user.click(within(notice).getByRole("button", { name: "预览" }))
    const dialog = await screen.findByRole("dialog", { name: "预览" })
    expect(within(dialog).getByRole("heading", { name: "监理通知单" })).toBeInTheDocument()
    expect(within(dialog).getByText("致:演示施工单位（测试）")).toBeInTheDocument()
  })

  it("没有单据的旧记录不显示该区块", async () => {
    const user = userEvent.setup()
    const row = makeRow({ status: "submitted" })
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createApi([row], row).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await waitFor(() => {
      expect(screen.getByText("天气良好（测试）")).toBeInTheDocument()
    })
    await user.click(openActions().getByRole("button", { name: "查看" }))
    expect(await screen.findByRole("dialog", { name: "查看记录" })).toBeInTheDocument()
    expect(screen.queryByRole("region", { name: "工作联系单" })).not.toBeInTheDocument()
    expect(screen.queryByRole("region", { name: "通知单" })).not.toBeInTheDocument()
  })

  it("编辑时按详情回显单据，保存把更新后的对象一起提交", async () => {
    const user = userEvent.setup()
    const row = makeRow({ contactForm: CONTACT, notice: NOTICE })
    const harness = createApi([row], row)
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={harness.api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await waitFor(() => {
      expect(screen.getByText("天气良好（测试）")).toBeInTheDocument()
    })
    expect(harness.get).not.toHaveBeenCalled()
    await user.click(openActions().getByRole("button", { name: "编辑" }))
    await screen.findByRole("dialog", { name: "编辑记录" })
    await waitFor(() => {
      expect(harness.get).toHaveBeenCalledWith("demo-pid-001", "r-1")
    })

    const notice = region("通知单")
    expect(within(notice).getByRole("switch", { name: "是否生成通知单:" })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    expect(within(notice).getByLabelText("处理时间")).toHaveValue(NOTICE.processingTime)
    expect(within(notice).getByLabelText("事由")).toHaveValue(NOTICE.reason)

    fireEvent.change(within(notice).getByLabelText("事由"), { target: { value: "演示修改后的事由（测试）" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    expect(harness.update).toHaveBeenLastCalledWith(
      "demo-pid-001",
      "r-1",
      expect.objectContaining({
        notice: expect.objectContaining({ reason: "演示修改后的事由（测试）" }),
        contactForm: expect.objectContaining({ reason: CONTACT.reason }),
      }),
    )
  })

  it("已审批的通知单在表单里只读并标「已审批」，再保存记录时不提交 notice", async () => {
    const user = userEvent.setup()
    const approvedNotice: NoticeContactFormRecord = {
      ...NOTICE,
      approvalStatus: "approved",
      reason: "演示已审批通知事由（测试）",
    }
    const row = makeRow({ contactForm: CONTACT, notice: approvedNotice })
    const harness = createApi([row], row)
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={harness.api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await waitFor(() => {
      expect(screen.getByText("天气良好（测试）")).toBeInTheDocument()
    })
    await user.click(openActions().getByRole("button", { name: "编辑" }))
    await screen.findByRole("dialog", { name: "编辑记录" })

    const notice = region("通知单")
    expect(within(notice).getByText("已审批")).toBeInTheDocument()
    expect(within(notice).getByRole("switch", { name: "是否生成通知单:" })).toHaveAttribute(
      "aria-disabled",
      "true",
    )
    expect(within(notice).getByLabelText("处理时间")).toBeDisabled()
    expect(within(notice).getByLabelText("事由")).toBeDisabled()
    expect(within(notice).getByLabelText("事由")).toHaveValue("演示已审批通知事由（测试）")
    expect(within(notice).queryByRole("button", { name: "预览" })).toBeInTheDocument()

    const contact = region("工作联系单")
    expect(within(contact).queryByText("已审批")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    const payload = harness.update.mock.calls[0]?.[2] as {
      notice?: unknown
      contactForm?: { reason: string } | null
    }
    expect(payload.notice).toBeUndefined()
    expect(payload.contactForm).toMatchObject({ reason: CONTACT.reason })
  })
})