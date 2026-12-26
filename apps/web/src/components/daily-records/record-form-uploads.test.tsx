import { openActions } from "@/test/open-actions"
/**
 * F-71 分部/单位工程验收「表单专用上传」前端用例。
 *
 * 覆盖验收表 16：按顺序显示 5/7 个上传框且不显示公共尾部「上传文件」；
 * 满 3 个禁用并提示；只读详情显示文件与「已归档」；巡视检查不显示专用上传区。
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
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

const DIVISION_LABELS = [
  "质量评估报告、验收方案：",
  "验收报验资料：",
  "主管部门验收记录单：",
  "会议纪要：",
  "整改回复：",
]

const UNIT_LABELS = [
  "工程质量评估报告：",
  "验收方案：",
  "验收报验资料：",
  "主管部门验收记录单：",
  "会议纪要：",
  "整改回复：",
  "备案表：",
]

const DIVISION_CONTENT = {
  workName: "演示分部工程（测试）",
  part: "演示验收部位（测试）",
  applicantUnit: "演示申请单位（测试）",
  acceptors: "测试-验收人（演示）",
  acceptedAt: "2026-04-03T10:00",
  result: "pass",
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
      uploadRecordTailAttachment: vi.fn(),
      uploadRecordFormUploadAttachment: upload,
      deleteRecordAttachment: vi.fn(async () => ({ ok: true as const, data: null })),
      previewRecordAttachment: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob(["演示文件（测试）"], { type: "application/pdf" }),
      })),
      downloadRecordAttachment: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob(["演示文件（测试）"], { type: "application/pdf" }),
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

function formUploadSection(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("group", { name: "表单专用上传" })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("F-71 分部/单位工程验收表单专用上传", () => {
  it("验收1：分部工程验收按顺序显示 5 个上传框，不显示尾部「上传文件」", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openAdd(user, "验收情况", "分部工程验收")
    const section = formUploadSection(dialog)
    expect(
      Array.from(section.querySelectorAll("label")).map((label) => label.textContent),
    ).toEqual(DIVISION_LABELS)
    expect(within(section).getAllByRole("button", { name: "上传文件" })).toHaveLength(5)
    expect(within(dialog).queryByLabelText("上传文件：")).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText("上传图片")).toHaveAttribute("accept", "image/jpeg,image/png")
    expect(within(dialog).queryByLabelText("水印内容")).not.toBeInTheDocument()
  })

  it("验收2：单位工程验收按顺序显示 7 个上传框，不显示尾部「上传文件」", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openAdd(user, "验收情况", "单位工程验收")
    const section = formUploadSection(dialog)
    expect(
      Array.from(section.querySelectorAll("label")).map((label) => label.textContent),
    ).toEqual(UNIT_LABELS)
    expect(within(section).getAllByRole("button", { name: "上传文件" })).toHaveLength(7)
    expect(within(dialog).queryByLabelText("上传文件：")).not.toBeInTheDocument()
  })

  it("验收3：单个字段满 3 个后禁用上传按钮并提示，保存提交该字段 id 列表", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const harness = createHarness([])
    await renderPage(harness)
    const dialog = await openAdd(user, "验收情况", "分部工程验收")
    const section = formUploadSection(dialog)
    const meetingInput = within(section).getByLabelText("会议纪要：")
    const files = ["甲", "乙", "丙"].map(
      (name) => new File(["演示（测试）"], `演示会议${name}（测试）.pdf`, { type: "application/pdf" }),
    )
    await user.upload(meetingInput, files)
    await within(section).findByText("演示会议丙（测试）.pdf")
    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledWith("demo-pid-001", "form_file", files[0])
    })
    const buttons = within(section).getAllByRole("button", { name: "上传文件" })
    expect(buttons[3]).toBeDisabled()
    expect(buttons[0]).toBeEnabled()
    expect(within(section).getByText("最多 3 个")).toBeInTheDocument()

    fireEvent.change(within(dialog).getByLabelText(/填写日期/u), {
      target: { value: "2026-04-03" },
    })
    fireEvent.change(within(dialog).getByLabelText("验收工作名称"), {
      target: { value: DIVISION_CONTENT.workName },
    })
    fireEvent.change(within(dialog).getByLabelText("验收部位"), {
      target: { value: DIVISION_CONTENT.part },
    })
    fireEvent.change(within(dialog).getByLabelText("报验单位"), {
      target: { value: DIVISION_CONTENT.applicantUnit },
    })
    fireEvent.change(within(dialog).getByLabelText("验收人员"), {
      target: { value: DIVISION_CONTENT.acceptors },
    })
    fireEvent.change(within(dialog).getByLabelText(/验收时间/u), {
      target: { value: "2026-04-03T10:00" },
    })
    const group = within(dialog).getByRole("radiogroup", { name: "验收结果" })
    await user.click(within(group).getByRole("radio", { name: "通过" }))
    await user.click(within(dialog).getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    const payload = harness.create.mock.calls[0]?.[1] as {
      readonly formUploads: Record<string, readonly string[]>
    }
    expect(payload.formUploads["meeting_minutes"]).toEqual([
      "form_file-1",
      "form_file-2",
      "form_file-3",
    ])
    expect(payload.formUploads["inspection_report"]).toEqual([])
  })

  it("验收4：只读详情显示文件与「已归档」，可下载", async () => {
    installObjectUrlStubs()
    const user = userEvent.setup()
    const detail = makeRow({
      id: "r-division",
      groupCode: "acceptance",
      subType: "division",
      content: DIVISION_CONTENT,
      formUploads: {
        meeting_minutes: [
          {
            ...attachment("att-meeting", "演示会议纪要（测试）.pdf"),
            archiveFolderName: "编制类 / 分部工程验收资料 / 验收会议纪要",
          },
        ],
      },
    })
    const harness = createHarness([detail], detail)
    await renderPage(harness)
    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "验收情况" }))
    await user.click(await screen.findByRole("tab", { name: "分部工程验收" }))
    await screen.findByRole("button", { name: "更多操作" })
    await user.click(openActions().getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看记录" })
    expect(within(dialog).getByRole("region", { name: "表单专用上传" })).toBeInTheDocument()
    expect(within(dialog).getByText("会议纪要：")).toBeInTheDocument()
    expect(await within(dialog).findByText("演示会议纪要（测试）.pdf")).toBeInTheDocument()
    expect(
      within(dialog).getByText("已归档：编制类 / 分部工程验收资料 / 验收会议纪要"),
    ).toBeInTheDocument()
    await user.click(openActions(within(dialog)).getByRole("button", { name: "下载 演示会议纪要（测试）.pdf" }))
    await waitFor(() => {
      expect(harness.api.downloadRecordAttachment).toHaveBeenCalledWith(
        "demo-pid-001",
        "att-meeting",
      )
    })
  })

  it("验收5：巡视检查不显示专用上传区", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openAdd(user, "巡视检查", "质量巡视")
    expect(within(dialog).queryByRole("group", { name: "表单专用上传" })).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText("上传附件")).toHaveAttribute("accept", ".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg,.png")
  })
})
