import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { openPartyContact, updatePartyContact, type PartyAccount } from "@/lib/api/parties"
import { ApiError } from "@/lib/api/errors"
import { listCompanyProjects, type CompanyProject } from "@/lib/api/company-projects"

import { PartyAccountDialog, type PartyAccountDialogProps } from "./party-account-dialog"

vi.mock("@/lib/api/company-projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/company-projects")>()
  return { ...actual, listCompanyProjects: vi.fn() }
})

vi.mock("@/lib/api/parties", () => ({
  openPartyContact: vi.fn(),
  updatePartyContact: vi.fn(),
}))

const PROJECTS = [
  { id: "project-a", name: "演示项目-甲（测试）" },
  { id: "project-b", name: "演示项目-乙（测试）" },
]

function companyProject(id: string, name: string, code: string): CompanyProject {
  return {
    id,
    code,
    name,
    status: "in_progress",
    startDate: "2026-01-01",
    endDate: null,
    memberCount: 0,
    workerCount: 0,
    chiefSupervisor: null,
    hasSeal: false,
    canClose: false,
    canDelete: false,
  }
}

const FRESH_PROJECTS = [
  companyProject("project-a", "演示项目-甲（测试）", "PRJ-TEST-AAAAAA"),
  companyProject("project-b", "演示项目-乙（测试）", "PRJ-TEST-BBBBBB"),
]

const ACCOUNT: PartyAccount = {
  memberId: "member-1",
  name: "测试-联系人甲（测试）",
  phoneMasked: "199****8888",
  isActive: true,
  partyAccess: 3,
  projectIds: ["project-a"],
  accountStatus: "opened",
}

const OPENED = {
  account: { ...ACCOUNT, name: "测试-新联系人（测试）", partyAccess: 1, projectIds: [] },
  temporaryPassword: "测试-临时口令-ABCD1234",
}

function renderDialog(overrides: Partial<PartyAccountDialogProps> = {}) {
  const onCompleted = vi.fn()
  const onClose = vi.fn()
  const props: PartyAccountDialogProps = {
    open: true,
    mode: "create",
    partyId: "party-1",
    partyType: "owner",
    partyName: "测试-建设单位（测试）",
    partyProjects: [PROJECTS[0]!],
    onCompleted,
    onClose,
    ...overrides,
  }
  const view = render(<PartyAccountDialog {...props} />)
  return { ...view, onCompleted, onClose }
}

beforeEach(() => {
  vi.mocked(listCompanyProjects).mockResolvedValue({
    ok: true,
    data: { items: FRESH_PROJECTS, total: FRESH_PROJECTS.length, page: 1, pageSize: 50 },
  })
  vi.mocked(openPartyContact).mockResolvedValue({ ok: true, data: OPENED })
  vi.mocked(updatePartyContact).mockResolvedValue({ ok: true, data: { account: ACCOUNT } })
})

