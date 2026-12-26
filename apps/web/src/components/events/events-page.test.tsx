import { openActions } from "@/test/open-actions"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { navigateTo } from "@/components/shell/shell-state"
import { EventsPage } from "./events-page"
import type { EventSourceForm, EventsApi, ProjectEventDetail, ProjectEventItem } from "./types"

const PROJECT_ID = "demo-pid-001"
const MANAGE_PERMISSIONS = new Set(["project.event.view", "project.event.manage"])
const VIEW_PERMISSIONS = new Set(["project.event.view"])

function makeFormSource(): EventSourceForm {
  return {
    kind: "notice",
    processingTime: "2026-11-27",
    recipient: "演示施工单位（测试）",
    cc: "演示建设单位（测试）",
    reason: "演示通知事由（测试）",
    content: "演示通知内容（测试）",
    archive: true,
    isQuality: false,
    isSafety: true,
  }
}

function makeEvent(overrides: Partial<ProjectEventItem> = {}): ProjectEventItem {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "通知单 2026.11.28",
    content: "演示通知事由（测试）",
    isQuality: false,
    isSafety: true,
    status: 0,
    sourceKind: "notice",
    sourceId: "22222222-2222-4222-8222-222222222222",
    draftConclusion: null,
    completedAt: null,
    createdAt: "2026-11-28T02:00:00.000Z",
    submittedAt: "2026-11-27T01:00:00.000Z",
    dueAt: "2026-11-30T02:00:00.000Z",
    projectName: "演示项目-甲（测试）",
    source: makeFormSource(),
    replyFiles: [],
    ...overrides,
  }
}

function makeDetail(overrides: Partial<ProjectEventDetail> = {}): ProjectEventDetail {
  return {
    ...makeEvent(),
    currentUserName: "测试-监理员（演示）",
    images: [],
    records: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        conclusion: "演示复查未通过（测试）",
        passed: false,
        handledByUserId: "user-inspector",
        handledByName: "测试-监理员（演示）",
        handledAt: "2026-11-29T03:00:00.000Z",
      },
    ],
    ...overrides,
  }
}

interface Harness {
  readonly api: EventsApi
  readonly list: ReturnType<typeof vi.fn>
  readonly get: ReturnType<typeof vi.fn>
  readonly updateType: ReturnType<typeof vi.fn>
  readonly handle: ReturnType<typeof vi.fn>
  readonly uploadAttachment: ReturnType<typeof vi.fn>
  readonly deleteAttachment: ReturnType<typeof vi.fn>
  readonly downloadAttachment: ReturnType<typeof vi.fn>
  readonly previewAttachment: ReturnType<typeof vi.fn>
}

function createApi(items: ProjectEventItem[], detail: ProjectEventDetail = makeDetail()): Harness {
  const list = vi.fn(async (_projectId: string, params: { page: number; pageSize: number }) => ({
    ok: true as const,
    data: { items, total: items.length, page: params.page, pageSize: params.pageSize },
  }))
  const get = vi.fn(async () => ({ ok: true as const, data: detail }))
  const updateType = vi.fn(
    async (_projectId: string, eventId: string, payload: { isQuality: boolean; isSafety: boolean }) => ({
      ok: true as const,
      data: { ...items[0]!, id: eventId, ...payload },
    }),
  )
  const handle = vi.fn(async () => ({
    ok: true as const,
    data: { id: detail.id, status: 1 as const },
  }))
  const uploadAttachment = vi.fn(
    async (
      _projectId: string,
      _eventId: string,
      kind: "reply_file" | "image",
      file: File,
    ) => ({
      ok: true as const,
      data: {
        id: kind === "reply_file" ? "file-new-1" : "image-new-1",
        kind,
        fileName: file.name,
        sizeBytes: 12,
        mimeType: kind === "reply_file" ? "application/pdf" : "image/jpeg",
        uploadedAt: "2026-11-29T04:00:00.000Z",
      },
    }),
  )
  const deleteAttachment = vi.fn(async () => ({ ok: true as const, data: null }))
  const downloadAttachment = vi.fn(async () => ({
    ok: true as const,
    blob: new Blob(["演示附件（测试）"]),
  }))
  const previewAttachment = vi.fn(async () => ({
    ok: true as const,
    blob: new Blob(["演示图片（测试）"]),
  }))
  return {
    api: {
      list: list as unknown as EventsApi["list"],
      get: get as unknown as EventsApi["get"],
      updateType: updateType as unknown as EventsApi["updateType"],
      handle: handle as unknown as EventsApi["handle"],
      uploadAttachment: uploadAttachment as unknown as EventsApi["uploadAttachment"],
      deleteAttachment: deleteAttachment as unknown as EventsApi["deleteAttachment"],
      downloadAttachment: downloadAttachment as unknown as EventsApi["downloadAttachment"],
      previewAttachment: previewAttachment as unknown as EventsApi["previewAttachment"],
    },
    list,
    get,
    updateType,
    handle,
    uploadAttachment,
    deleteAttachment,
    downloadAttachment,
    previewAttachment,
  }
}

