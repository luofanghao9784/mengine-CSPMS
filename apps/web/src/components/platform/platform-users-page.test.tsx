import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { PlatformUsersPage } from "./platform-users-page"
import type {
  PlatformUserDetail,
  PlatformUserRow,
  PlatformUsersApi,
  PlatformUserTenantCandidatePage,
} from "./platform-users-api"

const NORMAL_ROW: PlatformUserRow = {
  memberId: "m-1",
  tenantId: "t-1",
  tenantName: "测试-甲监理公司（测试）",
  name: "测试-普通员工甲（测试）",
  phoneMasked: "139****0001",
  roleCode: "company_user",
  roleName: "普通用户",
  isOwner: false,
  status: "active",
  createdAt: "2026-01-01T08:00:00.000Z",
  capabilities: {
    canEdit: true,
    canEditGlobalProfile: true,
    canToggle: true,
    canDelete: true,
    canResetPassword: false,
  },
}

const SECOND_ROW: PlatformUserRow = {
  ...NORMAL_ROW,
  memberId: "m-3",
  name: "测试-普通员工乙（测试）",
  phoneMasked: "139****0003",
}

const ADMIN_ROW: PlatformUserRow = {
  memberId: "m-2",
  tenantId: "t-1",
  tenantName: "测试-甲监理公司（测试）",
  name: "测试-主管理员（测试）",
  phoneMasked: "138****0002",
  roleCode: "company_admin",
  roleName: "公司管理员",
  isOwner: true,
  status: "active",
  createdAt: "2026-01-02T08:00:00.000Z",
  capabilities: {
    canEdit: false,
    canEditGlobalProfile: false,
    canToggle: false,
    canDelete: false,
    canResetPassword: true,
  },
}

const NORMAL_DETAIL: PlatformUserDetail = {
  ...NORMAL_ROW,
  memberActive: true,
  updatedAt: "2026-01-01T09:00:00.000Z",
  companyCount: 1,
}

const TENANT_A = { id: "t-1", name: "测试-甲监理公司（测试）", isActive: true }
const TENANT_B = { id: "t-2", name: "测试-乙监理公司（测试）", isActive: true }
const TENANT_INACTIVE = { id: "t-3", name: "测试-停用公司（测试）", isActive: false }

function tenantPage(
  items: PlatformUserTenantCandidatePage["items"],
  page: number,
  total: number,
  pageSize = 20,
): PlatformUserTenantCandidatePage {
  return { items, total, page, pageSize }
}

function createHarness(overrides: Partial<PlatformUsersApi> = {}) {
  const list = vi.fn().mockResolvedValue({
    ok: true,
    data: { items: [NORMAL_ROW, ADMIN_ROW], total: 2, page: 1, pageSize: 10 },
  })
  const detail = vi.fn().mockResolvedValue({ ok: true, data: NORMAL_DETAIL })
  const create = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      member: { ...NORMAL_DETAIL, name: "测试-新用户（测试）" },
      temporaryPassword: "TestOnlyCreatePass2345",
    },
  })
  const update = vi.fn().mockResolvedValue({ ok: true, data: NORMAL_DETAIL })
  const activate = vi.fn().mockResolvedValue({
    ok: true,
    data: { ...NORMAL_DETAIL, status: "active", accountDisabled: false },
  })
  const deactivate = vi.fn().mockResolvedValue({
    ok: true,
    data: { ...NORMAL_DETAIL, status: "inactive", accountDisabled: false },
  })
  const remove = vi.fn().mockResolvedValue({ ok: true, data: undefined })
  const resetPassword = vi.fn().mockResolvedValue({
    ok: true,
    data: { temporaryPassword: "TestOnlyResetPass2345", affectsOtherCompanies: true },
  })
  const batchDelete = vi.fn().mockResolvedValue({
    ok: true,
    data: { results: [{ memberId: "m-1", ok: true }] },
  })
  const listTenantCandidates = vi.fn().mockResolvedValue({
    ok: true,
    data: tenantPage([TENANT_A, TENANT_INACTIVE], 1, 2),
  })

  const api: PlatformUsersApi = {
    list,
    detail,
    create,
    update,
    activate,
    deactivate,
    remove,
    resetPassword,
    batchDelete,
    listTenantCandidates,
    ...overrides,
  }
  const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
  return {
    api,
    list: asMock(api.list),
    detail: asMock(api.detail),
    create: asMock(api.create),
    update: asMock(api.update),
    activate: asMock(api.activate),
    deactivate: asMock(api.deactivate),
    remove: asMock(api.remove),
    resetPassword: asMock(api.resetPassword),
    batchDelete: asMock(api.batchDelete),
    listTenantCandidates: asMock(api.listTenantCandidates),
  }
}

