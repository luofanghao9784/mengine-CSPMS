import { Feedback } from "@lanyun/ui"
import { openActions } from "@/test/open-actions"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import {
  PlatformTenantAccountsPage,
  validatePlatformTenantValues,
} from "./platform-tenant-accounts-page"
import type {
  PlatformTenantDetail,
  PlatformTenantRow,
  PlatformTenantsApi,
} from "./platform-tenant-accounts-api"

const ACTIVE_ROW: PlatformTenantRow = {
  id: "t-1",
  canDelete: false,
  name: "测试-甲监理公司（测试）",
  contactName: "测试-联系人甲（测试）",
  contactPhoneMasked: "138****0001",
  remark: "测试-备注甲（测试）",
  projectCount: 2,
  totalFee: null,
  isActive: true,
  createdAt: "2026-01-01T08:00:00.000Z",
}

const INACTIVE_ROW: PlatformTenantRow = {
  id: "t-2",
  canDelete: true,
  name: "测试-乙监理公司（测试）",
  contactName: "测试-联系人乙（测试）",
  contactPhoneMasked: "139****0002",
  remark: null,
  projectCount: 0,
  totalFee: null,
  isActive: false,
  createdAt: "2026-01-02T08:00:00.000Z",
}

const DETAIL: PlatformTenantDetail = {
  ...ACTIVE_ROW,
  contactPhone: "13800000001",
}

const CREATED_ROW: PlatformTenantRow = {
  id: "t-3",
  name: "测试-丙监理公司（测试）",
  contactName: "测试-联系人丙（测试）",
  contactPhoneMasked: "137****0003",
  remark: null,
  projectCount: 0,
  totalFee: null,
  isActive: true,
  createdAt: "2026-01-03T08:00:00.000Z",
}

const INITIAL_PASSWORD = "TestOnlyInitPass2345"

function createHarness(options: { createError?: string } = {}) {
  const list = vi.fn().mockResolvedValue({
    ok: true,
    data: { items: [ACTIVE_ROW, INACTIVE_ROW], total: 2, page: 1, pageSize: 10 },
  })
  const detail = vi.fn().mockResolvedValue({ ok: true, data: DETAIL })
  const create = options.createError
    ? vi.fn().mockResolvedValue({ ok: false, error: { message: options.createError } })
    : vi.fn().mockResolvedValue({
        ok: true,
        data: { tenant: CREATED_ROW, initialPassword: INITIAL_PASSWORD },
      })
  const update = vi.fn().mockResolvedValue({ ok: true, data: ACTIVE_ROW })
  const setActive = vi.fn().mockResolvedValue({ ok: true, data: { ...ACTIVE_ROW, isActive: false } })
  const remove = vi.fn().mockResolvedValue({ ok: true, data: undefined })
  const api: PlatformTenantsApi = { list, detail, create, update, setActive, remove }
  return { api, list, detail, create, update, setActive, remove }
}

async function renderPage(options: { createError?: string } = {}) {
  const harness = createHarness(options)
  render(<><PlatformTenantAccountsPage api={harness.api} /><Feedback /></>)
  await screen.findByText(ACTIVE_ROW.name)
  return harness
}

describe("PlatformTenantAccountsPage 列表", () => {
  it("公司后优先显示项目数和总计收费；列表脱敏、项目数真实、总计收费无数据源显示未登记", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()

    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent?.trim() ?? "")
    expect(headers).toEqual(["", "公司名称", "项目数", "总计收费", "联系人", "联系方式", "操作"])

    expect(screen.getByText(ACTIVE_ROW.contactPhoneMasked)).toBeInTheDocument()
    expect(screen.getByText(INACTIVE_ROW.contactPhoneMasked)).toBeInTheDocument()
    expect(screen.queryByText("13800000001")).not.toBeInTheDocument()

    const activeRow = screen.getByText(ACTIVE_ROW.name).closest<HTMLElement>('[role="row"]')
    expect(activeRow).not.toBeNull()
    expect(within(activeRow as HTMLElement).getByText("2")).toBeInTheDocument()
    expect(within(activeRow as HTMLElement).getByText("未登记")).toBeInTheDocument()
    expect(openActions(within(activeRow as HTMLElement)).getByRole("button", { name: "编辑" })).toBeInTheDocument()
    expect(
      within(activeRow as HTMLElement).queryByText("停用", {
        selector: '[data-slot="status-tag"]',
      }),
    ).not.toBeInTheDocument()

    const inactiveRow = screen.getByText(INACTIVE_ROW.name).closest<HTMLElement>('[role="row"]')
    expect(within(inactiveRow as HTMLElement).getByText("停用")).toBeInTheDocument()
    expect(openActions(within(inactiveRow as HTMLElement)).getByRole("button", { name: "启用" })).toBeInTheDocument()
    expect(screen.getByText(/第 1–2 条，共 2 条/u)).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新列表" }))
    await waitFor(() => {
      expect(harness.list).toHaveBeenCalledTimes(2)
    })
  })

  it("列表为空时显示「暂无数据」并保留说明", async () => {
    const harness = createHarness()
    harness.list.mockResolvedValue({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    })
    render(<PlatformTenantAccountsPage api={harness.api} />)

    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(screen.getByText("尚未开通监理公司，或当前数据已被清理。")).toBeInTheDocument()
  })
})

