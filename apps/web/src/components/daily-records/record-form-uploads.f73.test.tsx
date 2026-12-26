import { openActions } from "@/test/open-actions"
/**
 * F-73 农民工专项检查、外部检查表单专用上传前端用例。
 *
 * 覆盖验收表 6 的页面部分与 9：两表新增页按顺序显示上传框（外部检查为图片卡片墙）、
 * 农民工不出现公共尾部、只读详情显示上传内容、只有外部检查记录显示「已归档」。
 */

import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import type { DailyRecordItem, DailyRecordsApi, NoticeContactFormImage } from "./types"

const PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

const EXTERNAL_LABELS = ["上传外部检查记录：", "上传检查签到表及人员照片："]
const MIGRANT_LABELS = [
  "上传农民工实名制花名册：",
  "上传实名制通道打卡记录：",
  "上传农民工现场抽查表：",
  "上传其他检查记录：",
]

const EXTERNAL_CONTENT = {
  reason: "演示外部检查事由（测试）",
  category: "quality",
  checkUnit: "演示检查单位（测试）",
  checkDate: "2026-04-01",
  record: "演示外部检查记录（测试）",
}

const MIGRANT_CONTENT = {
  inspector: "测试-检查人（演示）",
  checkDate: "2026-04-01",
  content: "演示农民工检查内容（测试）",
  replied: true,
}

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
  readonly upload: ReturnType<typeof vi.fn>
}

function createHarness(items: DailyRecordItem[], detail?: DailyRecordItem): ApiHarness {
  let sequence = 0
  const upload = vi.fn(async (_projectId: string, slot: string, file: File) => {
    sequence += 1
    return { ok: true as const, data: attachment(`${slot}-${sequence}`, file.name) }
  })
  const create = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  return {
    api: {
      list: vi.fn().mockResolvedValue({
        ok: true,
        data: { items, total: items.length, page: 1, pageSize: 10 },
      }),
      get: vi.fn().mockResolvedValue({ ok: true, data: detail ?? items[0] ?? makeRow() }),
      create,
      update: vi.fn().mockResolvedValue({ ok: true, data: detail ?? items[0] ?? makeRow() }),
      batchDelete: vi.fn().mockResolvedValue({ ok: true, data: null }),
      uploadRecordFormUploadAttachment: upload,
      deleteRecordAttachment: vi.fn(async () => ({ ok: true as const, data: null })),
      previewRecordAttachment: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob(["演示图片（测试）"], { type: "image/jpeg" }),
      })),
      downloadRecordAttachment: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob(["演示图片（测试）"], { type: "image/jpeg" }),
      })),
    },
    create,
    upload,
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

async function openAdd(
  user: ReturnType<typeof userEvent.setup>,
  group: string,
  subType: string,
) {
  await user.click(screen.getByRole("button", { name: "选择记录分组" }))
  await user.click(screen.getByRole("tab", { name: group }))
  await user.click(await screen.findByRole("tab", { name: subType }))
  await user.click(screen.getByRole("button", { name: "添加记录" }))
  return screen.findByRole("dialog", { name: "添加记录" })
}

async function openDetail(
  user: ReturnType<typeof userEvent.setup>,
  group: string,
  subType: string,
) {
  await user.click(screen.getByRole("button", { name: "选择记录分组" }))
  await user.click(screen.getByRole("tab", { name: group }))
  await user.click(await screen.findByRole("tab", { name: subType }))
  await screen.findByRole("button", { name: "更多操作" })
  await user.click(openActions().getByRole("button", { name: "查看" }))
  return screen.findByRole("dialog", { name: "查看记录" })
}