async function renderPage(overrides: Partial<PlatformUsersApi> = {}) {
  const harness = createHarness(overrides)
  const view = render(<PlatformUsersPage api={harness.api} />)
  await screen.findByText(NORMAL_ROW.name)
  return { ...harness, view }
}

function renderPageWithHarness(harness: ReturnType<typeof createHarness>) {
  render(<PlatformUsersPage api={harness.api} />)
  return harness
}

describe("PlatformUsersPage 列表", () => {
  it("列序为勾选、姓名、手机号、角色、所属公司、创建时间、操作，手机号只显示后端掩码", async () => {
    await renderPage()
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent?.trim() ?? "")
    expect(headers).toEqual(["", "姓名", "手机号", "角色", "所属公司", "创建时间", "操作"])

    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    expect(within(row).getByText(NORMAL_ROW.phoneMasked)).toBeInTheDocument()
    expect(within(row).getByText(NORMAL_ROW.tenantName)).toBeInTheDocument()
    expect(within(row).getByText("普通用户")).toBeInTheDocument()
    expect(within(row).getByText("启用")).toBeInTheDocument()
    expect(screen.queryByText("13900000001")).not.toBeInTheDocument()
  })

  it("仅姓名筛选：回车与「查询」都只提交姓名条件", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const input = screen.getByRole("searchbox", { name: "姓名" })

    await user.type(input, "测试-普通员工甲（测试）{Enter}")
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 10,
        name: "测试-普通员工甲（测试）",
      })
    })

    await user.clear(input)
    await user.type(input, "测试-主管理员（测试）")
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 10,
        name: "测试-主管理员（测试）",
      })
    })
  })

  it("管理员行只有重置密码入口，没有编辑/停用/删除，勾选框禁用且全选跳过", async () => {
    const user = userEvent.setup()
    await renderPage()

    const adminRow = screen.getByText(ADMIN_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    expect(within(adminRow).getByRole("button", { name: /重置密码/u })).toBeInTheDocument()
    expect(within(adminRow).queryByRole("button", { name: /编辑/u })).not.toBeInTheDocument()
    expect(within(adminRow).queryByRole("button", { name: /删除/u })).not.toBeInTheDocument()
    expect(
      within(adminRow).queryByRole("button", { name: /停用/u }),
    ).not.toBeInTheDocument()
    expect(within(adminRow).getByRole("checkbox", { name: "选择 测试-主管理员（测试）" })).toHaveAttribute(
      "aria-disabled",
      "true",
    )

    await user.click(screen.getByRole("checkbox", { name: "全选当前页" }))
    expect(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" })).toBeChecked()
    expect(screen.getByRole("checkbox", { name: "选择 测试-主管理员（测试）" })).not.toBeChecked()
    expect(screen.getByRole("toolbar", { name: "批量操作" }).querySelector("b")).toHaveTextContent(/^已选 1 项$/u)
  })

  it("筛选和翻页都会清空选择，避免误删隐藏行", async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    harness.list.mockResolvedValue({
      ok: true,
      data: { items: [NORMAL_ROW], total: 11, page: 1, pageSize: 10 },
    })
    renderPageWithHarness(harness)
    await screen.findByText(NORMAL_ROW.name)
    harness.list.mockResolvedValue({
      ok: true,
      data: { items: [SECOND_ROW], total: 11, page: 2, pageSize: 10 },
    })

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" }))
    expect(screen.getByRole("toolbar", { name: "批量操作" }).querySelector("b")).toHaveTextContent(/^已选 1 项$/u)
    await user.click(screen.getByRole("button", { name: "第 2 页" }))
    await screen.findByText(SECOND_ROW.name)
    expect(screen.queryByRole("toolbar", { name: "批量操作" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" }))
    await user.type(screen.getByRole("searchbox", { name: "姓名" }), "测试")
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(screen.queryByRole("toolbar", { name: "批量操作" })).not.toBeInTheDocument()
    })
  })

  it("删除末页最后一行后自动回到有效页", async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    harness.list.mockImplementation(
      async (params: { page: number; pageSize: number; name?: string }) =>
        params.page === 1
          ? {
              ok: true as const,
              data: { items: [NORMAL_ROW], total: 11, page: 1, pageSize: 10 },
            }
          : {
              ok: true as const,
              data: { items: [SECOND_ROW], total: 11, page: 2, pageSize: 10 },
            },
    )
    render(<PlatformUsersPage api={harness.api} />)
    await screen.findByText(NORMAL_ROW.name)
    await user.click(screen.getByRole("button", { name: "第 2 页" }))
    await screen.findByText(SECOND_ROW.name)

    const row = screen.getByText(SECOND_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /删除/u }))
    expect(screen.getByRole("heading", { name: "删除用户" })).toBeInTheDocument()
    expect(screen.getByText(/删除后该账号在所有公司的登录会话都会被登出/u)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(harness.remove).toHaveBeenCalledWith("m-3")
    })
    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1 }),
      )
    })
  })

  it("加载失败显示错误与重试，重试成功后显示列表", async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    harness.list
      .mockResolvedValueOnce({ ok: false, error: { message: "列表暂时不可用" } })
      .mockResolvedValueOnce({
        ok: true,
        data: { items: [NORMAL_ROW], total: 1, page: 1, pageSize: 10 },
      })
    render(<PlatformUsersPage api={harness.api} />)

    expect(await screen.findByText("列表暂时不可用")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "重试" }))
    expect(await screen.findByText(NORMAL_ROW.name)).toBeInTheDocument()
  })

  it("空列表显示空态文案", async () => {
    const harness = createHarness()
    harness.list.mockResolvedValue({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    })
    render(<PlatformUsersPage api={harness.api} />)
    expect(await screen.findByText("暂无用户")).toBeInTheDocument()
    expect(screen.getByText("当前筛选条件下没有用户，可调整姓名后重试。")).toBeInTheDocument()
  })
})