describe("PlatformTenantAccountsPage 添加", () => {
  it("必填与电话长度校验；成功后一次性展示初始口令，关闭后不再出现", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    await user.click(screen.getByRole("button", { name: "开通公司" }))

    expect(screen.getByRole("heading", { name: "添加监理公司" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "确认开通" }))
    expect(screen.getAllByRole("alert").some((node) => node.textContent === "请填写此项")).toBe(true)

    await user.type(screen.getByLabelText(/公司名称/u), CREATED_ROW.name)
    await user.type(screen.getByLabelText(/联系人姓名/u), CREATED_ROW.contactName)
    await user.type(screen.getByLabelText(/联系人电话/u), "12")
    await user.click(screen.getByRole("button", { name: "确认开通" }))
    expect(screen.getByText("联系人电话长度需在 3–20 位")).toBeInTheDocument()

    await user.clear(screen.getByLabelText(/联系人电话/u))
    await user.type(screen.getByLabelText(/联系人电话/u), "13700000003")
    await user.click(screen.getByRole("button", { name: "确认开通" }))

    await screen.findByRole("heading", { name: "公司已开通" })
    expect(screen.getByText(/首位主管理员首次登录须先修改密码/u)).toBeInTheDocument()
    expect(screen.getByTestId("initial-password")).toHaveTextContent(INITIAL_PASSWORD)
    expect(harness.create).toHaveBeenCalledTimes(1)
    expect(harness.create).toHaveBeenCalledWith({
      name: CREATED_ROW.name,
      contactName: CREATED_ROW.contactName,
      contactPhone: "13700000003",
      remark: "",
      isActive: true,
    })

    await user.click(screen.getByRole("button", { name: "我已记录" }))
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "公司已开通" })).not.toBeInTheDocument()
    })
    expect(screen.queryByText(INITIAL_PASSWORD)).not.toBeInTheDocument()
    expect(screen.getByText(ACTIVE_ROW.name)).toBeInTheDocument()
  })

  it("撞号时服务端错误留在弹窗内，不回显他公司信息", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ createError: "该手机号已被使用，请更换联系人电话" })
    await user.click(screen.getByRole("button", { name: "开通公司" }))
    await user.type(screen.getByLabelText(/公司名称/u), CREATED_ROW.name)
    await user.type(screen.getByLabelText(/联系人姓名/u), CREATED_ROW.contactName)
    await user.type(screen.getByLabelText(/联系人电话/u), "13700000003")
    await user.click(screen.getByRole("button", { name: "确认开通" }))

    expect(await screen.findByText("该手机号已被使用，请更换联系人电话")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "添加监理公司" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: "公司已开通" })).not.toBeInTheDocument()
    expect(harness.create).toHaveBeenCalledTimes(1)
  })

  it("联系人电话含内部空白时提示且不调用开通接口", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    await user.click(screen.getByRole("button", { name: "开通公司" }))
    await user.type(screen.getByLabelText(/公司名称/u), CREATED_ROW.name)
    await user.type(screen.getByLabelText(/联系人姓名/u), CREATED_ROW.contactName)
    await user.type(screen.getByLabelText(/联系人电话/u), "137 0000 0003")
    await user.click(screen.getByRole("button", { name: "确认开通" }))

    expect(screen.getByText("联系人电话不能包含空格")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "添加监理公司" })).toBeInTheDocument()
    expect(harness.create).not.toHaveBeenCalled()
  })
})

