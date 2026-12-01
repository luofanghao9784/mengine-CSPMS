/**
 * F-70 每日记录公共尾部按立达逐表单显隐。
 *
 * 覆盖验收表 1～6、9 的前端部分与 10：
 * 投资建议书、外部检查、农民工专项检查、报验、总结五种例外，其余子表单四项全有，
 * 以及历史记录里已有的尾部内容在只读视图仍显示、编辑表单不显示且不随保存提交。
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import type { DailyRecordItem, DailyRecordsApi } from "./types"

const PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

const INVESTMENT_CONTENT = {
  reason: "演示投资建议事由（测试）",
  advice: "演示投资控制建议（测试）",
  recipient: "演示建设单位（测试）",
  content: "演示建议书内容（测试）",
  archived: false,
  majorQualityDefect: false,
  majorSafetyHazard: false,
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
}

function createHarness(items: DailyRecordItem[], detail?: DailyRecordItem): ApiHarness {
  const create = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  const update = vi.fn().mockResolvedValue({ ok: true, data: detail ?? items[0] ?? makeRow() })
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
    },
    create,
    update,
  }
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

async function openSubTypeForm(
  user: ReturnType<typeof userEvent.setup>,
  group: string,
  subType: string,
) {
  await user.click(screen.getByRole("tab", { name: group }))
  await user.click(await screen.findByRole("tab", { name: subType }))
  await user.click(screen.getByRole("button", { name: "添加记录" }))
  return screen.findByRole("dialog", { name: "添加记录" })
}

function expectTailItems(
  dialog: HTMLElement,
  expected: { readonly noticeForm: boolean; readonly files: boolean; readonly watermark: boolean; readonly images: boolean },
): void {
  const notice = within(dialog).queryAllByText("工作联系单 / 通知单").length > 0
  const files = within(dialog).queryAllByText("上传文件：").length > 0
  const images = within(dialog).queryAllByText("上传图片：").length > 0
  const watermark = within(dialog).queryAllByText("水印内容：").length > 0
  expect(notice).toBe(expected.noticeForm)
  expect(files).toBe(expected.files)
  expect(images).toBe(expected.images)
  expect(watermark).toBe(expected.watermark)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("F-70 公共尾部按子表单显隐", () => {
  it("验收1：投资建议书新增页不出现联系单/通知单、上传文件、上传图片、水印内容", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openSubTypeForm(user, "工程款支付及索赔", "投资建议书")
    expectTailItems(dialog, {
      noticeForm: false,
      files: false,
      images: false,
      watermark: false,
    })
  })

  it("验收2：外部检查只有联系单/通知单与水印内容", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openSubTypeForm(user, "检查", "外部检查")
    expectTailItems(dialog, {
      noticeForm: true,
      files: false,
      images: false,
      watermark: true,
    })
  })

  it("验收3：农民工专项检查没有公共尾部（F-73 纠正：上传改由表单自带上传框）", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openSubTypeForm(user, "检查", "农民工专项检查")
    expectTailItems(dialog, {
      noticeForm: false,
      files: false,
      images: false,
      watermark: false,
    })
  })

  it("验收4：报验没有上传图片", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openSubTypeForm(user, "报验记录", "材料、构配件、设备报验")
    expectTailItems(dialog, {
      noticeForm: true,
      files: true,
      images: false,
      watermark: true,
    })
  })

  it("验收5：总结没有联系单/通知单", async () => {
    const user = userEvent.setup()
    await renderPage(createHarness([]))
    const dialog = await openSubTypeForm(user, "其他/工作记录及总结", "总结")
    expectTailItems(dialog, {
      noticeForm: false,
      files: true,
      images: true,
      watermark: true,
    })
  })

  it("验收6：施工情况、巡视检查、旁站、会议情况四个分组四项都在", async () => {
    const user = userEvent.setup()
    const cases = [
      { group: "施工情况", subType: "施工环境情况" },
      { group: "巡视检查", subType: "质量巡视" },
      { group: "旁站", subType: "质量旁站" },
      { group: "会议情况", subType: "第一次工地会议" },
    ] as const
    await renderPage(createHarness([]))
    for (const item of cases) {
      const dialog = await openSubTypeForm(user, item.group, item.subType)
      expectTailItems(dialog, {
        noticeForm: true,
        files: true,
        images: true,
        watermark: true,
      })
      await user.click(within(dialog).getByRole("button", { name: "取消" }))
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "添加记录" })).not.toBeInTheDocument()
      })
    }
  })

  it("验收9：历史投资建议书已有的通知单在只读视图显示，编辑表单不显示也不提交", async () => {
    const user = userEvent.setup()
    const detail = makeRow({
      groupCode: "payment_claim",
      subType: "investment_advice",
      content: INVESTMENT_CONTENT,
      summary: "演示投资建议事由（测试）",
      notice: {
        id: "notice-1",
        approvalStatus: "pending",
        processingTime: "2026-03-01",
        recipient: null,
        cc: null,
        reason: "演示通知单事由（测试）",
        content: null,
        archive: false,
        isQuality: false,
        isSafety: false,
      },
      // 历史数据里已有该子表单不支持的尾部项，只读视图仍要显示，避免数据「消失」。
      files: [
        { id: "att-file", fileName: "演示历史文件（测试）.pdf", sizeBytes: 12, createdAt: "2026-03-01T02:00:00.000Z" },
      ],
      images: [
        { id: "att-image", fileName: "演示历史图片（测试）.jpg", sizeBytes: 12, createdAt: "2026-03-01T02:00:00.000Z" },
      ],
      watermark: "演示历史水印（测试）",
    })
    const harness = createHarness([detail], detail)
    await renderPage(harness)

    await screen.findByText("演示投资建议事由（测试）")
    await user.click(screen.getByRole("button", { name: "查看" }))
    const detailDialog = await screen.findByRole("dialog", { name: "查看记录" })
    expect(within(detailDialog).getByText("通知单")).toBeInTheDocument()
    expect(within(detailDialog).getByText("演示通知单事由（测试）")).toBeInTheDocument()
    expect(within(detailDialog).getByText("演示历史文件（测试）.pdf")).toBeInTheDocument()
    expect(within(detailDialog).getByText("演示历史水印（测试）")).toBeInTheDocument()
    await user.click(within(detailDialog).getByRole("button", { name: "关闭" }))

    await user.click(screen.getByRole("button", { name: "编辑" }))
    const editDialog = await screen.findByRole("dialog", { name: "编辑记录" })
    expectTailItems(editDialog, {
      noticeForm: false,
      files: false,
      images: false,
      watermark: false,
    })
    fireEvent.change(within(editDialog).getByLabelText(/填写日期/u), {
      target: { value: "2026-03-02" },
    })
    await user.click(within(editDialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    const payload = harness.update.mock.calls[0]?.[2] as Record<string, unknown>
    expect(payload).not.toHaveProperty("contactForm")
    expect(payload).not.toHaveProperty("notice")
    expect(payload).not.toHaveProperty("fileIds")
    expect(payload).not.toHaveProperty("imageIds")
    expect(payload).not.toHaveProperty("watermark")
  })
})