import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import {
  RECORD_TAIL_FILE_MAX_COUNT,
  RecordTailUploadsSection,
  createEmptyRecordTailDraft,
  recordTailDraftFromRecord,
  validateRecordTailDraft,
} from "./record-tail-uploads"
import type { DailyRecordItem, DailyRecordsApi, NoticeContactFormImage } from "./types"

const PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

function attachment(id: string, fileName: string): NoticeContactFormImage {
  return { id, fileName, sizeBytes: 12, createdAt: "2026-03-01T02:00:00.000Z" }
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
  readonly download: ReturnType<typeof vi.fn>
  readonly preview: ReturnType<typeof vi.fn>
}

function createHarness(items: DailyRecordItem[], detail?: DailyRecordItem): ApiHarness {
  let sequence = 0
  const upload = vi.fn(async (_projectId: string, _slot: string, file: File) => {
    sequence += 1
    return { ok: true as const, data: attachment(`att-${sequence}`, file.name) }
  })
  const remove = vi.fn(async () => ({ ok: true as const, data: null }))
  const download = vi.fn(async () => ({
    ok: true as const,
    blob: new Blob(["演示文件（测试）"], { type: "application/pdf" }),
  }))
  const preview = vi.fn(async () => ({
    ok: true as const,
    blob: new Blob(["演示图片（测试）"], { type: "image/jpeg" }),
  }))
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
      uploadRecordTailAttachment: upload,
      deleteRecordAttachment: remove,
      downloadRecordAttachment: download,
      previewRecordAttachment: preview,
    },
    create,
    update,
    upload,
    remove,
    download,
    preview,
  }
}

function installObjectUrlStubs(): void {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:演示附件（测试）"),
  })
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() })
}

async function renderPage(harness: ApiHarness) {
  render(
    <DailyRecordsPage
      projectId="demo-pid-001"
      permissions={PERMISSIONS}
      api={harness.api}
      projectName="演示项目-甲（测试）"
    />,
  )
}

async function openAddDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "添加记录" }))
  return screen.findByRole("dialog", { name: "添加记录" })
}

async function openAdd(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await openAddDialog(user)
  fireEvent.change(screen.getByLabelText(/填写日期/u), { target: { value: "2026-03-10" } })
  return dialog
}

