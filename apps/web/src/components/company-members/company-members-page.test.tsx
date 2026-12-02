import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { CompanyMembersPage, roleOptionsFor, validateMemberCreate } from "./company-members-page"
import type {
  CompanyMemberRow,
  CompanyMembersApi,
  CompanyMembersList,
} from "./types"

const OWNER_ROW: CompanyMemberRow = {
  id: "m-owner",
  employeeCode: "YG0001",
  name: "测试-主管理员（演示）",
  roleCode: "company_admin",
  roleName: "公司管理员",
  phoneMasked: "199****0001",
  isOwner: true,
  status: "active",
  isSelf: false,
  createdAt: "2026-01-01T08:00:00.000Z",
}

const SELF_ROW: CompanyMemberRow = {
  id: "m-self",
  employeeCode: "YG0002",
  name: "测试-本人（演示）",
  roleCode: "company_user",
  roleName: "普通用户",
  phoneMasked: "199****0002",
  isOwner: false,
  status: "active",
  isSelf: true,
  createdAt: "2026-01-02T08:00:00.000Z",
}

const MEMBER_ROW: CompanyMemberRow = {
  id: "m-user",
  employeeCode: "YG0003",
  name: "测试-普通成员（演示）",
  roleCode: "company_user",
  roleName: "普通用户",
  phoneMasked: "199****0003",
  isOwner: false,
  status: "active",
  isSelf: false,
  createdAt: "2026-01-03T08:00:00.000Z",
}

const ADMIN_ROW: CompanyMemberRow = {
  id: "m-admin",
  employeeCode: "YG0004",
  name: "测试-副管理员（演示）",
  roleCode: "company_admin",
  roleName: "公司管理员",
  phoneMasked: "199****0004",
  isOwner: false,
  status: "active",
  isSelf: false,
  createdAt: "2026-01-04T08:00:00.000Z",
}

function listBody(
  items: CompanyMemberRow[],
  viewer: CompanyMembersList["viewer"] = { isOwner: true, canManage: true },
): CompanyMembersList {
  return { items, total: items.length, page: 1, pageSize: 10, viewer }
}

function createApi(items: CompanyMemberRow[], viewer?: CompanyMembersList["viewer"]): {
  api: CompanyMembersApi
  create: ReturnType<typeof vi.fn>
  setRole: ReturnType<typeof vi.fn>
  setActive: ReturnType<typeof vi.fn>
  resetPassword: ReturnType<typeof vi.fn>
} {
  const create = vi.fn().mockResolvedValue({
    ok: true,
    data: { ...MEMBER_ROW, temporaryPassword: "测试-临时口令-ABCD1234" },
  })
  const setRole = vi.fn().mockResolvedValue({ ok: true, data: MEMBER_ROW })
  const setActive = vi.fn().mockResolvedValue({ ok: true, data: USER_INACTIVE })
  const resetPassword = vi.fn().mockResolvedValue({
    ok: true,
    data: { temporaryPassword: "测试-重置口令-EFGH5678" },
  })
  const api: CompanyMembersApi = {
    list: vi.fn().mockResolvedValue({ ok: true, data: listBody(items, viewer) }),
    create,
    setRole,
    setActive,
    resetPassword,
  }
  return { api, create, setRole, setActive, resetPassword }
}

const USER_INACTIVE: CompanyMemberRow = { ...MEMBER_ROW, status: "inactive" }

async function renderPage(options: {
  items: CompanyMemberRow[]
  canManage: boolean
  viewer?: CompanyMembersList["viewer"]
}) {
  const harness = createApi(options.items, options.viewer)
  render(<CompanyMembersPage canManage={options.canManage} api={harness.api} />)
  await waitFor(() => {
    expect(screen.getByText(options.items[0]?.name ?? "")).toBeInTheDocument()
  })
  return harness
}

