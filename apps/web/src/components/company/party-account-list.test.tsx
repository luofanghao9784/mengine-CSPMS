import { openActions } from "@/test/open-actions"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/api/errors"
import { listCompanyProjects } from "@/lib/api/company-projects"
import {
  deletePartyContact,
  openPartyContact,
  resetPartyContactPassword,
  setPartyContactActive,
  type PartyAccount,
} from "@/lib/api/parties"

import { PartyAccountList, type PartyAccountListProps } from "./party-account-list"

vi.mock("@/lib/api/company-projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/company-projects")>()
  return { ...actual, listCompanyProjects: vi.fn() }
})

vi.mock("@/lib/api/parties", () => ({
  deletePartyContact: vi.fn(),
  openPartyContact: vi.fn(),
  resetPartyContactPassword: vi.fn(),
  setPartyContactActive: vi.fn(),
  updatePartyContact: vi.fn(),
}))

const PROJECTS = [
  { id: "project-a", name: "演示项目-甲（测试）" },
  { id: "project-b", name: "演示项目-乙（测试）" },
]

const FIRST: PartyAccount = {
  memberId: "member-1",
  name: "测试-联系人甲（测试）",
  phoneMasked: "199****0001",
  isActive: true,
  partyAccess: 3,
  projectIds: ["project-a"],
  accountStatus: "opened",
}

const SECOND: PartyAccount = {
  memberId: "member-2",
  name: "测试-联系人乙（测试）",
  phoneMasked: "199****0002",
  isActive: false,
  partyAccess: null,
  projectIds: [],
  accountStatus: "opened",
}

function renderList(overrides: Partial<PartyAccountListProps> = {}) {
  const onReload = vi.fn()
  const props: PartyAccountListProps = {
    partyId: "party-1",
    partyType: "owner",
    partyName: "测试-建设单位（测试）",
    accounts: [FIRST, SECOND],
    legacyContact: null,
    partyProjects: [PROJECTS[0]!],
    canManage: true,
    onReload,
    ...overrides,
  }
  const view = render(<PartyAccountList {...props} />)
  return { ...view, onReload }
}

beforeEach(() => {
  vi.mocked(listCompanyProjects).mockResolvedValue({
    ok: true,
    data: { items: [], total: 0, page: 1, pageSize: 50 },
  })
  vi.mocked(deletePartyContact).mockResolvedValue({ ok: true, data: undefined })
  vi.mocked(setPartyContactActive).mockResolvedValue({ ok: true, data: { account: FIRST } })
  vi.mocked(resetPartyContactPassword).mockResolvedValue({
    ok: true,
    data: { temporaryPassword: "测试-临时口令-EFGH5678" },
  })
})