describe("PlatformTenantAccountsPage 编辑与启停", () => {
  it("编辑前拉详情回填完整电话；保存调用 PATCH", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const activeRow = screen.getByText(ACTIVE_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(activeRow)).getByRole("button", { name: "编辑" }))

    expect(await screen.findByDisplayValue("13800000001")).toBeInTheDocument()
    expect(harness.detail).toHaveBeenCalledWith("t-1")

    const contactName = screen.getByLabelText(/联系人姓名/u)
    await user.clear(contactName)
    await user.type(contactName, "测试-联系人甲改（测试）")
    await user.click(screen.getByRole("button", { name: "保存修改" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    expect(harness.update).toHaveBeenCalledWith("t-1", {
      name: ACTIVE_ROW.name,
      contactName: "测试-联系人甲改（测试）",
      contactPhone: "13800000001",
      remark: "测试-备注甲（测试）",
      isActive: true,
    })
  })

  it("编辑联系人电话含内部空白时提示且不调用保存接口", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const activeRow = screen.getByText(ACTIVE_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(activeRow)).getByRole("button", { name: "编辑" }))

    const contactPhone = await screen.findByDisplayValue("13800000001")
    await user.clear(contactPhone)
    await user.type(contactPhone, "138 0000 0001")
    await user.click(screen.getByRole("button", { name: "保存修改" }))

    expect(screen.getByText("联系人电话不能包含空格")).toBeInTheDocument()
    expect(harness.update).not.toHaveBeenCalled()
  })

  it("停用需二次确认，确认后才调用接口", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const row = screen.getByText(ACTIVE_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: "停用" }))

    expect(screen.getByRole("heading", { name: "停用公司" })).toBeInTheDocument()
    expect(harness.setActive).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "确认停用" }))

    await waitFor(() => {
      expect(harness.setActive).toHaveBeenCalledWith("t-1", false)
    })
  })
})

describe("PlatformTenantAccountsPage 批量删除", () => {
  it("已使用公司不可选，误开户需输入删除确认，完成后清空勾选", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const protectedRow = screen.getByRole("checkbox", { name: `选择 ${ACTIVE_ROW.name}` })
    expect(protectedRow).toHaveAttribute("aria-disabled", "true")
    await user.click(protectedRow)
    expect(screen.queryByRole("button", { name: "删除公司" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("checkbox", { name: `选择 ${INACTIVE_ROW.name}` }))
    await user.click(screen.getByRole("button", { name: "删除公司" }))
    expect(screen.getByText(`删除「${INACTIVE_ROW.name}」？`)).toBeInTheDocument()
    expect(screen.getByText(/删除后公司数据不可恢复，成员会话立即失效/u)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "确认删除" })).toBeDisabled()
    expect(harness.remove).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText("输入「删除」确认"), "删除")
    await user.click(screen.getByRole("button", { name: "确认删除" }))
    await waitFor(() => expect(harness.remove).toHaveBeenCalledExactlyOnceWith("t-2"))
    await waitFor(() => expect(screen.getByRole("checkbox", { name: `选择 ${INACTIVE_ROW.name}` })).not.toBeChecked())
  })
})

describe("validatePlatformTenantValues", () => {
  it("公司名/联系人/电话/备注边界", () => {
    expect(
      validatePlatformTenantValues({
        name: "测试-公司（测试）",
        contactName: "测试-人",
        contactPhone: "123",
        remark: "",
      }),
    ).toBeNull()
    expect(
      validatePlatformTenantValues({ name: "", contactName: "测试-人", contactPhone: "123" }),
    ).toBe("请填写公司名称")
    expect(
      validatePlatformTenantValues({ name: "测试-公司", contactName: "", contactPhone: "123" }),
    ).toBe("请填写联系人姓名")
    expect(
      validatePlatformTenantValues({ name: "测试-公司", contactName: "测试-人", contactPhone: "12" }),
    ).toBe("联系人电话长度需在 3–20 位")
    expect(
      validatePlatformTenantValues({
        name: "测试-公司",
        contactName: "测试-人",
        contactPhone: "123",
        remark: "字".repeat(201),
      }),
    ).toBe("备注不得超过 200 字")
  })

  it("联系人电话拒绝内部空白", () => {
    expect(
      validatePlatformTenantValues({
        name: "测试-公司（测试）",
        contactName: "测试-人",
        contactPhone: "138 0000 0001",
      }),
    ).toBe("联系人电话不能包含空格")
    expect(
      validatePlatformTenantValues({
        name: "测试-公司（测试）",
        contactName: "测试-人",
        contactPhone: "13800000001",
      }),
    ).toBeNull()
  })
})