import { openActions } from "@/test/open-actions"
/**
 * F-42 前端表单与只读渲染用例：审查审核、检查两个分组。
 *
 * 覆盖子类型页签、表格加减行、分段选项、日期与布尔控件、跨字段提示，以及只读查看。
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import type { DailyRecordItem, DailyRecordsApi } from "./types"

const FULL_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

interface ApiHarness {
  readonly api: DailyRecordsApi
  readonly list: ReturnType<typeof vi.fn>
  readonly create: ReturnType<typeof vi.fn>
}

function createApi(items: DailyRecordItem[] = []): ApiHarness {
  const list = vi.fn().mockResolvedValue({
    ok: true,
    data: { items, total: items.length, page: 1, pageSize: 10 },
  })
  const create = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeRow() })
  const update = vi.fn().mockResolvedValue({ ok: true, data: makeRow() })
  const batchDelete = vi.fn().mockResolvedValue({ ok: true, data: null })
  return { api: { list, create, update, batchDelete }, list, create }
}

function makeRow(overrides: Partial<DailyRecordItem> = {}): DailyRecordItem {
  return {
    id: "r-f42-company",
    groupCode: "review",
    subType: "company_qualification",
    recordDate: "2026-11-30",
    content: {
      applicantUnit: "演示资质单位-甲（测试）",
      contractScope: "主体结构施工（测试）",
      items: [
        { itemName: "营业执照（测试）", result: "conform", remark: "已核验（测试）" },
        { itemName: "资质证书（测试）", result: "nonconform", remark: "待补充（测试）" },
      ],
      reviewer: "测试-审查人（演示）",
      approver: "测试-审核人（演示）",
      conclusion: "同意（测试）",
    },
    summary: "演示资质单位-甲（测试）｜主体结构施工（测试）｜不符合项：1 项",
    status: "draft",
    createdByUserId: "u-inspector",
    createdByName: "测试-监理员（演示）",
    createdByMe: true,
    createdAt: "2026-11-30T02:00:00.000Z",
    updatedAt: "2026-11-30T02:00:00.000Z",
    submittedAt: null,
    decidedAt: null,
    decidedByUserId: null,
    returnReason: null,
    ...overrides,
  }
}

async function renderPage(harness: ApiHarness = createApi()) {
  render(
    <DailyRecordsPage
      projectId="demo-pid-001"
      permissions={FULL_PERMISSIONS}
      api={harness.api}
    />,
  )
  return harness
}

describe("F-42 审查审核表单", () => {
  it("公司资质审查：表格加减行、结果分段选择并暂存", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "审查审核" }))
    expect(screen.getByRole("tab", { name: "施工人员管理" })).toBeEnabled()
    expect(
      screen.getAllByRole("tab").filter((tab) => tab.textContent === "施工人员管理"),
    ).toHaveLength(1)
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    fireEvent.change(screen.getByLabelText(/报审单位（资质单位名称）/u), {
      target: { value: "演示资质单位-甲（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/承包范围及内容/u), {
      target: { value: "主体结构施工（测试）" },
    })

    await user.click(screen.getByRole("button", { name: "添加审查项" }))
    fireEvent.change(screen.getByLabelText("审查项"), {
      target: { value: "营业执照（测试）" },
    })
    const group = screen.getByRole("radiogroup", { name: "结果" })
    const options = within(group).getAllByRole("radio")
    expect(options.map((option) => option.textContent)).toEqual(["符合", "不符合"])
    await user.click(within(group).getByRole("radio", { name: "符合" }))
    fireEvent.change(screen.getByLabelText("说明"), {
      target: { value: "已核验（测试）" },
    })

    await user.click(screen.getByRole("button", { name: "添加审查项" }))
    expect(screen.getByRole("button", { name: "删除审查内容第 2 行" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "删除审查内容第 2 行" }))
    expect(screen.queryByRole("button", { name: "删除审查内容第 2 行" })).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/审查人（专监）/u), {
      target: { value: "测试-审查人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/审核人（总监）/u), {
      target: { value: "测试-审核人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/审核结论/u), {
      target: { value: "同意（测试）" },
    })

    await user.click(screen.getByRole("button", { name: "暂存" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "review",
        subType: "company_qualification",
        action: "draft",
        content: {
          applicantUnit: "演示资质单位-甲（测试）",
          contractScope: "主体结构施工（测试）",
          items: [
            { itemName: "营业执照（测试）", result: "conform", remark: "已核验（测试）" },
          ],
          reviewer: "测试-审查人（演示）",
          approver: "测试-审核人（演示）",
          conclusion: "同意（测试）",
        },
      }),
    )
  })

  it("人员资格审查：进场人员表格不收集身份证，保留电话、证书与有效期限", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "审查审核" }))
    await user.click(screen.getByRole("tab", { name: "人员资格审查" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    fireEvent.change(screen.getByLabelText(/所属单位/u), {
      target: { value: "演示劳务分包-乙（测试）" },
    })
    await user.click(screen.getByRole("button", { name: "添加人员" }))
    fireEvent.change(screen.getByLabelText("岗位名称"), { target: { value: "木工" } })
    fireEvent.change(screen.getByLabelText("姓名"), {
      target: { value: "测试-人员甲（演示）" },
    })
    fireEvent.change(screen.getByLabelText("电话号码"), { target: { value: "19900000001" } })
    expect(screen.queryByLabelText(/身份证/)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText("证书名称"), {
      target: { value: "岗位证书（测试）" },
    })
    fireEvent.change(screen.getByLabelText("证书编号"), {
      target: { value: "TES-A-001（测试）" },
    })
    fireEvent.change(screen.getByLabelText("证书有效期限"), { target: { value: "2027-12-31" } })

    fireEvent.change(screen.getByLabelText(/审查人（专监）/u), {
      target: { value: "测试-审查人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/审核人（总监）/u), {
      target: { value: "测试-审核人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/审核结论/u), {
      target: { value: "同意进场（测试）" },
    })

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "review",
        subType: "personnel_qualification",
        action: "submit",
        content: expect.objectContaining({
          unit: "演示劳务分包-乙（测试）",
          personnel: [
            {
              post: "木工",
              name: "测试-人员甲（演示）",
              phone: "19900000001",
              certificateName: "岗位证书（测试）",
              certificateNo: "TES-A-001（测试）",
              validUntil: "2027-12-31",
            },
          ],
        }),
      }),
    )
  })

  it("非危大施工方案审查：方案名称、报审单位与长文本审查意见", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "审查审核" }))
    await user.click(screen.getByRole("tab", { name: "非危大施工方案审查" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    fireEvent.change(screen.getByLabelText(/方案名称/u), {
      target: { value: "演示模板工程专项施工方案（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/报审单位/u), {
      target: { value: "演示施工单位-甲（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/审查内容及意见/u), {
      target: { value: "方案内容完整，同意实施（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/审查人（专监）/u), {
      target: { value: "测试-审查人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/审核人（总监）/u), {
      target: { value: "测试-审核人（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/审核结论/u), {
      target: { value: "同意（测试）" },
    })

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "review",
        subType: "construction_plan",
        content: {
          planName: "演示模板工程专项施工方案（测试）",
          applicantUnit: "演示施工单位-甲（测试）",
          reviewContent: "方案内容完整，同意实施（测试）",
          reviewer: "测试-审查人（演示）",
          approver: "测试-审核人（演示）",
          conclusion: "同意（测试）",
        },
      }),
    )
  })
})

describe("F-42 检查表单", () => {
  it("周期检查：问题表格、回复日期不得早于检查日期，改正后保存", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "检查" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    fireEvent.change(screen.getByLabelText(/检查主题/u), {
      target: { value: "演示周期检查（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/组织检查单位/u), {
      target: { value: "演示监理单位（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/^检查单位/u), {
      target: { value: "演示施工单位-甲（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/检查人员/u), {
      target: { value: "测试-检查人甲（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/检查日期/u), { target: { value: "2026-11-20" } })
    await user.click(screen.getByRole("button", { name: "添加问题" }))
    fireEvent.change(screen.getByLabelText("问题描述"), {
      target: { value: "临边防护缺失（测试）" },
    })
    fireEvent.change(screen.getByLabelText("整改要求"), {
      target: { value: "立即补齐（测试）" },
    })
    fireEvent.change(screen.getByLabelText("责任单位"), {
      target: { value: "演示施工单位-甲（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/回复日期/u), { target: { value: "2026-11-19" } })

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    expect(screen.getByRole("alert")).toHaveTextContent("回复日期不得早于检查日期")
    expect(harness.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/回复日期/u), { target: { value: "2026-11-25" } })
    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create).toHaveBeenLastCalledWith(
      "demo-pid-001",
      expect.objectContaining({
        groupCode: "check",
        subType: "periodic",
        action: "submit",
        content: expect.objectContaining({
          topic: "演示周期检查（测试）",
          checkDate: "2026-11-20",
          replyDate: "2026-11-25",
          problems: [
            {
              description: "临边防护缺失（测试）",
              requirement: "立即补齐（测试）",
              responsibleUnit: "演示施工单位-甲（测试）",
            },
          ],
        }),
      }),
    )
  })

  it("专项检查：类别分段选项为质量类/安全类并提交类别代码", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "检查" }))
    await user.click(screen.getByRole("tab", { name: "专项检查" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    const group = screen.getByRole("radiogroup", { name: "类别" })
    const options = within(group).getAllByRole("radio")
    expect(options.map((option) => option.textContent)).toEqual(["质量类", "安全类"])
    await user.click(within(group).getByRole("radio", { name: "质量类" }))

    fireEvent.change(screen.getByLabelText(/检查主题/u), {
      target: { value: "演示专项检查（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/组织检查单位/u), {
      target: { value: "演示监理单位（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/^检查单位/u), {
      target: { value: "演示施工单位-甲（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/检查人员/u), {
      target: { value: "测试-检查人甲（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/检查日期/u), { target: { value: "2026-11-21" } })
    await user.click(screen.getByRole("button", { name: "添加问题" }))
    fireEvent.change(screen.getByLabelText("问题描述"), {
      target: { value: "材料堆放凌乱（测试）" },
    })
    fireEvent.change(screen.getByLabelText("整改要求"), {
      target: { value: "分类码放（测试）" },
    })
    fireEvent.change(screen.getByLabelText("责任单位"), {
      target: { value: "演示施工单位-甲（测试）" },
    })

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create.mock.calls[0]?.[1]).toMatchObject({
      groupCode: "check",
      subType: "special",
      content: { category: "quality" },
    })
  })

  it("外部检查：检查事由、类别、检查记录与回复日期", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "检查" }))
    await user.click(screen.getByRole("tab", { name: "外部检查" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    fireEvent.change(screen.getByLabelText(/检查事由/u), {
      target: { value: "主管部门抽查（测试）" },
    })
    const group = screen.getByRole("radiogroup", { name: "类别" })
    await user.click(within(group).getByRole("radio", { name: "安全类" }))
    fireEvent.change(screen.getByLabelText(/^检查单位/u), {
      target: { value: "演示主管部门（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/检查日期/u), { target: { value: "2026-11-18" } })
    fireEvent.change(screen.getByLabelText(/外部检查记录/u), {
      target: { value: "抽查现场安全防护（测试）" },
    })
    fireEvent.change(screen.getByLabelText(/回复日期/u), { target: { value: "2026-11-22" } })

    await user.click(screen.getByRole("button", { name: "提交审批" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create.mock.calls[0]?.[1]).toMatchObject({
      groupCode: "check",
      subType: "external",
      content: {
        reason: "主管部门抽查（测试）",
        category: "safety",
        checkUnit: "演示主管部门（测试）",
        checkDate: "2026-11-18",
        record: "抽查现场安全防护（测试）",
        replyDate: "2026-11-22",
      },
    })
  })

  it("农民工专项检查：回复布尔选择为是，提交 true", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    await renderPage(harness)

    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "检查" }))
    await user.click(screen.getByRole("tab", { name: "农民工专项检查" }))
    await user.click(screen.getByRole("button", { name: "添加记录" }))

    fireEvent.change(screen.getByLabelText(/检查人/u), {
      target: { value: "测试-检查人乙（演示）" },
    })
    fireEvent.change(screen.getByLabelText(/检查日期/u), { target: { value: "2026-11-19" } })
    fireEvent.change(screen.getByLabelText(/检查内容/u), {
      target: { value: "抽查农民工工资发放（测试）" },
    })
    const replied = screen.getByRole("switch", { name: "检查记录是否回复" })
    expect(replied).toHaveAttribute("aria-checked", "false")
    await user.click(replied)
    expect(replied).toHaveAttribute("aria-checked", "true")

    await user.click(screen.getByRole("button", { name: "暂存" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
    expect(harness.create.mock.calls[0]?.[1]).toMatchObject({
      groupCode: "check",
      subType: "migrant_worker",
      action: "draft",
      content: {
        inspector: "测试-检查人乙（演示）",
        checkDate: "2026-11-19",
        content: "抽查农民工工资发放（测试）",
        replied: true,
      },
    })
  })
})

describe("F-42 只读查看", () => {
  it("公司资质审查只读显示审查项表格、结果中文名与审核字段", async () => {
    const user = userEvent.setup()
    await renderPage(createApi([makeRow()]))

    await screen.findByText("演示资质单位-甲（测试）｜主体结构施工（测试）｜不符合项：1 项")
    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    await user.click(screen.getByRole("tab", { name: "审查审核" }))
    await user.click(openActions().getByRole("button", { name: "查看" }))

    const dialog = await screen.findByRole("dialog", { name: "查看记录" })
    expect(within(dialog).getByText("审查内容")).toBeInTheDocument()
    expect(within(dialog).getByText("营业执照（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("符合")).toBeInTheDocument()
    expect(within(dialog).getByText("资质证书（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText("不符合")).toBeInTheDocument()
    expect(within(dialog).getByText("测试-审查人（演示）")).toBeInTheDocument()
    expect(within(dialog).getByText("测试-审核人（演示）")).toBeInTheDocument()
    expect(within(dialog).getByText("同意（测试）")).toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: /添加审查项/u })).not.toBeInTheDocument()
  })
})