function formUploadSection(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("group", { name: "表单专用上传" })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("F-73 检查表单专用上传", () => {
  it("验收9：外部检查按顺序显示两个图片上传框（图片卡片墙），上传走 form_image", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const harness = createHarness([])
    await renderPage(harness)
    const dialog = await openAdd(user, "检查", "外部检查")
    const section = formUploadSection(dialog)
    expect(
      Array.from(section.querySelectorAll("label")).map((label) => label.textContent),
    ).toEqual(EXTERNAL_LABELS)
    expect(within(section).getAllByRole("button", { name: "添加图片" })).toHaveLength(2)
    const recordInput = within(section).getByLabelText("上传外部检查记录：")
    const signInInput = within(section).getByLabelText("上传检查签到表及人员照片：")
    expect(recordInput).toHaveAttribute("accept", "image/jpeg,image/png")
    expect(signInInput).toHaveAttribute("accept", "image/jpeg,image/png")
    // 外部检查没有公共尾部「上传文件」「上传图片」，仍保留联系单/通知单与水印。
    expect(within(dialog).queryByText("上传文件：")).not.toBeInTheDocument()
    expect(within(dialog).queryByText("上传图片：")).not.toBeInTheDocument()

    const file = new File(["演示（测试）"], "演示外部检查（测试）.jpg", { type: "image/jpeg" })
    await user.upload(recordInput, file)
    await within(section).findByText("演示外部检查（测试）.jpg")
    expect(harness.upload).toHaveBeenCalledWith("demo-pid-001", "form_image", file)
  })

  it("验收6：农民工新增页按顺序显示 4 个文件上传框，不出现公共尾部区", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openAdd(user, "检查", "农民工专项检查")
    const section = formUploadSection(dialog)
    expect(
      Array.from(section.querySelectorAll("label")).map((label) => label.textContent),
    ).toEqual(MIGRANT_LABELS)
    expect(within(section).getAllByRole("button", { name: "上传文件" })).toHaveLength(4)
    for (const label of MIGRANT_LABELS) {
      expect(within(section).getByLabelText(label)).toHaveAttribute(
        "accept",
        ".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg",
      )
    }
    expect(within(dialog).queryByText("工作联系单 / 通知单")).not.toBeInTheDocument()
    expect(within(dialog).queryByText("上传文件：")).not.toBeInTheDocument()
    expect(within(dialog).queryByText("上传图片：")).not.toBeInTheDocument()
    expect(within(dialog).queryByText("水印内容：")).not.toBeInTheDocument()
  })

  it("验收9：外部检查只读详情显示上传内容，只有记录图片显示「已归档」", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const detail = makeRow({
      id: "r-external",
      groupCode: "check",
      subType: "external",
      content: EXTERNAL_CONTENT,
      formUploads: {
        external_check_record: [
          {
            ...attachment("att-record", "演示外部检查（测试）.jpg"),
            archiveFolderName: "记录类 / 外部检查 / 外部检查记录",
          },
        ],
        sign_in_photos: [attachment("att-sign", "演示签到（测试）.png")],
      },
    })
    await renderPage(createHarness([detail], detail))
    const dialog = await openDetail(user, "检查", "外部检查")
    expect(within(dialog).getByRole("region", { name: "表单专用上传" })).toBeInTheDocument()
    expect(within(dialog).getByText("上传外部检查记录：")).toBeInTheDocument()
    expect(await within(dialog).findByText("演示外部检查（测试）.jpg")).toBeInTheDocument()
    expect(within(dialog).getByText("演示签到（测试）.png")).toBeInTheDocument()
    expect(within(dialog).getAllByText(/已归档/u)).toHaveLength(1)
    expect(within(dialog).getByText("已归档：记录类 / 外部检查 / 外部检查记录")).toBeInTheDocument()
  })

  it("验收9：农民工只读详情显示四个字段的文件，不出现「已归档」", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const detail = makeRow({
      id: "r-migrant",
      groupCode: "check",
      subType: "migrant_worker",
      content: MIGRANT_CONTENT,
      formUploads: {
        real_name_roster: [attachment("att-roster", "演示花名册（测试）.pdf")],
        attendance_record: [attachment("att-attendance", "演示打卡记录（测试）.pdf")],
        spot_check_form: [attachment("att-spot", "演示抽查表（测试）.pdf")],
        other_check_record: [attachment("att-other", "演示其他记录（测试）.pdf")],
      },
    })
    await renderPage(createHarness([detail], detail))
    const dialog = await openDetail(user, "检查", "农民工专项检查")
    for (const label of MIGRANT_LABELS) {
      expect(within(dialog).getByText(label)).toBeInTheDocument()
    }
    for (const fileName of [
      "演示花名册（测试）.pdf",
      "演示打卡记录（测试）.pdf",
      "演示抽查表（测试）.pdf",
      "演示其他记录（测试）.pdf",
    ]) {
      expect(await within(dialog).findByText(fileName)).toBeInTheDocument()
    }
    expect(within(dialog).queryByText(/已归档/u)).not.toBeInTheDocument()
  })
})