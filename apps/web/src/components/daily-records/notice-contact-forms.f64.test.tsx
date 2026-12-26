import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import type {
  DailyRecordItem,
  DailyRecordsApi,
  NoticeContactFormImage,
  NoticeContactFormRecord,
} from "./types"

const PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

function image(id: string, fileName = `演示图片-${id}（测试）.png`): NoticeContactFormImage {
  return { id, fileName, sizeBytes: 12, createdAt: "2026-03-01T02:00:00.000Z" }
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
  images: [image("img-existing", "演示已保存图片（测试）.png")],
}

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
  images: [],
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
  readonly create: ReturnType<typeof vi.fn>
  readonly update: ReturnType<typeof vi.fn>
  readonly upload: ReturnType<typeof vi.fn>
  readonly remove: ReturnType<typeof vi.fn>
}

function createHarness(items: DailyRecordItem[], detail?: DailyRecordItem): ApiHarness {
  let sequence = 0
  const upload = vi.fn(async (
    _projectId: string,
    _kind: string,
    file: File,
  ) => {
    sequence += 1
    return {
      ok: true as const,
      data: image(`img-new-${sequence}`, file.name),
    }
  })
  const remove = vi.fn(async () => ({ ok: true as const, data: null }))
  const create = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  const update = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  return {
    api: {
      list: vi.fn().mockResolvedValue({
        ok: true,
        data: { items, total: items.length, page: 1, pageSize: 10 },
      }),
      get: vi.fn().mockResolvedValue({ ok: true, data: detail ?? items[0] ?? makeRow() }),
      create,
      update,
      batchDelete: vi.fn().mockResolvedValue({ ok: true, data: null }),
      unitOptions: vi.fn().mockResolvedValue({ ok: true, data: [] }),
      uploadRecordAttachment: upload,
      deleteRecordAttachment: remove,
      previewRecordAttachment: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob(["演示（测试）"], { type: "image/png" }),
      })),
    },
    create,
    update,
    upload,
    remove,
  }
}

function installObjectUrlStubs() {
  const createObjectURL = vi.fn(() => "blob:演示图片（测试）")
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL })
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() })
  return createObjectURL
}

async function openAdd(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "添加记录" }))
  fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-03-10" } })
  await screen.findByRole("dialog", { name: "添加记录" })
}

async function enableContactForm(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const contact = screen.getByRole("region", { name: "工作联系单" })
  await user.click(within(contact).getByRole("switch", { name: "是否生成工作联系单:" }))
  fireEvent.change(within(contact).getByLabelText("处理时间"), { target: { value: "2026-03-05" } })
  fireEvent.change(within(contact).getByLabelText("事由"), { target: { value: "演示联系事由（测试）" } })
  return contact
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("F-64 单据图片卡片墙", () => {
  it("选择图片后立即上传暂存，保存把 imageIds 随单据提交", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const harness = createHarness([])
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={harness.api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await openAdd(user)
    const contact = await enableContactForm(user)
    const input = within(contact).getByLabelText("上传图片：")
    const file = new File(["演示（测试）"], "演示新增图片（测试）.png", { type: "image/png" })
    await user.upload(input, file)

    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledWith("demo-pid-001", "contact_form", file)
    })
    expect(await within(contact).findByText("演示新增图片（测试）.png")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        contactForm: expect.objectContaining({ imageIds: ["img-new-1"] }),
      }),
    )
  })

  it("移除本次上传的暂存图片会调用删除接口并从卡片墙移除", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const harness = createHarness([])
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={harness.api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await openAdd(user)
    const contact = await enableContactForm(user)
    await user.upload(
      within(contact).getByLabelText("上传图片："),
      new File(["演示（测试）"], "演示新增图片（测试）.png", { type: "image/png" }),
    )
    await within(contact).findByText("演示新增图片（测试）.png")

    await user.click(within(contact).getByRole("button", { name: /移除 演示新增图片/u }))
    await waitFor(() => {
      expect(harness.remove).toHaveBeenCalledWith("demo-pid-001", "img-new-1")
    })
    expect(within(contact).queryByText("演示新增图片（测试）.png")).not.toBeInTheDocument()
  })

  it("弹窗取消只删除本次上传的暂存图片，已保存的图片不动", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const row = makeRow({ contactForm: CONTACT, notice: NOTICE })
    const harness = createHarness([row], row)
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
    const contact = screen.getByRole("region", { name: "工作联系单" })
    await within(contact).findByText("演示已保存图片（测试）.png")

    await user.upload(
      within(contact).getByLabelText("上传图片："),
      new File(["演示（测试）"], "演示本次上传（测试）.png", { type: "image/png" }),
    )
    await within(contact).findByText("演示本次上传（测试）.png")

    await user.click(screen.getByRole("button", { name: "取消" }))
    await user.click(await screen.findByRole("button", { name: "放弃修改" }))
    await waitFor(() => {
      expect(harness.remove).toHaveBeenCalledTimes(1)
    })
    expect(harness.remove).toHaveBeenCalledWith("demo-pid-001", "img-new-1")
  })

  it("只读详情显示缩略图，不显示「+」和移除", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const row = makeRow({ status: "submitted", contactForm: CONTACT, notice: NOTICE })
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createHarness([row], row).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await waitFor(() => {
      expect(screen.getByText("天气良好（测试）")).toBeInTheDocument()
    })
    await user.click(openActions().getByRole("button", { name: "查看" }))
    const contact = await screen.findByRole("region", { name: "工作联系单" })
    expect(await within(contact).findByText("演示已保存图片（测试）.png")).toBeInTheDocument()
    expect(within(contact).queryByRole("button", { name: "添加图片" })).not.toBeInTheDocument()
    expect(within(contact).queryByRole("button", { name: /移除/u })).not.toBeInTheDocument()
  })

  it("达到 9 张后仍可添加联系单图片", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const images = Array.from({ length: 9 }, (_, index) => image(`img-${index + 1}`))
    const row = makeRow({
      contactForm: { ...CONTACT, images },
      notice: NOTICE,
    })
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createHarness([row], row).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await waitFor(() => {
      expect(screen.getByText("天气良好（测试）")).toBeInTheDocument()
    })
    await user.click(openActions().getByRole("button", { name: "编辑" }))
    await screen.findByRole("dialog", { name: "编辑记录" })
    const contact = screen.getByRole("region", { name: "工作联系单" })
    expect(within(contact).getByRole("button", { name: "添加图片" })).toBeEnabled()
    expect(within(contact).queryByText("最多 9 张")).not.toBeInTheDocument()
  })
})