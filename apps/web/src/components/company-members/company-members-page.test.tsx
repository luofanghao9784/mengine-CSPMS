import { openActions } from "@/test/open-actions"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { CompanyMembersPage, roleOptionsFor, validateMemberCreate, validateMemberProfile } from "./company-members-page"
import type {
  CompanyMemberRoleOption,
  CompanyMemberRow,
  CompanyMembersApi,
  CompanyMembersList,
  CompanyMembersListParams,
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
  canDelete: false,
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
  canDelete: false,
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
  canDelete: true,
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
  canDelete: false,
  createdAt: "2026-01-04T08:00:00.000Z",
}

function listBody(
  items: CompanyMemberRow[],
  viewer: CompanyMembersList["viewer"] = { isOwner: true, canManage: true },
): CompanyMembersList {
  return { items, total: items.length, page: 1, pageSize: 10, viewer }
}

function createApi(
  items: CompanyMemberRow[],
  viewer?: CompanyMembersList["viewer"],
  rolesOverride?: CompanyMemberRoleOption[] | "error",
): {
  api: CompanyMembersApi
  list: ReturnType<typeof vi.fn>
  listRoles: ReturnType<typeof vi.fn>
  get: ReturnType<typeof vi.fn>
  updateProfile: ReturnType<typeof vi.fn>
  create: ReturnType<typeof vi.fn>
  setRole: ReturnType<typeof vi.fn>
  setActive: ReturnType<typeof vi.fn>
  resetPassword: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  batchDelete: ReturnType<typeof vi.fn>
  uploadSignature: ReturnType<typeof vi.fn>
  removeSignature: ReturnType<typeof vi.fn>
  getSignature: ReturnType<typeof vi.fn>
} {
  const effectiveViewer = viewer ?? { isOwner: true, canManage: true }
  const roles: CompanyMemberRoleOption[] = [
    { code: "company_admin", name: "公司管理员", assignable: effectiveViewer.isOwner },
    { code: "company_special", name: "特殊用户", assignable: effectiveViewer.canManage },
    { code: "company_user", name: "普通用户", assignable: effectiveViewer.canManage },
    { code: "company_readonly", name: "只读用户", assignable: effectiveViewer.canManage },
  ]
  const listRoles =
    rolesOverride === "error"
      ? vi.fn().mockResolvedValue({
          ok: false,
          error: { message: "角色列表加载失败（测试）" },
        })
      : vi.fn().mockResolvedValue({ ok: true, data: { roles: rolesOverride ?? roles } })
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
  const remove = vi.fn().mockImplementation(async (memberId: string) => ({
    ok: true,
    data: { id: memberId, ok: true },
  }))
  const batchDelete = vi.fn().mockImplementation(async (ids: string[]) => ({
    ok: true,
    data: { results: ids.map((id) => ({ id, ok: true })) },
  }))
  const uploadSignature = vi.fn().mockResolvedValue({
    ok: true,
    data: { hasSignature: true },
  })
  const removeSignature = vi.fn().mockResolvedValue({
    ok: true,
    data: { hasSignature: false },
  })
  const getSignature = vi.fn().mockResolvedValue({
    ok: true,
    data: { blob: new Blob(["测试-电子签名（测试）"], { type: "image/png" }) },
  })
  const list = vi.fn().mockResolvedValue({ ok: true, data: listBody(items, viewer) })
  const get = vi.fn().mockImplementation(async (memberId: string) => {
    const row = items.find((item) => item.id === memberId) ?? MEMBER_ROW
    return {
      ok: true,
      data: {
        ...row,
        idCardLast6: "123456",
        updatedAt: "2026-01-03T08:00:00.000Z",
        hasSignature: false,
        canEditProfile: true,
      },
    }
  })
  const updateProfile = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      ...MEMBER_ROW,
      idCardLast6: "123456",
      updatedAt: "2026-01-05T08:00:00.000Z",
      hasSignature: false,
      canEditProfile: true,
    },
  })
  const api: CompanyMembersApi = {
    listRoles,
    list,
    get,
    updateProfile,
    create,
    setRole,
    setActive,
    resetPassword,
    remove,
    batchDelete,
    uploadSignature,
    removeSignature,
    getSignature,
  }
  return {
    api,
    list,
    listRoles,
    get,
    updateProfile,
    create,
    setRole,
    setActive,
    resetPassword,
    remove,
    batchDelete,
    uploadSignature,
    removeSignature,
    getSignature,
  }
}

const USER_INACTIVE: CompanyMemberRow = { ...MEMBER_ROW, status: "inactive" }

type MemberPageOptions = {
  items: CompanyMemberRow[]
  canManage: boolean
  viewer?: CompanyMembersList["viewer"]
  roles?: CompanyMemberRoleOption[] | "error"
}

function mountPage(options: MemberPageOptions) {
  const harness = createApi(options.items, options.viewer, options.roles)
  render(<CompanyMembersPage canManage={options.canManage} api={harness.api} />)
  return harness
}

async function renderPage(options: MemberPageOptions) {
  const harness = mountPage(options)
  await waitFor(() => {
    expect(screen.getByText(options.items[0]?.name ?? "")).toBeInTheDocument()
  })
  await waitFor(() => {
    expect(harness.listRoles).toHaveBeenCalledTimes(1)
  })
  return harness
}

async function pasteField(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, value: string) {
  await user.click(field)
  await user.paste(value)
}

async function openCreateDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "添加账号" }))
  return screen.findByRole("dialog", { name: "添加账号" })
}

async function submitNewMember(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  phone: string,
  name: string,
) {
  await pasteField(user, within(dialog).getByLabelText(/^电话/), phone)
  await pasteField(user, within(dialog).getByLabelText(/^姓名/), name)
  await user.click(within(dialog).getByRole("button", { name: "保存" }))
}

/** jsdom 没有实现 object URL，用例里用递增的假地址验证预览与释放。 */
function stubObjectUrls() {
  let sequence = 0
  const createObjectURL = vi.fn(() => `blob:测试电子签名-${++sequence}`)
  const revokeObjectURL = vi.fn()
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL })
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL })
  return { createObjectURL, revokeObjectURL }
}

function openMemberActions() {
  const member = screen.getByText(MEMBER_ROW.name).closest<HTMLElement>('[role="row"]')!
  return openActions(within(member))
}