describe("PlatformUsersPage 添加用户", () => {
  it("姓名缺失用 PC-48 B4 文案；公司必选；可加载更多公司；口令只在弹窗内存里", async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    harness.list.mockResolvedValue({
      ok: true,
      data: { items: [NORMAL_ROW], total: 11, page: 1, pageSize: 10 },
    })
    harness.listTenantCandidates
      .mockResolvedValueOnce({ ok: true, data: tenantPage([TENANT_A], 1, 21) })
      .mockResolvedValueOnce({ ok: true, data: tenantPage([TENANT_B], 2, 21) })
    renderPageWithHarness(harness)
    await screen.findByText(NORMAL_ROW.name)
    await user.click(screen.getByRole("button", { name: "添加用户" }))

    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByText("请填写真实姓名")).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText(/登录手机号/u)).toHaveFocus())
    expect(harness.create).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText(/真实姓名/u), "测试-新用户（测试）")
    await user.type(screen.getByLabelText(/登录手机号/u), "13900000009")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByText("请选择所属公司")).toBeInTheDocument()

    expect(screen.getAllByRole("button", { name: TENANT_A.name }).length).toBeGreaterThan(0)
    await user.click(screen.getByRole("button", { name: "加载更多" }))
    expect(await screen.findByRole("button", { name: TENANT_B.name })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: TENANT_B.name }))
    await user.click(screen.getByRole("button", { name: "保存" }))

    await screen.findByRole("heading", { name: "临时口令（仅显示一次）" })
    expect(screen.getByTestId("one-time-password")).toHaveTextContent(
      "TestOnlyCreatePass2345",
    )
    expect(screen.getByText(/首次登录时会被要求立即修改密码/u)).toBeInTheDocument()
    expect(harness.create).toHaveBeenCalledTimes(1)
    expect(harness.create).toHaveBeenCalledWith({
      tenantId: "t-2",
      phone: "13900000009",
      name: "测试-新用户（测试）",
      roleCode: "company_user",
      active: true,
    })

    expect(window.location.search).not.toContain("TestOnlyCreatePass2345")
    expect(window.localStorage.getItem("TestOnlyCreatePass2345")).toBeNull()
    expect(window.sessionStorage.getItem("TestOnlyCreatePass2345")).toBeNull()
    expect(JSON.stringify(window.localStorage)).not.toContain("TestOnlyCreatePass2345")
    expect(JSON.stringify(window.sessionStorage)).not.toContain("TestOnlyCreatePass2345")

    await user.click(screen.getByRole("button", { name: "我已记录" }))
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "临时口令（仅显示一次）" }),
      ).not.toBeInTheDocument()
    })
    expect(screen.queryByText("TestOnlyCreatePass2345")).not.toBeInTheDocument()
  })

  it("手机号长度与内部空白校验与后端一致；重复提交只发一次请求", async () => {
    const user = userEvent.setup()
    let resolveCreate: ((value: unknown) => void) | undefined
    const create = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )
    const harness = await renderPage({ create: create as unknown as PlatformUsersApi["create"] })
    await user.click(screen.getByRole("button", { name: "添加用户" }))
    await user.type(screen.getByLabelText(/真实姓名/u), "测试-新用户（测试）")
    await user.type(screen.getByLabelText(/登录手机号/u), "12")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByText("手机号长度需在 3–20 位")).toBeInTheDocument()

    await user.clear(screen.getByLabelText(/登录手机号/u))
    await user.type(screen.getByLabelText(/登录手机号/u), "139 0000 0009")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByText("手机号不能包含空格")).toBeInTheDocument()
    expect(screen.queryByLabelText(/身份证/u)).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText(/登录手机号/u))
    await user.type(screen.getByLabelText(/登录手机号/u), "13900000009")
    await user.click(screen.getByRole("button", { name: TENANT_A.name }))
    await user.click(screen.getByRole("button", { name: "保存" }))
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(harness.create).toHaveBeenCalledTimes(1)

    resolveCreate?.({
      ok: true,
      data: {
        member: { ...NORMAL_DETAIL, name: "测试-新用户（测试）" },
        temporaryPassword: "TestOnlyCreatePass2345",
      },
    })
  })

  it("创建时粘贴掩码手机号被拒绝，不调用 create", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    await user.click(screen.getByRole("button", { name: "添加用户" }))

    await user.type(await screen.findByLabelText(/真实姓名/u), "测试-新用户（测试）")
    await user.type(screen.getByLabelText(/登录手机号/u), "139****0001")
    await user.click(await screen.findByRole("button", { name: TENANT_A.name }))
    await user.click(screen.getByRole("button", { name: "保存" }))

    expect(await screen.findByText("请填写新手机号，不要提交掩码")).toBeInTheDocument()
    expect(harness.create).not.toHaveBeenCalled()
  })
})

