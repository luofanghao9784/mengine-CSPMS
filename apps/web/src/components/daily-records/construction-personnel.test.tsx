/**
 * F-58 审查审核「施工人员管理」页签前端用例：页签顺序、列表列、修改、批量删除、权限与空状态。
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import { reviewGroup } from "./catalog-groups/review"
import type { ConstructionPersonnelApi, ConstructionPersonnelItem } from "./construction-personnel-types"
import type { DailyRecordsApi } from "./types"

const FULL_PERMISSIONS = new Set([
  "project.record.view",
  "project.record.create",
  "project.record.update_own",
  "project.record.update_any",
])

const READONLY_PERMISSIONS = new Set(["project.record.view"])

function makeItem(overrides: Partial<ConstructionPersonnelItem> = {}): ConstructionPersonnelItem {
  return {
    id: "p-001",
    sourceRecordId: "r-001",
    position: "木工（测试）",
    name: "测试-人员甲（演示）",
    phone: "19900001111",
    certName: "岗位证书（测试）",
    certNo: "TES-P-001（测试）",
    validUntil: "2027-12-31",
    handlingStatus: "在场（测试）",
    leaveTime: null,
    canEdit: true,
    createdAt: "2026-11-30T02:00:00.000Z",
    updatedAt: "2026-11-30T02:00:00.000Z",
    ...overrides,
  }
}

interface Harness {
  readonly api: ConstructionPersonnelApi
  readonly list: ReturnType<typeof vi.fn>
  readonly update: ReturnType<typeof vi.fn>
  readonly batchDelete: ReturnType<typeof vi.fn>
}

function createPersonnelApi(items: ConstructionPersonnelItem[] = [makeItem()]): Harness {
  const list = vi.fn().mockResolvedValue({
    ok: true,
    data: { items, total: items.length, page: 1, pageSize: 10 },
  })
  const update = vi.fn().mockResolvedValue({ ok: true, data: items[0] ?? makeItem() })
  const batchDelete = vi.fn().mockResolvedValue({ ok: true, data: { deleted: 1 } })
  return { api: { list, update, batchDelete }, list, update, batchDelete }
}

const RECORDS_API: DailyRecordsApi = {
  list: async () => ({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 10 } }),
  create: async () => ({ ok: false, error: { message: "未实现" } }),
  update: async () => ({ ok: false, error: { message: "未实现" } }),
  batchDelete: async () => ({ ok: false, error: { message: "未实现" } }),
}

async function openPersonnelTab(
  permissions: ReadonlySet<string> = FULL_PERMISSIONS,
  harness: Harness = createPersonnelApi(),
) {
  render(
    <DailyRecordsPage
      projectId="demo-pid-001"
      permissions={permissions}
      api={RECORDS_API}
      personnelApi={harness.api}
    />,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole("button", { name: "选择记录分组" }))
  await user.click(screen.getByRole("tab", { name: "审查审核" }))
  await user.click(screen.getByRole("tab", { name: "施工人员管理" }))
  return { user, harness }
}

describe("F-58 施工人员管理页签", () => {
  it("人员资格审查表格保留岗位、姓名、电话和证书信息", () => {
    const subType = reviewGroup.subTypes.find((item) => item.code === "personnel_qualification")
    const table = subType?.fields.find((field) => field.type === "table")
    if (table?.type !== "table") throw new Error("人员资格审查应有进场人员信息表")
    expect(table.columns.map((column) => column.label)).toEqual([
      "岗位名称",
      "姓名",
      "电话号码",
      "证书名称",
      "证书编号",
      "证书有效期限",
    ])
  })

  it("页签顺序为立达口径，且没有「添加记录」", async () => {
    await openPersonnelTab()
    const tabs = within(screen.getByRole("tablist", { name: "子类型" }))
      .getAllByRole("tab")
      .map((tab) => tab.textContent)
    expect(tabs).toEqual(["公司资质审查", "人员资格审查", "施工人员管理", "非危大施工方案审查"])
    expect(screen.queryByRole("button", { name: "添加记录" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "批量删除" })).not.toBeInTheDocument()
  })

  it("施工人员列表不显示身份证号，电话号码为空时显示占位符", async () => {
    const previous = { ...makeItem(), idCard: "测试-旧证件" }
    const harness = createPersonnelApi([
      previous,
      makeItem({ id: "p-002", name: "测试-人员乙（演示）", phone: null }),
    ])
    await openPersonnelTab(FULL_PERMISSIONS, harness)

    await screen.findByText("测试-人员甲（演示）")
    for (const header of [
      "序号",
      "岗位名称",
      "姓名",
      "电话号码",
      "证书名称",
      "证书编号",
      "有效期",
      "处理情况",
      "操作",
    ]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument()
    }
    const first = screen.getByText("测试-人员甲（演示）").closest<HTMLElement>('[role="row"]')
    expect(first).not.toBeNull()
    expect(within(first as HTMLElement).getByText("19900001111")).toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "身份证号" })).not.toBeInTheDocument()
    expect(within(first as HTMLElement).queryByText("测试-旧证件")).not.toBeInTheDocument()
    const second = screen.getByText("测试-人员乙（演示）").closest<HTMLElement>('[role="row"]')
    expect(within(second as HTMLElement).getAllByText("—")).toHaveLength(1)
  })

  it("修改记录：保存处理情况与离场时间，不收集身份证号", async () => {
    const { user, harness } = await openPersonnelTab()
    await screen.findByText("测试-人员甲（演示）")
    await user.click(screen.getByRole("button", { name: "修改" }))

    const dialog = await screen.findByRole("dialog", { name: "修改记录" })
    for (const label of [
      "岗位名称",
      "姓名",
      "电话号码",
      "证书名称",
      "证书编号",
      "有效期至",
      "处理情况",
      "离场时间",
    ]) {
      expect(within(dialog).getByLabelText(new RegExp(`^${label}`))).toBeInTheDocument()
    }
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeInTheDocument()

    expect(within(dialog).queryByLabelText(/身份证/)).not.toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText("处理情况"), {
      target: { value: "已离场（测试）" },
    })
    fireEvent.change(within(dialog).getByLabelText("离场时间"), {
      target: { value: "2026-12-01" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    expect(harness.update.mock.calls[0]?.[2]).not.toHaveProperty("idCard")
    expect(harness.update).toHaveBeenCalledWith(
      "demo-pid-001",
      "p-001",
      expect.objectContaining({
        handlingStatus: "已离场（测试）",
        leaveTime: "2026-12-01",
      }),
    )
  })

  it("清空必填姓名时拦截保存，不发请求", async () => {
    const { user, harness } = await openPersonnelTab()
    await screen.findByText("测试-人员甲（演示）")
    await user.click(screen.getByRole("button", { name: "修改" }))
    const dialog = await screen.findByRole("dialog", { name: "修改记录" })
    await user.clear(within(dialog).getByLabelText(/^姓名/))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(within(dialog).getByText("请填写此项")).toBeInTheDocument()
    expect(harness.update).not.toHaveBeenCalled()
  })

  it("勾选后批量删除，只提交勾选的 ID", async () => {
    const harness = createPersonnelApi([
      makeItem(),
      makeItem({ id: "p-002", name: "测试-人员乙（演示）" }),
    ])
    const { user } = await openPersonnelTab(FULL_PERMISSIONS, harness)
    await screen.findByText("测试-人员甲（演示）")
    await user.click(screen.getByRole("checkbox", { name: "选择 测试-人员甲（演示）" }))
    await user.click(screen.getByRole("button", { name: "批量删除" }))
    const dialog = await screen.findByRole("dialog", { name: "批量删除" })
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))
    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledWith("demo-pid-001", ["p-001"])
    })
  })

  it("反向：只读角色看不到批量删除、勾选与修改", async () => {
    await openPersonnelTab(READONLY_PERMISSIONS)
    await screen.findByText("测试-人员甲（演示）")
    expect(screen.queryByRole("button", { name: "批量删除" })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "修改" })).not.toBeInTheDocument()
  })

  it("他人来源且无 update_any 时服务端不允许修改，列表不显示修改按钮", async () => {
    const harness = createPersonnelApi([makeItem({ canEdit: false })])
    await openPersonnelTab(
      new Set(["project.record.view", "project.record.update_own"]),
      harness,
    )
    await screen.findByText("测试-人员甲（演示）")
    expect(screen.queryByRole("button", { name: "修改" })).not.toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "选择 测试-人员甲（演示）" })).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByRole("checkbox", { name: "全选当前页" })).toHaveAttribute("aria-disabled", "true")
  })

  it("空状态文案与来源说明", async () => {
    await openPersonnelTab(FULL_PERMISSIONS, createPersonnelApi([]))
    expect(
      await screen.findByText("暂无施工人员，人员来自人员资格审查的进场人员信息"),
    ).toBeInTheDocument()
  })
})