describe("联系人账号列表", () => {
  it("无 manage 权限不渲染任何写按钮与勾选", () => {
    renderList({ canManage: false })
    expect(screen.queryByRole("button", { name: "新增联系人" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "停用" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "重置口令" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除账号" })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
    // 只读信息仍可看到。
    expect(screen.getByText("测试-联系人甲（测试）")).toBeInTheDocument()
    expect(screen.getByText("199****0001")).toBeInTheDocument()
    expect(screen.getByText("首页、资料归档")).toBeInTheDocument()
    expect(screen.getByText("沿用原权限")).toBeInTheDocument()
  })

  it("行内停用需二次确认，确认后调用状态接口并刷新", async () => {
    const user = userEvent.setup()
    const { onReload } = renderList()
    await user.click(openActions(within(screen.getAllByRole("row")[1]!)).getByRole("button", { name: "停用" }))
    const dialog = await screen.findByRole("dialog", { name: "停用联系人？" })
    expect(within(dialog).getByText(/立即退出登录/u)).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "确认停用" }))
    await waitFor(() => {
      expect(setPartyContactActive).toHaveBeenCalledWith("party-1", "owner", "member-1", false)
    })
    expect(onReload).toHaveBeenCalled()
  })

  it("重置口令成功后用一次性口令弹窗展示，关闭即清", async () => {
    const user = userEvent.setup()
    renderList()
    await user.click(openActions(within(screen.getAllByRole("row")[1]!)).getByRole("button", { name: "重置口令" }))
    const confirm = await screen.findByRole("dialog", { name: "重置联系人口令？" })
    await user.click(within(confirm).getByRole("button", { name: "确认重置" }))

    const credential = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-EFGH5678",
    )
    await user.click(within(credential).getByRole("button", { name: "我已记录" }))
    await waitFor(() => {
      expect(screen.queryByTestId("one-time-password")).not.toBeInTheDocument()
    })
  })

  it("批量删除逐行顺序提交，部分失败保留失败行勾选并逐行反馈", async () => {
    const user = userEvent.setup()
    vi.mocked(deletePartyContact)
      .mockResolvedValueOnce({ ok: true, data: undefined })
      .mockResolvedValueOnce({
        ok: false,
        error: new ApiError("联系人不存在", {
          code: "NOT_FOUND",
          status: 404,
          requestId: "req-batch-delete",
        }),
      })
    const { onReload } = renderList()

    await user.click(screen.getByRole("checkbox", { name: "选择联系人 测试-联系人甲（测试）" }))
    await user.click(screen.getByRole("checkbox", { name: "选择联系人 测试-联系人乙（测试）" }))
    await user.click(screen.getByRole("button", { name: "删除账号" }))
    const dialog = await screen.findByRole("dialog", { name: "删除账号" })
    await user.click(within(dialog).getByRole("button", { name: "删除 2 项" }))

    expect(
      await within(dialog).findByText("批量删除结果：成功 1 项，失败 1 项。"),
    ).toBeInTheDocument()
    expect(within(dialog).getByText("测试-联系人乙（测试）")).toBeInTheDocument()
    expect(within(dialog).getByText(/联系人不存在/u)).toBeInTheDocument()
    expect(deletePartyContact).toHaveBeenNthCalledWith(1, "party-1", "owner", "member-1")
    expect(deletePartyContact).toHaveBeenNthCalledWith(2, "party-1", "owner", "member-2")
    expect(onReload).toHaveBeenCalled()

    await user.click(within(dialog).getByRole("button", { name: "关闭" }))
    expect(
      screen.getByRole("checkbox", { name: "选择联系人 测试-联系人甲（测试）" }),
    ).not.toBeChecked()
    expect(
      screen.getByRole("checkbox", { name: "选择联系人 测试-联系人乙（测试）" }),
    ).toBeChecked()
  })

  it("旧文字联系人在没有账号时显示未开户，并可补录开户（姓名预填、电话重新输入）", async () => {
    const user = userEvent.setup()
    renderList({
      accounts: [],
      legacyContact: { name: "测试-旧文字联系人（测试）", phoneMasked: "199****0000" },
    })
    expect(screen.getAllByText("未开户").length).toBeGreaterThan(0)
    expect(screen.getByText("测试-旧文字联系人（测试）")).toBeInTheDocument()
    expect(screen.getByText("199****0000")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "补录开户" }))
    const dialog = await screen.findByRole("dialog", { name: "补录开户" })
    expect(within(dialog).getByLabelText("姓名")).toHaveValue("测试-旧文字联系人（测试）")
    expect(within(dialog).getByLabelText("联系电话")).toHaveValue("")
  })

  it("新增联系人成功后一次性口令只在内存弹窗展示", async () => {
    const user = userEvent.setup()
    vi.mocked(openPartyContact).mockResolvedValue({
      ok: true,
      data: {
        account: { ...FIRST, memberId: "member-3", name: "测试-新联系人（测试）" },
        temporaryPassword: "测试-临时口令-IJKL9012",
      },
    })
    const { onReload } = renderList()
    await user.click(screen.getByRole("button", { name: "新增联系人" }))
    const dialog = await screen.findByRole("dialog", { name: "新增联系人" })
    await user.type(within(dialog).getByLabelText("姓名"), "测试-新联系人（测试）")
    await user.type(within(dialog).getByLabelText("联系电话"), "19900001234")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    const credential = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-IJKL9012",
    )
    expect(onReload).toHaveBeenCalled()
    await user.click(within(credential).getByRole("button", { name: "我已记录" }))
    await waitFor(() => {
      expect(screen.queryByTestId("one-time-password")).not.toBeInTheDocument()
    })
  })
})