describe("CompanyMembersPage 列表与操作显隐", () => {
  it("正向：有 manage 权限时普通成员行可改角色、可停用；自己与主管理员行锁定", async () => {
    await renderPage({
      items: [OWNER_ROW, SELF_ROW, MEMBER_ROW],
      canManage: true,
    })

    const memberRow = screen.getByText("测试-普通成员（演示）").closest<HTMLElement>('[role="row"]')
    expect(memberRow).not.toBeNull()
    const actions = openActions(within(memberRow as HTMLElement))
    expect(actions.getByRole("button", { name: "停用" })).toBeInTheDocument()
    expect(
      within(memberRow as HTMLElement).getByRole("combobox", { name: "修改 测试-普通成员（演示） 的角色" }),
    ).toBeInTheDocument()
    expect(
      actions.getByRole("button", { name: "重置 测试-普通成员（演示） 的密码" }),
    ).toBeInTheDocument()

    const selfRow = screen.getByText("测试-本人（演示）").closest<HTMLElement>('[role="row"]')
    expect(within(selfRow as HTMLElement).queryByRole("button", { name: "停用" })).not.toBeInTheDocument()
    expect(within(selfRow as HTMLElement).queryByRole("combobox")).not.toBeInTheDocument()
    expect(within(selfRow as HTMLElement).queryByRole("button", { name: /重置 .* 的密码/ })).not.toBeInTheDocument()

    const ownerRow = screen.getByText("测试-主管理员（演示）").closest<HTMLElement>('[role="row"]')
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

    const adminRow = screen.getByText("测试-副管理员（演示）").closest<HTMLElement>('[role="row"]')
    expect(within(adminRow as HTMLElement).queryByRole("combobox")).not.toBeInTheDocument()
    expect(within(adminRow as HTMLElement).queryByRole("button", { name: "停用" })).not.toBeInTheDocument()

    const memberRow = screen.getByText("测试-普通成员（演示）").closest<HTMLElement>('[role="row"]')
    expect(
      within(memberRow as HTMLElement).getByRole("combobox", {
        name: "修改 测试-普通成员（演示） 的角色",
      }),
    ).toBeInTheDocument()
    expect(roleOptionsFor(false).map((option) => option.value)).not.toContain("company_admin")
    expect(roleOptionsFor(true).map((option) => option.value)).toContain("company_admin")
  })

  function memberRoleOptions(isOwner: boolean): MemberPageOptions {
    return {
      items: [MEMBER_ROW],
      canManage: true,
      viewer: { isOwner, canManage: true },
      roles: [
        { code: "company_admin", name: "（测试）接口公司管理员", assignable: isOwner },
        { code: "company_special", name: "（测试）接口特殊用户", assignable: false },
        { code: "company_user", name: "（测试）接口普通用户", assignable: true },
        { code: "company_readonly", name: "（测试）接口只读用户", assignable: true },
      ],
    }
  }

  it("正向：主管理员的改角色下拉来自角色接口，可提交公司管理员", async () => {
    const user = userEvent.setup()
    const harness = await renderPage(memberRoleOptions(true))
    const row = screen.getByText("测试-普通成员（演示）").closest<HTMLElement>('[role="row"]')
    await user.click(
      within(row as HTMLElement).getByRole("combobox", {
        name: "修改 测试-普通成员（演示） 的角色",
      }),
    )
    const names = (await screen.findAllByRole("option")).map((option) => option.textContent)
    expect(names).toEqual(["（测试）接口公司管理员", "（测试）接口普通用户", "（测试）接口只读用户"])
    expect(screen.queryByRole("option", { name: "（测试）接口特殊用户" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "公司管理员" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "特殊用户" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("option", { name: "（测试）接口公司管理员" }))
    await waitFor(() => {
      expect(harness.setRole).toHaveBeenCalledWith("m-user", "company_admin")
    })
    expect(harness.setRole).toHaveBeenCalledTimes(1)
    expect(harness.create).not.toHaveBeenCalled()
  })

  it("正向：主管理员的新增角色下拉来自角色接口，可创建公司管理员", async () => {
    const user = userEvent.setup()
    const harness = mountPage(memberRoleOptions(true))
    await screen.findByText(MEMBER_ROW.name)
    const dialog = await openCreateDialog(user)
    await user.click(within(dialog).getByLabelText(/^员工角色/))
    const names = (await screen.findAllByRole("option")).map((option) => option.textContent)
    expect(names).toEqual(["（测试）接口公司管理员", "（测试）接口普通用户", "（测试）接口只读用户"])
    expect(screen.queryByRole("option", { name: "（测试）接口特殊用户" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "公司管理员" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "特殊用户" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("option", { name: "（测试）接口公司管理员" }))
    await submitNewMember(user, dialog, "19900000011", "测试-新管理员（测试）")
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledWith({
        phone: "19900000011",
        name: "测试-新管理员（测试）",
        roleCode: "company_admin",
        isActive: true,
      })
    })
    expect(harness.create).toHaveBeenCalledTimes(1)
  })

  it("反向：非主管理员的改角色下拉不出现公司管理员", async () => {
    const user = userEvent.setup()
    await renderPage(memberRoleOptions(false))
    const row = screen.getByText("测试-普通成员（演示）").closest<HTMLElement>('[role="row"]')
    await user.click(
      within(row as HTMLElement).getByRole("combobox", {
        name: "修改 测试-普通成员（演示） 的角色",
      }),
    )
    const names = (await screen.findAllByRole("option")).map((option) => option.textContent)
    expect(names).toEqual(["（测试）接口普通用户", "（测试）接口只读用户"])
    expect(screen.queryByRole("option", { name: "（测试）接口公司管理员" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "公司管理员" })).not.toBeInTheDocument()
  })

  it("反向：非主管理员的新增角色下拉不出现公司管理员", async () => {
    const user = userEvent.setup()
    mountPage(memberRoleOptions(false))
    await screen.findByText(MEMBER_ROW.name)
    const dialog = await openCreateDialog(user)
    await user.click(within(dialog).getByLabelText(/^员工角色/))
    const names = (await screen.findAllByRole("option")).map((option) => option.textContent)
    expect(names).toEqual(["（测试）接口普通用户", "（测试）接口只读用户"])
    expect(screen.queryByRole("option", { name: "（测试）接口公司管理员" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "公司管理员" })).not.toBeInTheDocument()
  })

  it("正向：角色筛选项使用接口返回的名称", async () => {
    const user = userEvent.setup()
    await renderPage({
      items: [MEMBER_ROW],
      canManage: true,
      roles: [
        { code: "company_admin", name: "接口公司管理员（测试）", assignable: true },
        { code: "company_special", name: "接口特殊用户（测试）", assignable: true },
        { code: "company_user", name: "接口普通用户（测试）", assignable: true },
        { code: "company_readonly", name: "接口只读用户（测试）", assignable: true },
      ],
    })

    await user.click(screen.getByRole("combobox", { name: "员工角色" }))
    expect(
      await screen.findByRole("option", { name: "接口公司管理员（测试）" }),
    ).toBeInTheDocument()
    expect(screen.getByRole("option", { name: "接口只读用户（测试）" })).toBeInTheDocument()
  })

  it("反向：角色接口失败时非主管理员的可提交下拉仍不出现公司管理员", async () => {
    const user = userEvent.setup()
    await renderPage({
      items: [MEMBER_ROW],
      canManage: true,
      viewer: { isOwner: false, canManage: true },
      roles: "error",
    })

    await user.click(screen.getByRole("button", { name: "添加账号" }))
    const createDialog = await screen.findByRole("dialog", { name: "添加账号" })
    await user.click(within(createDialog).getByLabelText(/^员工角色/))
    expect(await screen.findByRole("option", { name: "普通用户" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "公司管理员" })).not.toBeInTheDocument()
  })
})

describe("CompanyMembersPage 新增、重置与停用确认", () => {
  it("反向：新增成员姓名为空时提示立达文案，不发创建请求", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    await user.click(screen.getByRole("button", { name: "添加账号" }))
    const dialog = await screen.findByRole("dialog", { name: "添加账号" })
    await user.type(within(dialog).getByLabelText(/^电话/), "19900000031")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(
      await within(dialog).findByText("请填写真实姓名"),
    ).toBeInTheDocument()
    expect(harness.create).not.toHaveBeenCalled()
  })

  async function submitTooShortMemberPhone(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText(/^电话/), "12")
    await pasteField(user, screen.getByLabelText(/^姓名/), "测试-新成员（演示）")
    await user.click(screen.getByRole("button", { name: "保存" }))
  }

  it("正向：新增只填电话与姓名，初始密码可留空且拦截过短电话", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    await user.click(screen.getByRole("button", { name: "添加账号" }))
    expect(screen.queryByLabelText(/身份证/)).not.toBeInTheDocument()
    expect(screen.getByLabelText("初始密码")).toHaveAttribute("type", "password")
    expect(screen.getByLabelText("初始密码")).toHaveValue("")
    await submitTooShortMemberPhone(user)
    expect(screen.getByRole("alert")).toHaveTextContent("电话长度需在 3–20 位")
    expect(harness.create).not.toHaveBeenCalled()
  })

  it("正向：新增只填电话与姓名，修正过短电话后提交并只展示一次系统口令", async () => {
    const user = userEvent.setup()
    const harness = mountPage({ items: [MEMBER_ROW], canManage: true })

    await screen.findByText(MEMBER_ROW.name)
    await user.click(screen.getByRole("button", { name: "添加账号" }))
    await submitTooShortMemberPhone(user)
    const phone = screen.getByLabelText(/^电话/)
    await user.clear(phone)
    await user.paste("19900000001")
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

  it("正向：添加账号未选签名时没有签名预览", async () => {
    const user = userEvent.setup()
    await renderPage({ items: [MEMBER_ROW], canManage: true })
    const dialog = await openCreateDialog(user)
    expect(within(dialog).queryByAltText("电子签名预览")).not.toBeInTheDocument()
  })

  it("正向：添加账号未选签名时正常创建并显示口令，不调用签名上传", async () => {
    const user = userEvent.setup()
    const harness = mountPage({ items: [MEMBER_ROW], canManage: true })
    await screen.findByText(MEMBER_ROW.name)
    const dialog = await openCreateDialog(user)
    await submitNewMember(user, dialog, "19900000021", "测试-无签名成员（测试）")

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledWith({
        phone: "19900000021",
        name: "测试-无签名成员（测试）",
        roleCode: "company_user",
        isActive: true,
      })
    })
    expect(harness.uploadSignature).not.toHaveBeenCalled()
    const credential = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-ABCD1234",
    )
  })

  it("正向：添加账号选签名时可替换，始终只留一张且保存前不上传", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    const dialog = await openCreateDialog(user)
    const input = within(dialog).getByLabelText("选择电子签名文件")
    expect(input).not.toHaveAttribute("accept")
    expect(input).not.toHaveAttribute("multiple")

    await user.upload(
      input,
      new File(["测试-新建签名一"], "新建签名一（测试）.txt", { type: "text/plain" }),
    )
    await waitFor(() => {
      expect(within(dialog).getByText("新建签名一（测试）.txt")).toBeInTheDocument()
    })
    expect(harness.uploadSignature).not.toHaveBeenCalled()

    const replacement = new File(["测试-新建签名二"], "新建签名二（测试）.bin", {
      type: "application/octet-stream",
    })
    await user.upload(input, replacement)
    await waitFor(() => {
      expect(within(dialog).getByText("新建签名二（测试）.bin")).toBeInTheDocument()
    })
    expect(within(dialog).getAllByAltText("电子签名预览")).toHaveLength(1)
    expect(within(dialog).queryByText("新建签名一（测试）.txt")).not.toBeInTheDocument()
    expect(harness.uploadSignature).not.toHaveBeenCalled()
  })

  it("正向：添加账号选签名后确认，先创建成员再按新 id 上传替换后的文件", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = mountPage({ items: [MEMBER_ROW], canManage: true })
    await screen.findByText(MEMBER_ROW.name)
    const dialog = await openCreateDialog(user)
    const input = within(dialog).getByLabelText("选择电子签名文件")
    await user.upload(
      input,
      new File(["测试-新建签名一"], "新建签名一（测试）.txt", { type: "text/plain" }),
    )
    const replacement = new File(["测试-新建签名二"], "新建签名二（测试）.bin", {
      type: "application/octet-stream",
    })
    await user.upload(input, replacement)
    await submitNewMember(user, dialog, "19900000022", "测试-带签名成员（测试）")

    await waitFor(() => {
      expect(harness.uploadSignature).toHaveBeenCalledWith(MEMBER_ROW.id, replacement)
    })
    expect(harness.create).toHaveBeenCalledWith({
      phone: "19900000022",
      name: "测试-带签名成员（测试）",
      roleCode: "company_user",
      isActive: true,
    })
    expect(harness.create).toHaveBeenCalledTimes(1)
    expect(harness.uploadSignature).toHaveBeenCalledTimes(1)
    // 顺序：必须先创建拿到成员 id，再上传签名。
    const [createCallOrder] = harness.create.mock.invocationCallOrder
    const [uploadCallOrder] = harness.uploadSignature.mock.invocationCallOrder
    expect(createCallOrder).toBeDefined()
    expect(uploadCallOrder).toBeDefined()
    expect(createCallOrder ?? 0).toBeLessThan(uploadCallOrder ?? 0)
    expect(screen.getByText("成员已创建，电子签名已保存。")).toBeInTheDocument()
    const credential = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-ABCD1234",
    )
  })

  it("正向：打开添加账号时签名为空，关掉再打开也不带上刚才编辑的签名", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    await renderPage({ items: [MEMBER_ROW], canManage: true })

    // 先在成员资料里选一张未保存的签名，然后取消。
    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const profileDialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await user.upload(
      within(profileDialog).getByLabelText("选择电子签名文件"),
      new File(["测试-编辑中的签名"], "编辑中签名（测试）.txt", { type: "text/plain" }),
    )
    await waitFor(() => {
      expect(within(profileDialog).getByText("编辑中签名（测试）.txt")).toBeInTheDocument()
    })
    await user.click(within(profileDialog).getByRole("button", { name: "取消" }))

    await user.click(screen.getByRole("button", { name: "添加账号" }))
    const createDialog = await screen.findByRole("dialog", { name: "添加账号" })
    expect(within(createDialog).queryByAltText("电子签名预览")).not.toBeInTheDocument()
    expect(within(createDialog).queryByText("编辑中签名（测试）.txt")).not.toBeInTheDocument()
    expect(within(createDialog).queryByRole("button", { name: "删除电子签名" })).not.toBeInTheDocument()

    // 在新建弹窗里选一张后取消，再打开仍为空。
    await user.upload(
      within(createDialog).getByLabelText("选择电子签名文件"),
      new File(["测试-新建后取消的签名"], "新建后取消（测试）.txt", { type: "text/plain" }),
    )
    await waitFor(() => {
      expect(within(createDialog).getByText("新建后取消（测试）.txt")).toBeInTheDocument()
    })
    await user.click(within(createDialog).getByRole("button", { name: "取消" }))

    await user.click(screen.getByRole("button", { name: "添加账号" }))
    const reopened = await screen.findByRole("dialog", { name: "添加账号" })
    expect(within(reopened).queryByAltText("电子签名预览")).not.toBeInTheDocument()
    expect(within(reopened).queryByText("新建后取消（测试）.txt")).not.toBeInTheDocument()
  })

  async function createMemberWithFailedSignature(harness: ReturnType<typeof createApi>) {
    const user = userEvent.setup()
    stubObjectUrls()
    harness.create.mockResolvedValue({
      ok: true,
      data: {
        ...MEMBER_ROW,
        name: "测试-签名失败成员（测试）",
        temporaryPassword: "测试-临时口令-ABCD1234",
      },
    })
    harness.uploadSignature.mockResolvedValue({
      ok: false,
      error: { message: "电子签名上传失败（测试）", code: "INVALID_REQUEST" },
    })

    const dialog = await openCreateDialog(user)
    await user.upload(
      within(dialog).getByLabelText("选择电子签名文件"),
      new File(["测试-上传失败的签名"], "失败签名（测试）.txt", { type: "text/plain" }),
    )
    await submitNewMember(user, dialog, "19900000023", "测试-签名失败成员（测试）")
  }

  it("反向：创建成功但签名上传失败时只请求一次并关闭添加账号弹窗", async () => {
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    await createMemberWithFailedSignature(harness)

    await waitFor(() => {
      expect(harness.uploadSignature).toHaveBeenCalledWith(MEMBER_ROW.id, expect.any(File))
    })
    expect(harness.create).toHaveBeenCalledTimes(1)
    expect(harness.uploadSignature).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog", { name: "添加账号" })).not.toBeInTheDocument()
  })

  it("反向：创建成功但签名上传失败时在一次性口令弹窗内提示签名未保存", async () => {
    const harness = mountPage({ items: [MEMBER_ROW], canManage: true })
    await screen.findByText(MEMBER_ROW.name)
    await createMemberWithFailedSignature(harness)
    // 一次性口令不能因为签名失败而丢失；提示与口令在同一弹窗里明确展示。
    const credential = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-ABCD1234",
    )
    expect(
      within(credential).getByText(
        "成员「测试-签名失败成员（测试）」已创建，但电子签名上传失败：电子签名上传失败（测试），签名未保存。",
      ),
    ).toBeInTheDocument()
  })

  it("正向：重置密码需要确认，返回的一次性口令只展示一次", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    const row = screen.getByText("测试-普通成员（演示）").closest<HTMLElement>('[role="row"]')
    await user.click(
      openActions(within(row as HTMLElement)).getByRole("button", {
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

    const row = screen.getByText("测试-普通成员（演示）").closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "停用" }))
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

describe("CompanyMembersPage 详情与资料编辑", () => {
  it("正向：打开编辑先 GET 详情，未改手机号不提交 phone，成功后回读列表并关闭", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    let resolveDetail: ((value: unknown) => void) | undefined
    harness.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDetail = resolve
        }),
    )
    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    expect(harness.get).toHaveBeenCalledWith("m-user")
    expect(screen.getByRole("dialog", { name: "成员资料" })).toHaveTextContent("正在加载")
    expect(screen.queryByRole("dialog", { name: "编辑成员资料" })).not.toBeInTheDocument()

    resolveDetail?.({
      ok: true,
      data: { ...MEMBER_ROW, idCardLast6: "123456", updatedAt: "2026-01-03T08:00:00.000Z" },
    })
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    // 详情没有完整手机号：编辑框不能预填掩码。
    expect(within(dialog).getByLabelText(/^手机号/)).toHaveValue("")
    expect(within(dialog).queryByLabelText(/身份证/)).not.toBeInTheDocument()
    expect(dialog).not.toHaveTextContent("身份证")
    expect(within(dialog).queryByDisplayValue("123456")).not.toBeInTheDocument()
    expect(within(dialog).getByText(/手机号 199\*\*\*\*0003/)).toBeInTheDocument()

    const edited = { ...MEMBER_ROW, name: "演示-编辑姓名（测试）" }
    harness.list.mockResolvedValue({ ok: true, data: listBody([edited]) })
    harness.updateProfile.mockResolvedValue({
      ok: true,
      data: { ...edited, idCardLast6: "123456", updatedAt: "2026-01-05T08:00:00.000Z" },
    })
    const name = within(dialog).getByLabelText(/^姓名/)
    await user.clear(name)
    await user.type(name, "演示-编辑姓名（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledWith("m-user", {
        name: "演示-编辑姓名（测试）",
        updatedAt: "2026-01-03T08:00:00.000Z",
      })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑成员资料" })).not.toBeInTheDocument()
    })
    expect(harness.list).toHaveBeenCalledTimes(2)
    expect(await screen.findByText("演示-编辑姓名（测试）")).toBeInTheDocument()
    expect(screen.getByText("成员资料已保存。")).toBeInTheDocument()
  })

  it("正向：输入新手机号才提交 phone，列表回读脱敏号码；重开对话框不保留输入", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await user.type(within(dialog).getByLabelText(/^手机号/), "19900009001")

    const maskedRow = { ...MEMBER_ROW, phoneMasked: "199****9001" }
    harness.list.mockResolvedValue({ ok: true, data: listBody([maskedRow]) })
    harness.updateProfile.mockResolvedValue({
      ok: true,
      data: { ...maskedRow, idCardLast6: "123456", updatedAt: "2026-01-05T08:00:00.000Z" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledWith("m-user", {
        name: "测试-普通成员（演示）",
        phone: "19900009001",
        updatedAt: "2026-01-03T08:00:00.000Z",
      })
    })
    expect(await screen.findByText("199****9001")).toBeInTheDocument()

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const reopened = await screen.findByRole("dialog", { name: "编辑成员资料" })
    expect(within(reopened).getByLabelText(/^手机号/)).toHaveValue("")
  })

  it("反向：手机号撞号只提示「手机号已存在」，对话框不关、列表不改", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.updateProfile.mockResolvedValue({
      ok: false,
      error: { message: "手机号已存在", code: "MEMBER_PHONE_EXISTS" },
    })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await user.type(within(dialog).getByLabelText(/^手机号/), "19900009002")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    })
    expect(within(dialog).getByRole("alert")).toHaveTextContent("手机号已存在")
    expect(screen.getByRole("dialog", { name: "编辑成员资料" })).toBeInTheDocument()
    expect(harness.list).toHaveBeenCalledTimes(1)
    expect(screen.queryByText("19900009002")).not.toBeInTheDocument()
  })

  it("反向：并发冲突提示重新打开再保存，旧表单不能再次提交覆盖", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.updateProfile.mockResolvedValue({
      ok: false,
      error: { message: "成员资料已被修改，请刷新后重试", code: "MEMBER_UPDATE_CONFLICT" },
    })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    const name = within(dialog).getByLabelText(/^姓名/)
    await user.clear(name)
    await user.type(name, "演示-冲突姓名（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    })
    expect(within(dialog).getByRole("alert")).toHaveTextContent("请刷新后重试")
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled()
    expect(harness.list).toHaveBeenCalledTimes(1)
    expect(screen.queryByText("演示-冲突姓名（测试）")).not.toBeInTheDocument()
  })

  it("反向：后端 403 文案原样展示且资料不变，不当作保存成功", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.updateProfile.mockResolvedValue({
      ok: false,
      error: { message: "该账号不能由公司管理员修改，请联系平台管理员", code: "FORBIDDEN" },
    })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    })
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "该账号不能由公司管理员修改，请联系平台管理员",
    )
    expect(screen.getByRole("dialog", { name: "编辑成员资料" })).toBeInTheDocument()
    expect(screen.queryByText("成员资料已保存。")).not.toBeInTheDocument()
    expect(harness.list).toHaveBeenCalledTimes(1)
  })

  it("反向：锁定行只有只读详情入口，没有编辑入口也不发 PATCH", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({
      items: [OWNER_ROW, SELF_ROW, ADMIN_ROW],
      canManage: true,
      viewer: { isOwner: false, canManage: true },
    })

    for (const row of [OWNER_ROW, SELF_ROW, ADMIN_ROW]) {
      const cells = screen.getByText(row.name).closest<HTMLElement>('[role="row"]')
      expect(within(cells as HTMLElement).queryByRole("button", { name: /^编辑 .* 的资料$/ })).not.toBeInTheDocument()
      expect(
        within(cells as HTMLElement).getByRole("button", { name: `查看 ${row.name} 的资料` }),
      ).toBeInTheDocument()
    }

    const ownerCells = screen.getByText(OWNER_ROW.name).closest<HTMLElement>('[role="row"]')
    await user.click(
      within(ownerCells as HTMLElement).getByRole("button", { name: `查看 ${OWNER_ROW.name} 的资料` }),
    )
    expect(harness.get).toHaveBeenCalledWith("m-owner")
    const dialog = await screen.findByRole("dialog", { name: "成员详情" })
    expect(within(dialog).getByLabelText(/^手机号/)).toBeDisabled()
    expect(dialog).not.toHaveTextContent("身份证")
    expect(within(dialog).queryByText("123456")).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "保存" })).not.toBeInTheDocument()
    expect(harness.updateProfile).not.toHaveBeenCalled()
  })

  it("反向：无管理权限不显示详情/编辑入口，也不发 GET/PATCH", async () => {
    const harness = await renderPage({
      items: [MEMBER_ROW],
      canManage: false,
      viewer: { isOwner: false, canManage: false },
    })

    expect(screen.queryByRole("button", { name: /^查看 .* 的资料$/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^编辑 .* 的资料$/ })).not.toBeInTheDocument()
    expect(harness.get).not.toHaveBeenCalled()
    expect(harness.updateProfile).not.toHaveBeenCalled()
  })

  it("反向：页面可管理但列表 viewer 不可管理时仍不显示入口", async () => {
    const harness = await renderPage({
      items: [MEMBER_ROW],
      canManage: true,
      viewer: { isOwner: false, canManage: false },
    })

    expect(screen.queryByRole("button", { name: /^查看 .* 的资料$/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^编辑 .* 的资料$/ })).not.toBeInTheDocument()
    expect(harness.get).not.toHaveBeenCalled()
  })

  it("反向：详情带有旧身份证数据时，编辑不显示、不校验也不回传该字段", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.get.mockResolvedValueOnce({
      ok: true,
      data: { ...MEMBER_ROW, idCardLast6: "******", updatedAt: "2026-01-03T08:00:00.000Z" },
    })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    expect(within(dialog).queryByDisplayValue("******")).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(/^姓名/), "甲")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledWith("m-user", {
        name: MEMBER_ROW.name + "甲",
        updatedAt: "2026-01-03T08:00:00.000Z",
      })
    })
    expect(harness.updateProfile.mock.calls[0]?.[1]).not.toHaveProperty("idCardLast6")
  })

  it("反向：拒绝掩码手机号，清空后保存时省略手机号和身份证字段", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    const phone = within(dialog).getByLabelText(/^手机号/)
    await pasteField(user, phone, "199****0003")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("请填写新手机号，不要提交掩码")
    expect(harness.updateProfile).not.toHaveBeenCalled()

    await user.clear(phone)
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledWith("m-user", {
        name: "测试-普通成员（演示）",
        updatedAt: "2026-01-03T08:00:00.000Z",
      })
    })
  })

  it.each(["199xxxx0003", "199＊＊＊＊0003"])(
    "反向：资料编辑拒绝粘贴的掩码手机号 %s，对话框保留且不发 PATCH",
    async (maskedPhone) => {
      const user = userEvent.setup()
      const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

      await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
      const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
      await user.type(within(dialog).getByLabelText(/^手机号/), maskedPhone)
      await user.click(within(dialog).getByRole("button", { name: "保存" }))

      expect(within(dialog).getByRole("alert")).toHaveTextContent("请填写新手机号，不要提交掩码")
      expect(screen.getByRole("dialog", { name: "编辑成员资料" })).toBeInTheDocument()
      expect(harness.updateProfile).not.toHaveBeenCalled()
    },
  )

  it("纯函数：资料编辑校验", () => {
    expect(validateMemberProfile({ name: "" })).toBe("请填写姓名")
    expect(validateMemberProfile({ name: "测试", idCardLast6: "12345A" })).toBeNull()
    expect(validateMemberProfile({ name: "测试", idCardLast6: "1".repeat(18) })).toBeNull()
    expect(validateMemberProfile({ name: "测试", idCardLast6: "" })).toBeNull()
    expect(validateMemberProfile({ name: "测试", phone: "199****0003" })).toBe(
      "请填写新手机号，不要提交掩码",
    )
    expect(validateMemberProfile({ name: "测试", phone: "199xxxx0003" })).toBe(
      "请填写新手机号，不要提交掩码",
    )
    expect(validateMemberProfile({ name: "测试", phone: "199＊＊＊＊0003" })).toBe(
      "请填写新手机号，不要提交掩码",
    )
    expect(validateMemberProfile({ name: "测试", phone: "19900000003" })).toBeNull()
  })
})