describe("PlatformUsersPage 编辑用户", () => {
  it("打开先拉详情；手机号占位显示掩码，输入掩码被拦截；留空不改手机号", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))

    const phoneInput = await screen.findByLabelText(/登录手机号/u)
    expect(harness.detail).toHaveBeenCalledWith("m-1")
    expect(phoneInput).toHaveValue("")
    expect(phoneInput).toHaveAttribute("placeholder", expect.stringContaining("139****0001"))

    await user.type(phoneInput, "139****0011")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByText("请填写新手机号，不要提交掩码")).toBeInTheDocument()
    expect(harness.update).not.toHaveBeenCalled()

    await user.clear(phoneInput)
    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-普通员工甲改（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledWith("m-1", {
        name: "测试-普通员工甲改（测试）",
        updatedAt: NORMAL_DETAIL.updatedAt,
        rowSnapshot: { roleCode: "company_user", active: true },
      })
    })
  })

  it("多公司用户改全局资料必须勾选影响确认；只改角色不需要确认", async () => {
    const user = userEvent.setup()
    const multiDetail: PlatformUserDetail = { ...NORMAL_DETAIL, companyCount: 2 }
    const harness = await renderPage({
      detail: vi.fn().mockResolvedValue({ ok: true, data: multiDetail }),
    })
    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))

    const nameInput = await screen.findByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-多公司改名（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("该用户属于多个公司，修改全局资料需确认后重试"),
    ).toBeInTheDocument()
    expect(harness.update).not.toHaveBeenCalled()

    await user.click(
      screen.getByRole("checkbox", { name: "我知道资料将影响该账号的全部公司" }),
    )
    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledWith(
        "m-1",
        expect.objectContaining({
          name: "测试-多公司改名（测试）",
          acknowledgeGlobalEffect: true,
        }),
      )
    })
  })

  it("409「请刷新」显示刷新按钮，刷新后可用最新版本重新保存", async () => {
    const user = userEvent.setup()
    const refreshedDetail: PlatformUserDetail = {
      ...NORMAL_DETAIL,
      name: "测试-外部改名（测试）",
      updatedAt: "2026-01-03T09:00:00.000Z",
    }
    const detail = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: NORMAL_DETAIL })
      .mockResolvedValueOnce({ ok: true, data: refreshedDetail })
    const update = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "MEMBER_UPDATE_CONFLICT", message: "请刷新" },
      })
      .mockResolvedValueOnce({ ok: true, data: refreshedDetail })
    const harness = await renderPage({
      detail,
      update,
    })
    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))

    const nameInput = await screen.findByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-我要保存（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(await screen.findByText("已刷新为最新资料，请确认后重新保存。")).toBeInTheDocument()
    expect(harness.detail).toHaveBeenCalledTimes(2)

    await user.clear(screen.getByLabelText(/真实姓名/u))
    await user.type(screen.getByLabelText(/真实姓名/u), "测试-我要保存（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(update).toHaveBeenLastCalledWith(
        "m-1",
        expect.objectContaining({
          name: "测试-我要保存（测试）",
          updatedAt: refreshedDetail.updatedAt,
        }),
      )
    })
  })

  it("冲突刷新后只保留操作者改过的字段，不把未改的角色写回旧值", async () => {
    const user = userEvent.setup()
    const refreshedDetail: PlatformUserDetail = {
      ...NORMAL_DETAIL,
      roleCode: "company_readonly",
      roleName: "只读用户",
      updatedAt: "2026-01-04T09:00:00.000Z",
    }
    const detail = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: NORMAL_DETAIL })
      .mockResolvedValueOnce({ ok: true, data: refreshedDetail })
    const update = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "MEMBER_UPDATE_CONFLICT", message: "请刷新" },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { ...refreshedDetail, name: "测试-只改姓名（测试）" },
      })
    await renderPage({ detail, update })
    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))

    const nameInput = await screen.findByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-只改姓名（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(await screen.findByText("已刷新为最新资料，请确认后重新保存。")).toBeInTheDocument()
    // 角色没有被操作者改过，从最新详情回填为只读；姓名保留操作者输入。
    expect(screen.getByRole("radio", { name: "只读用户" })).toBeChecked()
    expect(screen.getByLabelText(/真实姓名/u)).toHaveValue("测试-只改姓名（测试）")

    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(update).toHaveBeenCalledTimes(2)
    })
    const secondPayload = update.mock.calls[1]?.[1] as Record<string, unknown>
    expect(secondPayload).toEqual({
      name: "测试-只改姓名（测试）",
      updatedAt: refreshedDetail.updatedAt,
      rowSnapshot: { roleCode: "company_readonly", active: true },
    })
    expect(secondPayload).not.toHaveProperty("roleCode")
  })

  it("撞号 409 显示「手机号已存在」", async () => {
    const user = userEvent.setup()
    await renderPage({
      update: vi.fn().mockResolvedValue({
        ok: false,
        error: { code: "MEMBER_PHONE_EXISTS", message: "手机号已存在" },
      }),
    })
    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))
    await user.type(await screen.findByLabelText(/登录手机号/u), "13900000099")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByText("手机号已存在")).toBeInTheDocument()
  })

  it("账号被全局停用时启用需确认：先 activate 再允许继续保存", async () => {
    const user = userEvent.setup()
    const disabledDetail: PlatformUserDetail = {
      ...NORMAL_DETAIL,
      status: "inactive",
      memberActive: false,
      capabilities: { ...NORMAL_DETAIL.capabilities, canDelete: false },
    }
    const enabledDetail: PlatformUserDetail = { ...NORMAL_DETAIL, status: "active" }
    const detail = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: disabledDetail })
      .mockResolvedValueOnce({ ok: true, data: enabledDetail })
    const update = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "ACCOUNT_DISABLED", message: "账号已被全局停用，确需启用请确认后重试" },
      })
      .mockResolvedValueOnce({ ok: true, data: enabledDetail })
    const activate = vi.fn().mockResolvedValue({ ok: true, data: enabledDetail })
    await renderPage({ detail, update, activate })

    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))
    const dialog = await screen.findByRole("dialog")
    expect(await within(dialog).findByRole("radio", { name: "停用" })).toBeChecked()
    await user.click(within(dialog).getByText("启用", { selector: "label" }))
    const nameInput = within(dialog).getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "（测试）启用并改名")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("该账号已被全局停用，确需启用请确认"),
    ).toBeInTheDocument()
    expect(update).toHaveBeenNthCalledWith(1, "m-1", {
      name: "（测试）启用并改名",
      active: true,
      updatedAt: disabledDetail.updatedAt,
      rowSnapshot: { roleCode: "company_user", active: false },
    })

    await user.click(screen.getByRole("button", { name: "确认启用账号" }))
    await waitFor(() => {
      expect(activate).toHaveBeenCalledWith("m-1", { confirmEnableAccount: true })
    })
    expect(await screen.findByText("账号已启用，请继续保存其他修改。")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(update).toHaveBeenCalledTimes(2)
    })
  })

  it("公司停用但关系仍启用时，选「停用」保存必须提交 active:false，rowSnapshot 仍按整体状态", async () => {
    const user = userEvent.setup()
    const disabledTenantDetail: PlatformUserDetail = {
      ...NORMAL_DETAIL,
      status: "inactive",
      memberActive: true,
    }
    const harness = await renderPage({
      detail: vi.fn().mockResolvedValue({ ok: true, data: disabledTenantDetail }),
    })
    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))

    const nameInput = await screen.findByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-停用关系（测试）")
    await user.click(screen.getByRole("radio", { name: "停用" }))
    await user.click(screen.getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    expect(harness.update).toHaveBeenCalledWith("m-1", {
      name: "测试-停用关系（测试）",
      active: false,
      updatedAt: disabledTenantDetail.updatedAt,
      rowSnapshot: { roleCode: "company_user", active: false },
    })
  })

  it("公司停用且关系已停用时，只改姓名不误提交顶层 active", async () => {
    const user = userEvent.setup()
    const inactiveMemberDetail: PlatformUserDetail = {
      ...NORMAL_DETAIL,
      status: "inactive",
      memberActive: false,
    }
    const harness = await renderPage({
      detail: vi.fn().mockResolvedValue({ ok: true, data: inactiveMemberDetail }),
    })
    const row = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(row)).getByRole("button", { name: /编辑/u }))

    const nameInput = await screen.findByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-只改姓名（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    const payload = harness.update.mock.calls[0]?.[1] as Record<string, unknown>
    expect(payload).toEqual({
      name: "测试-只改姓名（测试）",
      updatedAt: inactiveMemberDetail.updatedAt,
      rowSnapshot: { roleCode: "company_user", active: false },
    })
    expect(payload).not.toHaveProperty("active")
  })
})