describe("F-59 事件提醒页", () => {
  it("列表逐列显示事件名称、内容、原文件、回复文件与处理是否通过", async () => {
    const first = makeEvent()
    const second = makeEvent({
      id: "44444444-4444-4444-8444-444444444444",
      name: "联系单 2026.11.26",
      status: 1,
      isQuality: true,
      isSafety: false,
      completedAt: "2026-11-27T02:00:00.000Z",
      source: { ...makeFormSource(), kind: "contact_form", reason: "演示联系事由（测试）" },
    })
    const harness = createApi([first, second])
    render(<EventsPage projectId={PROJECT_ID} permissions={MANAGE_PERMISSIONS} api={harness.api} />)

    expect(await screen.findByText("通知单 2026.11.28")).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "事件名称" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "类别（更改即保存）" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "事件内容" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "原文件" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "回复文件" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "处理是否通过" })).toBeInTheDocument()
    expect(screen.getAllByText("—")).toHaveLength(2)
    expect(screen.getByRole("cell", { name: "未处理" })).toBeInTheDocument()
    expect(screen.getByText("已完成")).toBeInTheDocument()
    expect(screen.getAllByRole("button", { name: "查看" })).toHaveLength(2)
  })

  it("事件页内从待办切换阶段，清掉原日期并同步选中项和列表请求", async () => {
    const original = window.location.href
    const path = `/projects/${PROJECT_ID}/events`
    window.history.replaceState({}, "", path + "?filter=open&date=2026-11-28")
    try {
      const harness = createApi([makeEvent()])
      render(<EventsPage projectId={PROJECT_ID} permissions={MANAGE_PERMISSIONS} api={harness.api} />)
      await screen.findByText("通知单 2026.11.28")
      for (const [filter, label] of [["waiting", "待施工回复"], ["review", "待监理复查"]] as const) {
        act(() => navigateTo(path + "?filter=" + filter))
        expect(screen.getByRole("button", { name: label })).toHaveAttribute("aria-pressed", "true")
        expect(screen.getByLabelText("查询时间：")).toHaveValue("")
        await waitFor(() => {
          expect(harness.list).toHaveBeenLastCalledWith(
            PROJECT_ID,
            expect.objectContaining({ filter, page: 1, pageSize: 10 }),
          )
        })
        expect(harness.list.mock.calls.at(-1)?.[1]).not.toHaveProperty("date")
      }
    } finally {
      window.history.replaceState({}, "", original)
    }
  })

  it("类别勾改直接调用接口并回显；筛选与时间查询、重置参数正确", async () => {
    const user = userEvent.setup()
    const item = makeEvent()
    const harness = createApi([item])
    render(<EventsPage projectId={PROJECT_ID} permissions={MANAGE_PERMISSIONS} api={harness.api} />)

    await screen.findByText("通知单 2026.11.28")
    const quality = screen.getByRole("checkbox", { name: "通知单 2026.11.28 质量" })
    const safety = screen.getByRole("checkbox", { name: "通知单 2026.11.28 安全" })
    expect(safety).toBeChecked()
    expect(quality).not.toBeChecked()

    await user.click(quality)
    await waitFor(() => {
      expect(harness.updateType).toHaveBeenCalledWith(PROJECT_ID, item.id, {
        isQuality: true,
        isSafety: true,
      })
    })
    expect(quality).toBeChecked()

    await user.click(screen.getByRole("button", { name: "未处理" }))
    expect(screen.getByRole("button", { name: "未处理" })).toHaveAttribute("aria-pressed", "true")
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        PROJECT_ID,
        expect.objectContaining({ filter: "pending", page: 1, pageSize: 10 }),
      )
    })

    await fireEvent.change(screen.getByLabelText("查询时间："), { target: { value: "2026-11-28" } })
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        PROJECT_ID,
        expect.objectContaining({ date: "2026-11-28", filter: "pending" }),
      )
    })

    await user.click(screen.getByRole("button", { name: "重置" }))
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        PROJECT_ID,
        expect.objectContaining({ filter: "all" }),
      )
    })
    const resetCall = harness.list.mock.calls.at(-1)?.[1] as { date?: string }
    expect(resetCall.date).toBeUndefined()
    expect(screen.getByLabelText("查询时间：")).toHaveValue("")
  })

  it("查看弹窗显示详情、处理记录与原文件预览；保存「否」提交结论与 passed", async () => {
    const user = userEvent.setup()
    const harness = createApi([makeEvent()])
    render(<EventsPage projectId={PROJECT_ID} permissions={MANAGE_PERMISSIONS} api={harness.api} />)

    await screen.findByText("通知单 2026.11.28")
    await user.click(screen.getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "事件详情" })
    expect(await within(dialog).findByText("事件名称:")).toBeInTheDocument()
    expect(within(dialog).getByText("通知单 2026.11.28")).toBeInTheDocument()
    expect(within(dialog).getByText("演示通知事由（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("演示复查未通过（测试）")).toBeInTheDocument()
    expect(within(dialog).getByRole("cell", { name: "否" })).toBeInTheDocument()
    expect(within(dialog).getByLabelText("上传人员:")).toHaveValue("测试-监理员（演示）")
    expect(within(dialog).getByLabelText("上传回复文件:")).not.toBeDisabled()
    expect(within(dialog).getByLabelText("上传回复文件:")).toHaveAttribute("type", "file")
    expect(within(dialog).getByLabelText("上传图片:")).not.toBeDisabled()

    await user.click(within(dialog).getByRole("button", { name: "预览" }))
    const preview = await screen.findByRole("dialog", { name: "预览" })
    expect(within(preview).getByRole("heading", { name: "监理通知单" })).toBeInTheDocument()
    expect(within(preview).getByText("事由:演示通知事由（测试）")).toBeInTheDocument()
    await user.click(within(preview).getByRole("button", { name: "关闭" }))

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请填写复查结论")

    await user.type(within(dialog).getByLabelText("复查结论:"), "演示复查通过（测试）")
    await user.click(within(dialog).getByRole("radio", { name: "是" }))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.handle).toHaveBeenCalledWith(PROJECT_ID, "11111111-1111-4111-8111-111111111111", {
        conclusion: "演示复查通过（测试）",
        passed: true,
        draft: false,
      })
    })
  })

  it("详情把三种查看方式收进菜单，选中预览后保留事件详情和预览弹窗", async () => {
    const user = userEvent.setup()
    const detail = makeDetail({ recordId: "test-record" })
    const harness = createApi([detail], detail)
    const permissions = new Set([...VIEW_PERMISSIONS, "project.record.view", "project.approval.view"])
    render(<EventsPage projectId={PROJECT_ID} permissions={permissions} api={harness.api} />)
    await user.click(await screen.findByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "事件详情" })
    const more = await within(dialog).findByRole("button", { name: "更多操作" })
    expect(within(dialog).queryByRole("button", { name: "预览" })).not.toBeInTheDocument()
    await user.click(more)
    const menu = within(screen.getByRole("dialog", { name: "更多操作" }))
    expect(menu.getAllByRole("button").map(button => button.textContent)).toEqual(["预览", "原始记录", "审批记录"])
    await user.click(menu.getByRole("button", { name: "预览" }))
    expect(await screen.findByRole("dialog", { name: "预览" })).toBeVisible()
    expect(more).toHaveAttribute("aria-expanded", "false")
    await user.keyboard("{Escape}")
    expect(await screen.findByRole("dialog", { name: "事件详情" })).toBeVisible()
  })

  it("记录来源：原文件显示「—」，提交时间/处理时间取事件字段，详情无预览", async () => {
    const user = userEvent.setup()
    const item = makeEvent({
      name: "巡视检查（质量） 2026.11.28",
      sourceKind: "inspection_quality",
      sourceId: "55555555-5555-4555-8555-555555555555",
      source: {
        kind: "record",
        groupCode: "inspection",
        subType: "quality",
        recordDate: "2026-11-27",
      },
    })
    const harness = createApi([item], makeDetail({ ...item }))
    render(<EventsPage projectId={PROJECT_ID} permissions={VIEW_PERMISSIONS} api={harness.api} />)

    await screen.findByText("巡视检查（质量） 2026.11.28")
    const row = screen.getByRole("row", { name: /巡视检查（质量） 2026\.11\.28/ })
    expect(within(row).getAllByText("—")).toHaveLength(2)

    await user.click(screen.getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "事件详情" })
    expect(within(dialog).getByText("2026-11-27 09:00")).toBeInTheDocument()
    expect(within(dialog).getByText("2026-11-30 10:00")).toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "预览" })).not.toBeInTheDocument()
  })

  it("有管理权限也不能编辑或预览压缩包，直接显示下载", async () => {
    const item = makeEvent({
      replyFiles: [{ id: "test-zip", fileName: "测试回复.zip" }],
    })
    render(<EventsPage projectId={PROJECT_ID} permissions={MANAGE_PERMISSIONS} api={createApi([item]).api} />)

    const file = await screen.findByText("测试回复.zip")
    const actions = within(file.closest("li")!)
    expect(actions.getByRole("button", { name: "下载 测试回复.zip" })).toBeInTheDocument()
    expect(actions.queryByRole("button", { name: "更多操作" })).not.toBeInTheDocument()
  })

  it("列表回复文件列显示文件名，点击按接口下载", async () => {
    const user = userEvent.setup()
    const createObjectURL = vi.fn(() => "blob:演示-回复（测试）")
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL })
    const item = makeEvent({
      replyFiles: [{ id: "66666666-6666-4666-8666-666666666666", fileName: "演示回复（测试）.pdf" }],
    })
    const harness = createApi([item])

    render(<EventsPage projectId={PROJECT_ID} permissions={VIEW_PERMISSIONS} api={harness.api} />)
    await screen.findByText("通知单 2026.11.28")
    expect(screen.queryByText("待接入")).not.toBeInTheDocument()

    await user.click(openActions().getByRole("button", { name: "下载 演示回复（测试）.pdf" }))
    await waitFor(() => {
      expect(harness.downloadAttachment).toHaveBeenCalledWith(
        PROJECT_ID,
        item.id,
        "66666666-6666-4666-8666-666666666666",
      )
    })
    expect(createObjectURL).toHaveBeenCalled()
  })

  it("弹窗上传回复文件与图片后回显，两步确认删除附件", async () => {
    const user = userEvent.setup()
    const createObjectURL = vi.fn(() => "blob:演示-图片（测试）")
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL })
    const detail = makeDetail({
      images: [
        {
          id: "77777777-7777-4777-8777-777777777777",
          fileName: "演示图片（测试）.jpg",
          sizeBytes: 2048,
          mimeType: "image/jpeg",
          uploadedAt: "2026-11-29T03:30:00.000Z",
        },
      ],
    })
    const harness = createApi([makeEvent()], detail)

    render(<EventsPage projectId={PROJECT_ID} permissions={MANAGE_PERMISSIONS} api={harness.api} />)
    await screen.findByText("通知单 2026.11.28")
    await user.click(screen.getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "事件详情" })

    await waitFor(() => {
      expect(harness.previewAttachment).toHaveBeenCalledWith(
        PROJECT_ID,
        detail.id,
        "77777777-7777-4777-8777-777777777777",
      )
    })
    expect(await within(dialog).findByAltText("演示图片（测试）.jpg")).toBeInTheDocument()

    const replyFile = new File(["%PDF-1.4 演示（测试）"], "演示回复（测试）.pdf", {
      type: "application/pdf",
    })
    await user.upload(within(dialog).getByLabelText("上传回复文件:"), replyFile)
    await waitFor(() => {
      expect(harness.uploadAttachment).toHaveBeenCalledWith(
        PROJECT_ID,
        detail.id,
        "reply_file",
        replyFile,
      )
    })
    expect(await within(dialog).findByText("演示回复（测试）.pdf")).toBeInTheDocument()

    await user.click(
      openActions(within(dialog)).getByRole("button", { name: "删除回复文件 演示回复（测试）.pdf" }),
    )
    const confirm = await screen.findByRole("dialog", { name: "删除附件" })
    await user.click(within(confirm).getByRole("button", { name: "删除" }))
    await waitFor(() => {
      expect(harness.deleteAttachment).toHaveBeenCalledWith(PROJECT_ID, detail.id, "file-new-1")
    })
    await waitFor(() => {
      expect(within(dialog).queryByText("演示回复（测试）.pdf")).not.toBeInTheDocument()
    })
  })

  it("已完成事件不能再上传附件", async () => {
    const user = userEvent.setup()
    const item = makeEvent({ status: 1, completedAt: "2026-11-29T02:00:00.000Z" })
    const harness = createApi([item], makeDetail({ ...item }))

    render(<EventsPage projectId={PROJECT_ID} permissions={MANAGE_PERMISSIONS} api={harness.api} />)
    await screen.findByText("通知单 2026.11.28")
    await user.click(screen.getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "事件详情" })
    expect(within(dialog).getByLabelText("上传回复文件:")).toBeDisabled()
    expect(within(dialog).getByLabelText("上传图片:")).toBeDisabled()
  })

  it("只有查看权限时类别不可勾改，也没有暂存/保存；仍可查看详情与预览", async () => {
    const user = userEvent.setup()
    const harness = createApi([makeEvent()])
    render(<EventsPage projectId={PROJECT_ID} permissions={VIEW_PERMISSIONS} api={harness.api} />)

    await screen.findByText("通知单 2026.11.28")
    expect(screen.getByRole("checkbox", { name: "通知单 2026.11.28 质量" })).toHaveAttribute(
      "aria-disabled",
      "true",
    )
    expect(screen.getByRole("checkbox", { name: "通知单 2026.11.28 安全" })).toHaveAttribute(
      "aria-disabled",
      "true",
    )

    await user.click(screen.getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "事件详情" })
    expect(await within(dialog).findByText("演示复查未通过（测试）")).toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "更多操作" })).not.toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "预览" })).toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "暂存" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "保存" })).not.toBeInTheDocument()
  })
})