describe("CompanyMembersPage 删除与批量删除", () => {
  it("正向：只有 canDelete=true 的行出现删除入口，确认后调用单条删除并回读列表", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({
      items: [OWNER_ROW, SELF_ROW, ADMIN_ROW, MEMBER_ROW],
      canManage: true,
    })

    for (const row of [OWNER_ROW, SELF_ROW, ADMIN_ROW]) {
      const cells = within(screen.getByText(row.name).closest<HTMLElement>('[role="row"]')!)
      const more = cells.queryByRole("button", { name: "更多操作" })
      const actions = more ? openActions(cells) : cells
      expect(actions.queryByRole("button", { name: `删除 ${row.name}` })).not.toBeInTheDocument()
      if (more) await user.keyboard("{Escape}")
    }

    const memberActions = openMemberActions()
    const remove = memberActions.getByRole("button", { name: `删除 ${MEMBER_ROW.name}` })
    expect(remove).toBeInTheDocument()
    await user.click(remove)
    const dialog = await screen.findByRole("dialog", { name: "删除成员" })
    expect(dialog).toHaveTextContent("确定要删除吗？")
    expect(dialog).toHaveTextContent(`将删除成员「${MEMBER_ROW.name}」`)
    expect(dialog).toHaveTextContent("现有登录立即失效")
    expect(dialog).toHaveTextContent("从全部项目移出")
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(harness.remove).toHaveBeenCalledWith("m-user")
    })
    expect(harness.remove).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(harness.list).toHaveBeenCalledTimes(2)
    })
    expect(screen.queryByRole("dialog", { name: "删除成员" })).not.toBeInTheDocument()
  })

  it("反向：非主管理员视角下 canDelete=false 的公司管理员没有删除入口", async () => {
    await renderPage({
      items: [ADMIN_ROW, MEMBER_ROW],
      canManage: true,
      viewer: { isOwner: false, canManage: true },
    })

    expect(
      openMemberActions().getByRole("button", { name: `删除 ${MEMBER_ROW.name}` }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: `删除 ${ADMIN_ROW.name}` }),
    ).not.toBeInTheDocument()
  })

  it("正向：批量删除只提交 canDelete=true 的 id，确认文案写明跳过不可删项", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({
      items: [MEMBER_ROW, ADMIN_ROW, SELF_ROW],
      canManage: true,
    })

    await user.click(screen.getByLabelText("选择 测试-普通成员（演示）"))
    await user.click(screen.getByLabelText("选择 测试-副管理员（演示）"))
    await user.click(screen.getByLabelText("选择 测试-本人（演示）"))
    await user.click(screen.getByRole("button", { name: "批量删除" }))

    const dialog = await screen.findByRole("dialog", { name: "批量删除成员" })
    expect(dialog).toHaveTextContent("其中 1 名可删除")
    expect(dialog).toHaveTextContent("不可删除的 2 名")
    await user.click(within(dialog).getByRole("button", { name: "删除 1 项" }))

    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledWith(["m-user"])
    })
    expect(harness.batchDelete).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(harness.list).toHaveBeenCalledTimes(2)
    })
  })

  it("正向：翻页清空勾选，只提交第二页明确选择的成员", async () => {
    const user = userEvent.setup()
    const pageOneRow = MEMBER_ROW
    const pageTwoRow: CompanyMemberRow = {
      ...MEMBER_ROW,
      id: "m-user-2",
      employeeCode: "YG0005",
      name: "测试-第二页成员（演示）",
      createdAt: "2026-01-05T08:00:00.000Z",
    }
    const harness = createApi([pageOneRow])
    harness.list.mockImplementation(async ({ page }: CompanyMembersListParams) => ({
      ok: true,
      data: {
        items: page === 2 ? [pageTwoRow] : [pageOneRow],
        total: 2,
        page,
        pageSize: 1,
        viewer: { isOwner: true, canManage: true },
      },
    }))

    render(<CompanyMembersPage canManage api={harness.api} pageSize={1} />)
    await waitFor(() => {
      expect(screen.getByText(pageOneRow.name)).toBeInTheDocument()
    })

    await user.click(screen.getByLabelText(`选择 ${pageOneRow.name}`))
    await user.click(screen.getByRole("button", { name: "下一页" }))
    await waitFor(() => {
      expect(screen.getByText(pageTwoRow.name)).toBeInTheDocument()
    })
    expect(screen.queryByRole("toolbar", { name: "批量操作" })).not.toBeInTheDocument()
    await user.click(screen.getByLabelText(`选择 ${pageTwoRow.name}`))

    await user.click(screen.getByRole("button", { name: "批量删除" }))
    const dialog = await screen.findByRole("dialog", { name: "批量删除成员" })
    expect(dialog).toHaveTextContent("已勾选 1 名成员，其中 1 名可删除")
    expect(dialog).not.toHaveTextContent("不可删除的")
    await user.click(within(dialog).getByRole("button", { name: "删除 1 项" }))

    await waitFor(() => {
      expect(harness.batchDelete).toHaveBeenCalledWith([pageTwoRow.id])
    })
    expect(harness.batchDelete).toHaveBeenCalledTimes(1)
  })

  it("反向：勾选项全部不可删除时批量按钮禁用，零可删项不发请求", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({
      items: [ADMIN_ROW, SELF_ROW],
      canManage: true,
    })

    await user.click(screen.getByLabelText("选择 测试-副管理员（演示）"))
    await user.click(screen.getByLabelText("选择 测试-本人（演示）"))

    const batchButton = screen.getByRole("button", { name: "批量删除" })
    expect(batchButton).toBeDisabled()
    await user.click(batchButton)
    expect(screen.queryByRole("dialog", { name: "批量删除成员" })).not.toBeInTheDocument()
    expect(harness.batchDelete).not.toHaveBeenCalled()
  })
})