describe("CompanyMembersPage 列表与操作显隐", () => {
  it("正向：有 manage 权限时普通成员行可改角色、可停用；自己与主管理员行锁定", async () => {
    await renderPage({
      items: [OWNER_ROW, SELF_ROW, MEMBER_ROW],
      canManage: true,
    })

    const memberRow = screen.getByText("测试-普通成员（演示）").closest("tr")
    expect(memberRow).not.toBeNull()
    expect(within(memberRow as HTMLElement).getByRole("button", { name: "停用" })).toBeInTheDocument()
    expect(
      within(memberRow as HTMLElement).getByRole("combobox", { name: "修改 测试-普通成员（演示） 的角色" }),
    ).toBeInTheDocument()
    expect(
      within(memberRow as HTMLElement).getByRole("button", { name: "重置 测试-普通成员（演示） 的密码" }),
    ).toBeInTheDocument()

    const selfRow = screen.getByText("测试-本人（演示）").closest("tr")
    expect(within(selfRow as HTMLElement).queryByRole("button", { name: "停用" })).not.toBeInTheDocument()
    expect(within(selfRow as HTMLElement).queryByRole("combobox")).not.toBeInTheDocument()
    expect(within(selfRow as HTMLElement).queryByRole("button", { name: /重置 .* 的密码/ })).not.toBeInTheDocument()

    const ownerRow = screen.getByText("测试-主管理员（演示）").closest("tr")
    expect(within(ownerRow as HTMLElement).queryByRole("button", { name: "停用" })).not.toBeInTheDocument()
    expect(within(ownerRow as HTMLElement).queryByRole("combobox")).not.toBeInTheDocument()
    expect(within(ownerRow as HTMLElement).queryByRole("button", { name: /重置 .* 的密码/ })).not.toBeInTheDocument()

    expect(screen.getByRole("button", { name: "添加账号" })).toBeInTheDocument()
  })

  it("反向：无 manage 权限时不显示添加、改角色与停用按钮", async () => {
    await renderPage({
      items: [OWNER_ROW, SELF_ROW, MEMBER_ROW],
      canManage: false,
      viewer: { isOwner: false, canManage: false },
    })

    expect(screen.queryByRole("button", { name: "添加账号" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "停用" })).not.toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: /修改 .* 的角色/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /重置 .* 的密码/ })).not.toBeInTheDocument()
  })

  it("反向：非主管理员不能改公司管理员，也不能把普通成员提为公司管理员", async () => {
    await renderPage({
      items: [ADMIN_ROW, MEMBER_ROW],
      canManage: true,
      viewer: { isOwner: false, canManage: true },
    })

    const adminRow = screen.getByText("测试-副管理员（演示）").closest("tr")
    expect(within(adminRow as HTMLElement).queryByRole("combobox")).not.toBeInTheDocument()
    expect(within(adminRow as HTMLElement).queryByRole("button", { name: "停用" })).not.toBeInTheDocument()

    const memberRow = screen.getByText("测试-普通成员（演示）").closest("tr")
    expect(
      within(memberRow as HTMLElement).getByRole("combobox", {
        name: "修改 测试-普通成员（演示） 的角色",
      }),
    ).toBeInTheDocument()
    expect(roleOptionsFor(false).map((option) => option.value)).not.toContain("company_admin")
    expect(roleOptionsFor(true).map((option) => option.value)).toContain("company_admin")
  })
})

describe("CompanyMembersPage 新增、重置与停用确认", () => {
  it("正向：新增只填电话与姓名；初始口令由系统生成并只展示一次", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    await user.click(screen.getByRole("button", { name: "添加账号" }))
    expect(screen.queryByLabelText(/^初始密码/)).not.toBeInTheDocument()
    await user.type(screen.getByLabelText(/^电话/), "12")
    await user.type(screen.getByLabelText(/^姓名/), "测试-新成员（演示）")
    await user.click(screen.getByRole("button", { name: "保存" }))

    expect(screen.getByRole("alert")).toHaveTextContent("电话长度需在 3–20 位")
    expect(harness.create).not.toHaveBeenCalled()

    const phone = screen.getByLabelText(/^电话/)
    await user.clear(phone)
    await user.type(phone, "19900000001")
    await user.click(screen.getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledWith({
        phone: "19900000001",
        name: "测试-新成员（演示）",
        roleCode: "company_user",
        isActive: true,
      })
    })
    const dialog = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    expect(within(dialog).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-ABCD1234",
    )
    await user.click(within(dialog).getByRole("button", { name: "我已记录" }))
    expect(screen.queryByRole("dialog", { name: "临时口令（仅显示一次）" })).not.toBeInTheDocument()
  })

  it("正向：重置密码需要确认，返回的一次性口令只展示一次", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    const row = screen.getByText("测试-普通成员（演示）").closest("tr")
    await user.click(
      within(row as HTMLElement).getByRole("button", {
        name: "重置 测试-普通成员（演示） 的密码",
      }),
    )
    const confirm = screen.getByRole("dialog", { name: "重置密码" })
    expect(confirm).toHaveTextContent("现有登录立即失效")
    expect(harness.resetPassword).not.toHaveBeenCalled()

    await user.click(within(confirm).getByRole("button", { name: "确认重置" }))
    await waitFor(() => {
      expect(harness.resetPassword).toHaveBeenCalledWith("m-user")
    })
    const credential = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-重置口令-EFGH5678",
    )
    await user.click(within(credential).getByRole("button", { name: "我已记录" }))
    expect(screen.queryByTestId("one-time-password")).not.toBeInTheDocument()
    expect(screen.queryByText("测试-重置口令-EFGH5678")).not.toBeInTheDocument()
  })

  it("正向：停用需要确认，确认后才调用接口", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    const row = screen.getByText("测试-普通成员（演示）").closest("tr")
    await user.click(within(row as HTMLElement).getByRole("button", { name: "停用" }))
    expect(screen.getByRole("dialog", { name: "停用成员" })).toBeInTheDocument()
    expect(harness.setActive).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: "确认停用" }))
    await waitFor(() => {
      expect(harness.setActive).toHaveBeenCalledWith("m-user", false)
    })
  })

  it("纯函数：电话边界", () => {
    expect(validateMemberCreate({ phone: "12" })).toBe("电话长度需在 3–20 位")
    expect(validateMemberCreate({ phone: "1".repeat(21) })).toBe("电话长度需在 3–20 位")
    expect(validateMemberCreate({ phone: "19900000001" })).toBeNull()
  })
})
