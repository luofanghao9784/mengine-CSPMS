import { openActions } from "@/test/open-actions"
/**
 * F-72 审查审核两张表（施工方案审查 6 项、人员资格审查 4 项）表单专用上传前端用例。
 *
 * 覆盖验收表 8：两张表新增页按顺序显示上传框且不显示公共尾部「上传文件」；
 * 只读详情按字段显示文件；「已归档：<目录名>」只出现在 f71/f72 两项。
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

const PERSONNEL_LABELS = [
  "上传系统花名册文件：",
  "上传原始花名册文件：",
  "人员资格报审表及报审资料：",
  "施工人员统计表：",
]

const PLAN_LABELS = [
  "施工组织设计审验记录表及报审资料：",
  "施工方案(非危大)审验记录表及报审资料：",
  "工程开工报审表及报审资料：",
  "工程复工报审表及报审资料：",
  "施工检测计划、检测方案审验记录表及报审资料：",
  "施工进度计划报审表及报审资料：",
]

const PERSONNEL_CONTENT = {
  unit: "演示劳务分包-乙（测试）",
  personnel: [{ post: "木工", name: "测试-人员甲（演示）" }],
  reviewer: "测试-审查人（演示）",
  approver: "测试-审核人（演示）",
  conclusion: "同意（测试）",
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
}

function createHarness(items: DailyRecordItem[], detail?: DailyRecordItem): ApiHarness {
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
      uploadRecordFormUploadAttachment: vi.fn(async (_projectId: string, _slot: string, file: File) => ({
        ok: true as const,
        data: attachment("att-1", file.name),
      })),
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
  }
}

async function openAdd(
  user: ReturnType<typeof userEvent.setup>,
  subType: string,
) {
  await user.click(screen.getByRole("button", { name: "选择记录分组" }))
  await user.click(screen.getByRole("tab", { name: "审查审核" }))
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

describe("F-72 审查审核表单专用上传", () => {
  it("验收8：人员资格审查按顺序显示 4 个上传框，不显示尾部「上传文件」", async () => {
    const user = userEvent.setup()
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createHarness([]).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    const dialog = await openAdd(user, "人员资格审查")
    const section = formUploadSection(dialog)
    expect(
      Array.from(section.querySelectorAll("label")).map((label) => label.textContent),
    ).toEqual(PERSONNEL_LABELS)
    expect(within(section).getAllByRole("button", { name: "上传文件" })).toHaveLength(4)
    expect(within(dialog).queryByLabelText("上传文件：")).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText("上传图片")).toHaveAttribute("accept", "image/jpeg,image/png")
    expect(within(dialog).queryByLabelText("水印内容")).not.toBeInTheDocument()
  })

  it("验收8：非危大施工方案审查按顺序显示 6 个上传框，不显示尾部「上传文件」", async () => {
    const user = userEvent.setup()
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createHarness([]).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    const dialog = await openAdd(user, "非危大施工方案审查")
    const section = formUploadSection(dialog)
    expect(
      Array.from(section.querySelectorAll("label")).map((label) => label.textContent),
    ).toEqual(PLAN_LABELS)
    expect(within(section).getAllByRole("button", { name: "上传文件" })).toHaveLength(6)
    expect(within(dialog).queryByLabelText("上传文件：")).not.toBeInTheDocument()
  })

  it("验收8：只读详情显示文件，「已归档」只出现在 f71/f72 两项", async () => {
    const user = userEvent.setup()
    const detail = makeRow({
      id: "r-personnel",
      groupCode: "review",
      subType: "personnel_qualification",
      content: PERSONNEL_CONTENT,
      summary: "演示劳务分包-乙（测试）｜进场人员 1 人",
      formUploads: {
        system_roster: [attachment("att-roster", "演示系统花名册（测试）.pdf")],
        original_roster: [attachment("att-original", "演示原始花名册（测试）.pdf")],
        qualification_verification_of_unit_personnel: [
          {
            ...attachment("att-qualification", "演示人员资格报审（测试）.pdf"),
            archiveFolderName: "审验类 / 总、分包单位人员资格审验记录表及报审资料",
          },
        ],
        statistics_of_construction_personnel: [
          {
            ...attachment("att-statistics", "演示施工人员统计（测试）.pdf"),
            archiveFolderName: "审验类 / 施工单位人员统计表",
          },
        ],
      },
    })
    render(
      <DailyRecordsPage
        projectId="demo-pid-001"
        permissions={PERMISSIONS}
        api={createHarness([detail], detail).api}
        projectName="演示项目-甲（测试）"
      />,
    )
    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "审查审核" }))
    await user.click(await screen.findByRole("tab", { name: "人员资格审查" }))
    await screen.findByRole("button", { name: "更多操作" })
    await user.click(openActions().getByRole("button", { name: "查看" }))
    const dialog = await screen.findByRole("dialog", { name: "查看记录" })
    const section = within(dialog).getByRole("region", { name: "表单专用上传" })
    expect(
      Array.from(section.querySelectorAll("h4")).map((heading) => heading.textContent),
    ).toEqual(PERSONNEL_LABELS)
    for (const fileName of [
      "演示系统花名册（测试）.pdf",
      "演示原始花名册（测试）.pdf",
      "演示人员资格报审（测试）.pdf",
      "演示施工人员统计（测试）.pdf",
    ]) {
      expect(within(section).getByText(fileName)).toBeInTheDocument()
    }
    const archived = within(section).getAllByText(/^已归档：/u).map((node) => node.textContent)
    expect(archived).toEqual([
      "已归档：审验类 / 总、分包单位人员资格审验记录表及报审资料",
      "已归档：审验类 / 施工单位人员统计表",
    ])
    for (const fileName of ["演示系统花名册（测试）.pdf", "演示原始花名册（测试）.pdf"]) {
      const row = within(section).getByText(fileName).closest("li")
      if (row === null) throw new Error("文件行不存在")
      expect(within(row).queryByText(/^已归档：/u)).not.toBeInTheDocument()
    }
  })
})