describe("CompanyMembersPage 电子签名", () => {
  it("正向：picture-card 只保留 1 张，再选即替换且不点保存不上传；input 无 accept", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    const input = within(dialog).getByLabelText("选择电子签名文件")
    expect(input).not.toHaveAttribute("accept")
    expect(input).not.toHaveAttribute("multiple")

    const first = new File(["测试-第一张签名内容"], "签名一（测试）.txt", { type: "text/plain" })
    await user.upload(input, first)
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子签名预览")).toBeInTheDocument()
    })
    expect(within(dialog).getByText("签名一（测试）.txt")).toBeInTheDocument()
    expect(harness.uploadSignature).not.toHaveBeenCalled()

    const second = new File(["测试-第二张签名内容"], "签名二（测试）.bin", {
      type: "application/octet-stream",
    })
    await user.upload(input, second)
    await waitFor(() => {
      expect(within(dialog).getByText("签名二（测试）.bin")).toBeInTheDocument()
    })
    expect(within(dialog).getAllByAltText("电子签名预览")).toHaveLength(1)
    expect(within(dialog).queryByText("签名一（测试）.txt")).not.toBeInTheDocument()
    expect(harness.uploadSignature).not.toHaveBeenCalled()

    // 删除待上传的一张：不入库、不调用接口。
    await user.click(openActions(within(dialog)).getByRole("button", { name: "删除电子签名" }))
    expect(within(dialog).queryByAltText("电子签名预览")).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    })
    expect(harness.uploadSignature).not.toHaveBeenCalled()
    expect(harness.removeSignature).not.toHaveBeenCalled()
  })

  it("正向：点保存后才上传，成功后提示资料与签名已保存", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    const input = within(dialog).getByLabelText("选择电子签名文件")
    await user.upload(
      input,
      new File(["测试-任意内容都可以"], "任意扩展名（测试）.weird", { type: "text/plain" }),
    )
    expect(harness.uploadSignature).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.uploadSignature).toHaveBeenCalledWith("m-user", expect.any(File))
    })
    expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑成员资料" })).not.toBeInTheDocument()
    })
    expect(screen.getByText("成员资料与电子签名已保存。")).toBeInTheDocument()
    expect(harness.list).toHaveBeenCalledTimes(2)
  })

  it("反向：签名上传失败时资料仍已保存，对话框保留并提示明确错误", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.uploadSignature.mockResolvedValue({
      ok: false,
      error: { message: "电子签名上传失败（测试）", code: "INVALID_REQUEST" },
    })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await user.upload(
      within(dialog).getByLabelText("选择电子签名文件"),
      new File(["测试-失败签名"], "失败（测试）.txt", { type: "text/plain" }),
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.uploadSignature).toHaveBeenCalledTimes(1)
    })
    expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "资料已保存，但电子签名上传失败：电子签名上传失败（测试）",
    )
    expect(screen.getByRole("dialog", { name: "编辑成员资料" })).toBeInTheDocument()
    expect(screen.queryByText("成员资料与电子签名已保存。")).not.toBeInTheDocument()
    // 资料已经保存，列表回读一次确认页面不丢已保存内容。
    await waitFor(() => {
      expect(harness.list).toHaveBeenCalledTimes(2)
    })
  })

  it("正向：已有签名通过带权限接口预览，删除后保存才调用 DELETE", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.get.mockResolvedValue({
      ok: true,
      data: {
        ...MEMBER_ROW,
        idCardLast6: "123456",
        updatedAt: "2026-01-03T08:00:00.000Z",
        hasSignature: true,
        canEditProfile: true,
      },
    })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子签名预览")).toBeInTheDocument()
    })
    expect(harness.getSignature).toHaveBeenCalledWith("m-user")

    await user.click(openActions(within(dialog)).getByRole("button", { name: "删除电子签名" }))
    expect(within(dialog).queryByAltText("电子签名预览")).not.toBeInTheDocument()
    expect(harness.removeSignature).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.removeSignature).toHaveBeenCalledWith("m-user")
    })
    expect(harness.uploadSignature).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑成员资料" })).not.toBeInTheDocument()
    })
    expect(screen.getByText("成员资料与电子签名已保存。")).toBeInTheDocument()
  })

  it("正向：已有签名先选替换再点删除，保存只调用 DELETE，重开视为无签名", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.get.mockResolvedValue({
      ok: true,
      data: {
        ...MEMBER_ROW,
        idCardLast6: "123456",
        updatedAt: "2026-01-03T08:00:00.000Z",
        hasSignature: true,
        canEditProfile: true,
      },
    })

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子签名预览")).toBeInTheDocument()
    })
    expect(harness.getSignature).toHaveBeenCalledWith("m-user")

    // 先选择替换文件 B：只进入待上传，不立即上传。
    await user.upload(
      within(dialog).getByLabelText("选择电子签名文件"),
      new File(["测试-替换签名B"], "替换签名B（测试）.bin", { type: "application/octet-stream" }),
    )
    await waitFor(() => {
      expect(within(dialog).getByText("替换签名B（测试）.bin")).toBeInTheDocument()
    })
    expect(harness.uploadSignature).not.toHaveBeenCalled()

    // 再点删除：必须回到「待删除已有签名」，而不是只撤销这次更换。
    await user.click(openActions(within(dialog)).getByRole("button", { name: "删除电子签名" }))
    expect(within(dialog).queryByText("替换签名B（测试）.bin")).not.toBeInTheDocument()
    expect(within(dialog).queryByAltText("电子签名预览")).not.toBeInTheDocument()
    expect(harness.removeSignature).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.removeSignature).toHaveBeenCalledWith("m-user")
    })
    expect(harness.removeSignature).toHaveBeenCalledTimes(1)
    expect(harness.uploadSignature).not.toHaveBeenCalled()
    expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑成员资料" })).not.toBeInTheDocument()
    })
    expect(screen.getByText("成员资料与电子签名已保存。")).toBeInTheDocument()

    // 重开详情：后端已无签名，不再取预览、也不再出现删除按钮。
    harness.get.mockResolvedValue({
      ok: true,
      data: {
        ...MEMBER_ROW,
        idCardLast6: "123456",
        updatedAt: "2026-01-05T08:00:00.000Z",
        hasSignature: false,
        canEditProfile: true,
      },
    })
    harness.getSignature.mockClear()

    await user.click(openMemberActions().getByRole("button", { name: "编辑 测试-普通成员（演示） 的资料" }))
    const reopened = await screen.findByRole("dialog", { name: "编辑成员资料" })
    expect(within(reopened).getByLabelText("选择电子签名文件")).toBeInTheDocument()
    expect(within(reopened).queryByAltText("电子签名预览")).not.toBeInTheDocument()
    expect(within(reopened).queryByRole("button", { name: "删除电子签名" })).not.toBeInTheDocument()
    expect(harness.getSignature).not.toHaveBeenCalled()
    expect(harness.removeSignature).toHaveBeenCalledTimes(1)
    expect(harness.uploadSignature).not.toHaveBeenCalled()
  })

  it("反向：锁定目标仍可预览已有签名，但没有上传/删除控件", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({
      items: [OWNER_ROW],
      canManage: true,
      viewer: { isOwner: false, canManage: true },
    })
    harness.get.mockResolvedValue({
      ok: true,
      data: {
        ...OWNER_ROW,
        idCardLast6: "123456",
        updatedAt: "2026-01-01T08:00:00.000Z",
        hasSignature: true,
        canEditProfile: false,
      },
    })

    await user.click(
      screen.getByRole("button", { name: `查看 ${OWNER_ROW.name} 的资料` }),
    )
    const dialog = await screen.findByRole("dialog", { name: "成员详情" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子签名预览")).toBeInTheDocument()
    })
    expect(harness.getSignature).toHaveBeenCalledWith(OWNER_ROW.id)
    expect(within(dialog).queryByLabelText("选择电子签名文件")).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "上传电子签名" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "删除电子签名" })).not.toBeInTheDocument()
    expect(harness.updateProfile).not.toHaveBeenCalled()
    expect(harness.uploadSignature).not.toHaveBeenCalled()
    expect(harness.removeSignature).not.toHaveBeenCalled()
  })

  it("反向：副管理员看自己（锁定目标）可预览已有签名，没有写控件", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const selfAdmin: CompanyMemberRow = {
      ...ADMIN_ROW,
      id: "m-self-admin",
      name: "测试-本人副管理员（演示）",
      isSelf: true,
    }
    const harness = await renderPage({
      items: [selfAdmin],
      canManage: true,
      viewer: { isOwner: false, canManage: true },
    })
    harness.get.mockResolvedValue({
      ok: true,
      data: {
        ...selfAdmin,
        idCardLast6: "123456",
        updatedAt: "2026-01-04T08:00:00.000Z",
        hasSignature: true,
        canEditProfile: false,
      },
    })

    await user.click(
      screen.getByRole("button", { name: `查看 ${selfAdmin.name} 的资料` }),
    )
    const dialog = await screen.findByRole("dialog", { name: "成员详情" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子签名预览")).toBeInTheDocument()
    })
    expect(harness.getSignature).toHaveBeenCalledWith(selfAdmin.id)
    expect(within(dialog).queryByLabelText("选择电子签名文件")).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "删除电子签名" })).not.toBeInTheDocument()
    expect(harness.uploadSignature).not.toHaveBeenCalled()
    expect(harness.removeSignature).not.toHaveBeenCalled()
  })

  it("反向：后端判定不可编辑（如跨公司/平台账号）时打开编辑也无签名写控件，保存不发签名写请求", async () => {
    const user = userEvent.setup()
    stubObjectUrls()
    const harness = await renderPage({ items: [MEMBER_ROW], canManage: true })
    harness.get.mockResolvedValue({
      ok: true,
      data: {
        ...MEMBER_ROW,
        idCardLast6: "123456",
        updatedAt: "2026-01-03T08:00:00.000Z",
        hasSignature: true,
        canEditProfile: false,
      },
    })

    await user.click(
      openMemberActions().getByRole("button", { name: `编辑 ${MEMBER_ROW.name} 的资料` }),
    )
    const dialog = await screen.findByRole("dialog", { name: "编辑成员资料" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子签名预览")).toBeInTheDocument()
    })
    expect(within(dialog).queryByLabelText("选择电子签名文件")).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "上传电子签名" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "删除电子签名" })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.updateProfile).toHaveBeenCalledTimes(1)
    })
    expect(harness.uploadSignature).not.toHaveBeenCalled()
    expect(harness.removeSignature).not.toHaveBeenCalled()
  })
})