describe("联系人开户/编辑弹窗", () => {
  it("新增联系人：默认只勾首页并显式提交，项目候选为单位已关联项目", async () => {
    const user = userEvent.setup()
    const { onCompleted } = renderDialog()
    const dialog = screen.getByRole("dialog", { name: "新增联系人" })

    expect(within(dialog).getByRole("checkbox", { name: "首页" })).toBeChecked()
    expect(within(dialog).getByRole("checkbox", { name: "资料归档" })).not.toBeChecked()
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "项目 演示项目-甲（测试）（PRJ-TEST-AAAAAA）",
      }),
    ).toBeInTheDocument()
    // 单位只关联甲项目，乙项目不在候选内。
    expect(
      within(dialog).queryByRole("checkbox", { name: /项目 演示项目-乙（测试）/u }),
    ).not.toBeInTheDocument()

    await user.type(within(dialog).getByLabelText("姓名"), "测试-新联系人（测试）")
    await user.type(within(dialog).getByLabelText("联系电话"), "19900001234")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(openPartyContact).toHaveBeenCalledWith("party-1", "owner", {
        name: "测试-新联系人（测试）",
        phone: "19900001234",
        projectIds: [],
        partyAccess: 1,
      })
    })
    expect(onCompleted).toHaveBeenCalledWith({
      type: "opened",
      account: OPENED.account,
      temporaryPassword: OPENED.temporaryPassword,
    })
  })

  it("主管部门：项目候选为当前公司全部项目", async () => {
    renderDialog({ partyType: "authority", partyProjects: [] })
    const dialog = screen.getByRole("dialog", { name: "新增联系人" })
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "项目 演示项目-甲（测试）（PRJ-TEST-AAAAAA）",
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole("checkbox", {
        name: "项目 演示项目-乙（测试）（PRJ-TEST-BBBBBB）",
      }),
    ).toBeInTheDocument()
  })

  it("施工单位：不显示也不提交访问位", async () => {
    const user = userEvent.setup()
    renderDialog({ partyType: "contractor" })
    const dialog = screen.getByRole("dialog", { name: "新增联系人" })
    expect(within(dialog).queryByRole("checkbox", { name: "首页" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("checkbox", { name: "资料归档" })).not.toBeInTheDocument()

    await user.type(within(dialog).getByLabelText("姓名"), "测试-施工联系人（测试）")
    await user.type(within(dialog).getByLabelText("联系电话"), "19900001234")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(openPartyContact).toHaveBeenCalledWith("party-1", "contractor", {
        name: "测试-施工联系人（测试）",
        phone: "19900001234",
        projectIds: [],
      })
    })
  })

  it("编辑联系人：无任何改动点保存不发请求、不回调完成，直接关闭弹窗", async () => {
    const user = userEvent.setup()
    const { onClose, onCompleted } = renderDialog({ mode: "edit", account: ACCOUNT })
    const dialog = screen.getByRole("dialog", { name: "编辑联系人" })
    const phoneInput = within(dialog).getByLabelText("联系电话（留空则不修改）")
    expect(phoneInput).toHaveValue("")
    expect(phoneInput).toHaveAttribute("placeholder", ACCOUNT.phoneMasked)

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1)
    })
    expect(updatePartyContact).not.toHaveBeenCalled()
    expect(onCompleted).not.toHaveBeenCalled()
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument()
  })

  it("编辑联系人：只改访问位时载荷只有 partyAccess", async () => {
    const user = userEvent.setup()
    renderDialog({ mode: "edit", account: ACCOUNT })
    const dialog = screen.getByRole("dialog", { name: "编辑联系人" })

    // 账号原访问位为 3（首页 + 资料归档），取消资料归档后只该带访问位。
    await user.click(within(dialog).getByRole("checkbox", { name: "资料归档" }))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updatePartyContact).toHaveBeenCalledWith("party-1", "owner", "member-1", {
        partyAccess: 1,
      })
    })
  })

  it("编辑联系人：只改姓名时载荷只有 name", async () => {
    const user = userEvent.setup()
    renderDialog({ mode: "edit", account: ACCOUNT })
    const dialog = screen.getByRole("dialog", { name: "编辑联系人" })

    const nameInput = within(dialog).getByLabelText("姓名")
    await user.clear(nameInput)
    await user.type(nameInput, "测试-改名联系人（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updatePartyContact).toHaveBeenCalledWith("party-1", "owner", "member-1", {
        name: "测试-改名联系人（测试）",
      })
    })
  })

  it("编辑联系人：改项目时载荷只有 projectIds", async () => {
    const user = userEvent.setup()
    renderDialog({ mode: "edit", account: ACCOUNT })
    const dialog = screen.getByRole("dialog", { name: "编辑联系人" })

    // 原已关联甲项目，取消勾选后只该带项目。
    await user.click(
      await within(dialog).findByRole("checkbox", {
        name: "项目 演示项目-甲（测试）（PRJ-TEST-AAAAAA）",
      }),
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updatePartyContact).toHaveBeenCalledWith("party-1", "owner", "member-1", {
        projectIds: [],
      })
    })
  })

  it("编辑联系人：改电话时载荷只有 phone", async () => {
    const user = userEvent.setup()
    renderDialog({ mode: "edit", account: ACCOUNT })
    const dialog = screen.getByRole("dialog", { name: "编辑联系人" })

    await user.type(
      within(dialog).getByLabelText("联系电话（留空则不修改）"),
      "19900001234",
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updatePartyContact).toHaveBeenCalledWith("party-1", "owner", "member-1", {
        phone: "19900001234",
      })
    })
  })

  it("编辑联系人：清空姓名提示必填且不发请求", async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog({ mode: "edit", account: ACCOUNT })
    const dialog = screen.getByRole("dialog", { name: "编辑联系人" })

    await user.clear(within(dialog).getByLabelText("姓名"))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await within(dialog).findByText("请输入姓名")).toBeInTheDocument()
    expect(updatePartyContact).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("补录开户：预填旧文字姓名，联系电话必须重新输入且不回填掩码", async () => {
    const user = userEvent.setup()
    renderDialog({
      mode: "backfill",
      legacyContact: { name: "测试-旧文字联系人（测试）", phoneMasked: "199****0000" },
    })
    const dialog = screen.getByRole("dialog", { name: "补录开户" })
    expect(within(dialog).getByLabelText("姓名")).toHaveValue("测试-旧文字联系人（测试）")
    expect(within(dialog).getByLabelText("联系电话")).toHaveValue("")

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(await within(dialog).findByText("请输入联系电话")).toBeInTheDocument()
    expect(openPartyContact).not.toHaveBeenCalled()
  })

  it("接口 409 在弹窗内显示错误原文且不关闭", async () => {
    const user = userEvent.setup()
    vi.mocked(openPartyContact).mockResolvedValue({
      ok: false,
      error: new ApiError("联系电话已存在", {
        code: "MEMBER_PHONE_EXISTS",
        status: 409,
        requestId: "req-phone-exists",
      }),
    })
    const { onCompleted } = renderDialog()
    const dialog = screen.getByRole("dialog", { name: "新增联系人" })
    await user.type(within(dialog).getByLabelText("姓名"), "测试-撞号联系人（测试）")
    await user.type(within(dialog).getByLabelText("联系电话"), "19900001234")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await within(dialog).findByText("联系电话已存在")).toBeInTheDocument()
    expect(onCompleted).not.toHaveBeenCalled()
  })
})