describe("PlatformUsersPage 批量删除与重置密码", () => {
  it("部分失败按行展示成功/失败原因，失败项保留选中", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({
      list: vi.fn().mockResolvedValue({
        ok: true,
        data: { items: [NORMAL_ROW, SECOND_ROW], total: 2, page: 1, pageSize: 10 },
      }),
      batchDelete: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          results: [
            { memberId: "m-1", ok: true },
            { memberId: "m-3", ok: false, message: "成员不存在" },
          ],
        },
      }),
    })

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" }))
    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" }))
    await user.click(screen.getByRole("button", { name: "删除选中" }))
    expect(screen.getByRole("heading", { name: "删除选中用户" })).toBeInTheDocument()
    expect(screen.getByText(/删除后这些账号在所有公司的登录会话都会被登出/u)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "删除 2 项" }))

    expect(await screen.findByText("批量删除结果：成功 1 项，失败 1 项。")).toBeInTheDocument()
    const resultDialog = screen.getByTestId("batch-delete-dialog")
    expect(within(resultDialog).getByText("测试-普通员工乙（测试）")).toBeInTheDocument()
    expect(within(resultDialog).getByText("：成员不存在")).toBeInTheDocument()
    expect(harness.batchDelete).toHaveBeenCalledTimes(1)
    expect(harness.batchDelete).toHaveBeenCalledWith(["m-1", "m-3"])

    await user.click(screen.getByRole("button", { name: "关闭" }))
    expect(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" })).toBeChecked()
    expect(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" })).not.toBeChecked()
    expect(screen.getByRole("toolbar", { name: "批量操作" }).querySelector("b")).toHaveTextContent(/^已选 1 项$/u)
  })

  it("部分失败后列表刷新仍可删除的失败行保持勾选", async () => {
    const user = userEvent.setup()
    let listCalls = 0
    const harness = await renderPage({
      list: vi.fn().mockImplementation(async () => {
        listCalls += 1
        // 刷新后成功行已从列表消失，失败行仍是可删除的活跃成员（模拟瞬时失败）。
        const items = listCalls === 1 ? [NORMAL_ROW, SECOND_ROW] : [SECOND_ROW]
        return {
          ok: true as const,
          data: { items, total: items.length, page: 1, pageSize: 10 },
        }
      }),
      batchDelete: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          results: [
            { memberId: "m-1", ok: true },
            { memberId: "m-3", ok: false, message: "删除失败，请稍后重试" },
          ],
        },
      }),
    })

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" }))
    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" }))
    await user.click(screen.getByRole("button", { name: "删除选中" }))
    await user.click(screen.getByRole("button", { name: "删除 2 项" }))
    expect(await screen.findByText("批量删除结果：成功 1 项，失败 1 项。")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "关闭" }))

    await waitFor(() => {
      expect(harness.list).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" })).toBeChecked()
    expect(screen.queryByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" })).not.toBeInTheDocument()
    expect(screen.getByRole("toolbar", { name: "批量操作" }).querySelector("b")).toHaveTextContent(/^已选 1 项$/u)
  })

  it("部分失败后失败行已不可删时不再勾选，工具条回到提示", async () => {
    const user = userEvent.setup()
    const inactiveSecond: PlatformUserRow = {
      ...SECOND_ROW,
      status: "inactive",
      capabilities: {
        ...SECOND_ROW.capabilities,
        canDelete: false,
        canEdit: false,
        canToggle: false,
      },
    }
    let listCalls = 0
    const harness = await renderPage({
      list: vi.fn().mockImplementation(async () => {
        listCalls += 1
        // 刷新后失败行仍在当前页，但已被停用/删除，不能再勾选重试。
        const items = listCalls === 1 ? [NORMAL_ROW, SECOND_ROW] : [NORMAL_ROW, inactiveSecond]
        return {
          ok: true as const,
          data: { items, total: items.length, page: 1, pageSize: 10 },
        }
      }),
      batchDelete: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          results: [
            { memberId: "m-1", ok: true },
            { memberId: "m-3", ok: false, message: "该成员已停用或已删除" },
          ],
        },
      }),
    })

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" }))
    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" }))
    await user.click(screen.getByRole("button", { name: "删除选中" }))
    await user.click(screen.getByRole("button", { name: "删除 2 项" }))
    expect(await screen.findByText("批量删除结果：成功 1 项，失败 1 项。")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "关闭" }))

    await waitFor(() => {
      expect(harness.list).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" })).not.toBeChecked()
    expect(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" })).not.toBeChecked()
    expect(screen.queryByRole("toolbar", { name: "批量操作" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除选中" })).not.toBeInTheDocument()
  })

  it("编辑使已勾选行移出当前筛选后，批量删除只提交仍可见的勾选行", async () => {
    const user = userEvent.setup()
    let visibleRows: PlatformUserRow[] = [NORMAL_ROW, SECOND_ROW]
    const renamedDetail: PlatformUserDetail = {
      ...NORMAL_DETAIL,
      name: "测试-改名后不再匹配（测试）",
    }
    const harness = createHarness({
      list: vi.fn().mockImplementation(async () => ({
        ok: true as const,
        data: { items: visibleRows, total: visibleRows.length, page: 1, pageSize: 10 },
      })),
      update: vi.fn().mockImplementation(async () => {
        visibleRows = [SECOND_ROW]
        return { ok: true as const, data: renamedDetail }
      }),
      batchDelete: vi.fn().mockResolvedValue({
        ok: true as const,
        data: { results: [{ memberId: "m-3", ok: true }] },
      }),
    })
    renderPageWithHarness(harness)
    await screen.findByText(NORMAL_ROW.name)

    await user.type(screen.getByRole("searchbox", { name: "姓名" }), "测试")
    await user.click(screen.getByRole("button", { name: "查询" }))
    await screen.findByText(SECOND_ROW.name)

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" }))
    const normalRow = screen.getByText(NORMAL_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(openActions(within(normalRow)).getByRole("button", { name: /编辑/u }))
    const nameInput = await screen.findByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, renamedDetail.name)
    await user.click(screen.getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(screen.queryByText(NORMAL_ROW.name)).not.toBeInTheDocument()
    })
    // 甲已不在当前列表，勾选集合随之收敛，不能再用旧记录提交。
    expect(screen.queryByRole("toolbar", { name: "批量操作" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工乙（测试）" }))
    await user.click(screen.getByRole("button", { name: "删除选中" }))
    await user.click(screen.getByRole("button", { name: "删除 1 项" }))
    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledWith(["m-3"])
    })
  })

  it("批量删除整体失败不假设任何行成功，只提示刷新核对", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({
      batchDelete: vi.fn().mockResolvedValue({
        ok: false,
        error: { message: "数据库不可用" },
      }),
    })
    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" }))
    await user.click(screen.getByRole("button", { name: "删除选中" }))
    await user.click(screen.getByRole("button", { name: "删除 1 项" }))

    expect(
      await screen.findByText(
        "批量删除请求失败，未确认任何行被删除，请刷新列表核对真实状态后重试。",
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/批量删除结果：成功 1 项/u)).not.toBeInTheDocument()
    expect(harness.list.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it("批量删除确认按钮重复点击只发一次请求", async () => {
    const user = userEvent.setup()
    let resolveBatch: ((value: unknown) => void) | undefined
    const batchDelete = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBatch = resolve
        }),
    )
    const harness = await renderPage({
      batchDelete: batchDelete as unknown as PlatformUsersApi["batchDelete"],
    })
    await user.click(screen.getByRole("checkbox", { name: "选择 测试-普通员工甲（测试）" }))
    await user.click(screen.getByRole("button", { name: "删除选中" }))
    const confirmButton = screen.getByRole("button", { name: "删除 1 项" })
    fireEvent.click(confirmButton)
    fireEvent.click(confirmButton)
    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledTimes(1)
    })
    resolveBatch?.({ ok: true, data: { results: [{ memberId: "m-1", ok: true }] } })
  })

  it("重置密码显示一次性口令与多公司提示，关闭后不可找回", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const adminRow = screen.getByText(ADMIN_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(within(adminRow).getByRole("button", { name: /重置密码/u }))

    expect(screen.getByRole("heading", { name: "重置密码" })).toBeInTheDocument()
    expect(
      screen.getByText(/重置后该账号在其所有公司的现有登录都会失效/u),
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "确认重置" }))

    await screen.findByRole("heading", { name: "临时口令（仅显示一次）" })
    expect(screen.getByTestId("one-time-password")).toHaveTextContent(
      "TestOnlyResetPass2345",
    )
    expect(screen.getByText("该账号属于多个公司，其他公司也会受影响。")).toBeInTheDocument()
    expect(harness.resetPassword).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole("button", { name: "我已记录" }))
    await waitFor(() => {
      expect(screen.queryByText("TestOnlyResetPass2345")).not.toBeInTheDocument()
    })
  })

  it("重置密码取消不发请求", async () => {
    const user = userEvent.setup()
    const harness = await renderPage()
    const adminRow = screen.getByText(ADMIN_ROW.name).closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(within(adminRow).getByRole("button", { name: /重置密码/u }))
    await user.click(screen.getByRole("button", { name: "取消" }))
    expect(harness.resetPassword).not.toHaveBeenCalled()
  })
})