function fileOf(name: string, type = "application/pdf"): File {
  return new File(["演示（测试）"], name, { type })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("F-65 公共尾部：上传文件 / 上传图片 / 水印内容", () => {
  it("施工情况、巡视检查、旁站、会议情况四个分组的子表单都出现三项", async () => {
    const user = userEvent.setup()
    const cases = [
      { group: "施工情况", subType: "施工环境情况" },
      { group: "巡视检查", subType: "质量巡视" },
      { group: "旁站", subType: "质量旁站" },
      { group: "会议情况", subType: "第一次工地会议" },
    ] as const
    await renderPage(createHarness([]))
    for (const item of cases) {
      await user.click(screen.getByRole("tab", { name: item.group }))
      await user.click(await screen.findByRole("tab", { name: item.subType }))
      const dialog = await openAddDialog(user)
      expect(within(dialog).getByLabelText("上传文件：")).toBeInTheDocument()
      expect(within(dialog).getByLabelText("上传图片：")).toBeInTheDocument()
      expect(within(dialog).getByLabelText("水印内容：")).toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: "取消" }))
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "添加记录" })).not.toBeInTheDocument()
      })
    }
  })

  it("选择文件与图片后立即上传暂存，保存时提交 id 与水印", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const harness = createHarness([])
    await renderPage(harness)
    const dialog = await openAdd(user)

    const fileInput = within(dialog).getByLabelText("上传文件：")
    const fileA = fileOf("演示文件甲（测试）.pdf")
    const fileB = fileOf("演示文件乙（测试）.pdf")
    await user.upload(fileInput, [fileA, fileB])
    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledWith("demo-pid-001", "record_file", fileA)
    })
    expect(harness.upload).toHaveBeenCalledWith("demo-pid-001", "record_file", fileB)
    expect(await within(dialog).findByText("演示文件甲（测试）.pdf")).toBeInTheDocument()

    const imageInput = within(dialog).getByLabelText("上传图片：")
    const images = [
      fileOf("演示图片甲（测试）.jpg", "image/jpeg"),
      fileOf("演示图片乙（测试）.jpg", "image/jpeg"),
      fileOf("演示图片丙（测试）.jpg", "image/jpeg"),
    ]
    await user.upload(imageInput, images)
    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledWith("demo-pid-001", "record_image", images[0])
    })
    await within(dialog).findByText("演示图片甲（测试）.jpg")

    fireEvent.change(within(dialog).getByLabelText("水印内容："), {
      target: { value: "演示水印（测试）" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        fileIds: ["att-1", "att-2"],
        imageIds: ["att-3", "att-4", "att-5"],
        watermark: "演示水印（测试）",
      }),
    )
  })

  it("弹窗取消删除本次上传的暂存文件与图片", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const harness = createHarness([])
    await renderPage(harness)
    const dialog = await openAddDialog(user)
    await user.upload(within(dialog).getByLabelText("上传文件："), fileOf("演示文件（测试）.pdf"))
    await within(dialog).findByText("演示文件（测试）.pdf")
    await user.upload(
      within(dialog).getByLabelText("上传图片："),
      fileOf("演示图片（测试）.jpg", "image/jpeg"),
    )
    await within(dialog).findByText("演示图片（测试）.jpg")

    await user.click(within(dialog).getByRole("button", { name: "取消" }))
    const discard = await screen.findByRole("dialog", { name: "放弃未保存的修改？" })
    await user.click(within(discard).getByRole("button", { name: "放弃修改" }))
    await waitFor(() => {
      expect(harness.remove).toHaveBeenCalledWith("demo-pid-001", "att-1")
      expect(harness.remove).toHaveBeenCalledWith("demo-pid-001", "att-2")
    })
  })

  it("上传文件满 3 个、图片满 9 张时按钮禁用并提示；水印 101 字校验不通过", async () => {
    const files = Array.from({ length: RECORD_TAIL_FILE_MAX_COUNT }, (_, index) =>
      attachment(`file-${index}`, `演示文件${index}（测试）.pdf`))
    const images = Array.from({ length: 9 }, (_, index) =>
      attachment(`image-${index}`, `演示图片${index}（测试）.jpg`))
    render(
      <RecordTailUploadsSection
        draft={{ files: files.map((item) => ({ ...item, staged: false })), images: images.map((item) => ({ ...item, staged: false })), watermark: "" }}
        onChange={() => undefined}
        disabled={false}
        api={{
          uploadFile: vi.fn(),
          uploadImage: vi.fn(),
          remove: vi.fn(),
        }}
      />,
    )
    expect(screen.getByText("最多 3 个")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "上传文件" })).toBeDisabled()
    expect(screen.getByText("最多 9 张")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "添加图片" })).toBeDisabled()

    const draft = recordTailDraftFromRecord({ watermark: "演".repeat(101) })
    expect(validateRecordTailDraft(draft)).toBe("水印内容最多 100 个字")
    expect(validateRecordTailDraft(createEmptyRecordTailDraft())).toBeNull()
  })

  it("查看详情显示文件名、缩略图与水印，可下载与预览", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const detail = makeRow({
      files: [attachment("att-file", "演示文件（测试）.pdf")],
      images: [attachment("att-image", "演示图片（测试）.jpg")],
      watermark: "演示水印（测试）",
    })
    const harness = createHarness([makeRow({ id: detail.id })], detail)
    await renderPage(harness)
    await screen.findByText("天气良好（测试）")
    await user.click(screen.getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看记录" })
    expect(within(dialog).getByText("上传文件：")).toBeInTheDocument()
    expect(within(dialog).getByText("上传图片：")).toBeInTheDocument()
    expect(within(dialog).getByText("水印内容：")).toBeInTheDocument()
    expect(await within(dialog).findByText("演示文件（测试）.pdf")).toBeInTheDocument()
    expect(within(dialog).getByText("演示水印（测试）")).toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "下载 演示文件（测试）.pdf" }))
    await waitFor(() => {
      expect(harness.download).toHaveBeenCalledWith("demo-pid-001", "att-file")
    })
    await user.click(within(dialog).getByRole("button", { name: "预览 演示文件（测试）.pdf" }))
    await waitFor(() => {
      expect(harness.preview).toHaveBeenCalledWith("demo-pid-001", "att-file")
    })
  })
})