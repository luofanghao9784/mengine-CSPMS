import { openActions } from "@/test/open-actions"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type {
  PartiesPageApi,
  PartiesPageListParams,
} from "@/components/company/parties-page-api"
import type { CompanyProjectOption } from "@/lib/api/company-project-options"
import type {
  PartyAccount,
  PartyCreateResult,
  PartyDetail,
  PartyListItem,
  PartyListResponse,
  PartyRegionChildrenResponse,
} from "@/lib/api/parties"
import type { ApiResult } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import { clearToken, setToken } from "@/lib/api/token-store"
import type {
  PlatformTenantList,
  PlatformTenantRow,
  PlatformTenantsApi,
} from "./platform-tenant-accounts-api"
import { PlatformAuthorityPage } from "./platform-authority-pages"
import { createPlatformPartiesPageApi } from "./platform-parties-page-api"

const TENANT_A = { id: "11111111-1111-4111-8111-111111111111", name: "测试-甲公司（测试）" }
const TENANT_B = { id: "22222222-2222-4222-8222-222222222222", name: "测试-乙公司（测试）" }

const ACCOUNT: PartyAccount = {
  memberId: "33333333-3333-4333-8333-333333333333",
  name: "测试-联系人（测试）",
  phoneMasked: "199****1001",
  isActive: true,
  partyAccess: 1,
  projectIds: [],
  accountStatus: "opened",
}

const ROWS: PartyListItem[] = [
  {
    id: "44444444-4444-4444-8444-444444444444",
    type: "authority",
    tenantId: TENANT_A.id,
    tenantName: TENANT_A.name,
    name: "测试-省主管部门（测试）",
    creditCode: null,
    region: null,
    regionCodes: ["11"],
    regionPath: [{ code: "11", name: "北京市" }],
    level: 1,
    contactName: null,
    contactPhone: null,
    remark: null,
    isActive: true,
    projectIds: [],
    projectCount: 0,
    workerCount: 0,
  },
]

const DETAIL: PartyDetail = {
  party: ROWS[0]!,
  legacyContact: null,
  accounts: [ACCOUNT],
  projects: [],
}

const PROJECT_OPTIONS: Record<string, CompanyProjectOption[]> = {
  [TENANT_A.id]: [
    { id: "55555555-5555-4555-8555-555555555555", name: "测试-项目甲（测试）", code: "PRJ-甲" },
  ],
  [TENANT_B.id]: [
    { id: "66666666-6666-4666-8666-666666666666", name: "测试-项目乙（测试）", code: "PRJ-乙" },
  ],
}

const REGION_OPTIONS: PartyRegionChildrenResponse = {
  meta: { version: "测试", source: "测试目录" },
  items: [{ code: "11", name: "北京市", hasChildren: true }],
}

function tenantRow(tenant: { id: string; name: string }): PlatformTenantRow {
  return {
    id: tenant.id,
    name: tenant.name,
    contactName: "测试-联系人（测试）",
    contactPhoneMasked: "199****1001",
    remark: null,
    projectCount: 0,
    totalFee: null,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
  }
}

const INACTIVE_TENANT = {
  ...tenantRow({ id: "99999999-9999-4999-8999-999999999999", name: "测试-停用公司（测试）" }),
  isActive: false,
}

function createTenantsApi(additionalTenants: readonly PlatformTenantRow[] = []): PlatformTenantsApi {
  const list = vi.fn(async (): Promise<ApiResult<PlatformTenantList>> => {
    const items = [tenantRow(TENANT_A), tenantRow(TENANT_B), ...additionalTenants]
    return { ok: true, data: { items, total: items.length, page: 1, pageSize: 100 } }
  })
  return {
    list,
    detail: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    setActive: vi.fn(),
    remove: vi.fn(),
  }
}

interface FakeApiOptions {
  readonly list?: (params: PartiesPageListParams) => Promise<ApiResult<PartyListResponse>>
  readonly createResult?: ApiResult<PartyCreateResult>
}

function createFakeApi(options: FakeApiOptions = {}) {
  const list = vi.fn(
    options.list ??
      (async (params: PartiesPageListParams) => ({
        ok: true as const,
        data: { items: ROWS, total: ROWS.length, page: params.page, pageSize: params.pageSize },
      })),
  )
  const detail = vi.fn(async () => ({ ok: true as const, data: DETAIL }))
  const create = options.createResult !== undefined
    ? vi.fn(async (): Promise<ApiResult<PartyCreateResult>> => options.createResult!)
    : vi.fn(
        async (): Promise<ApiResult<PartyCreateResult>> => ({
          ok: true as const,
          data: {
            ...ROWS[0]!,
            account: ACCOUNT,
            temporaryPassword: "TestOnlyTempPass2345",
          },
        }),
      )
  const update = vi.fn(async () => ({ ok: true as const, data: ROWS[0]! }))
  const remove = vi.fn(async () => ({ ok: true as const, data: undefined }))
  const openContact = vi.fn(async () => ({
    ok: true as const,
    data: { account: ACCOUNT, temporaryPassword: "TestOnlyTempPass2345" },
  }))
  const updateContact = vi.fn(async () => ({ ok: true as const, data: { account: ACCOUNT } }))
  const setContactActive = vi.fn(async () => ({
    ok: true as const,
    data: { account: ACCOUNT },
  }))
  const deleteContact = vi.fn(async () => ({ ok: true as const, data: undefined }))
  const resetPassword = vi.fn(async () => ({
    ok: true as const,
    data: { temporaryPassword: "TestOnlyTempPass2345" },
  }))
  const listProjectOptions = vi.fn<PartiesPageApi["listProjectOptions"]>(async (tenantId) => ({
    ok: true,
    data: PROJECT_OPTIONS[tenantId ?? ""] ?? [],
  }))
  const listRegions = vi.fn(async () => ({ ok: true as const, data: REGION_OPTIONS }))

  const api: PartiesPageApi = {
    list,
    detail,
    create: create as unknown as PartiesPageApi["create"],
    update,
    delete: remove,
    openContact,
    updateContact,
    setContactActive,
    deleteContact,
    resetPassword,
    listProjectOptions,
    listRegions,
  }
  return {
    api,
    list,
    detail,
    create,
    update,
    remove,
    openContact,
    updateContact,
    setContactActive,
    deleteContact,
    resetPassword,
    listProjectOptions,
    listRegions,
  }
}

function renderPage(level: 1 | 2 | 3, fake = createFakeApi()) {
  const tenantsApi = createTenantsApi()
  const view = render(
    <PlatformAuthorityPage level={level} api={fake.api} tenantsApi={tenantsApi} />,
  )
  return { ...fake, tenantsApi, view }
}

describe("F-90-5 平台主管部门省/市/区页面", () => {
  it.each([
    { level: 1, label: "省级" },
    { level: 2, label: "市级" },
    { level: 3, label: "区级" },
  ] as const)("平台$label主管部门名册隐藏旧联系人两列", async ({ level, label }) => {
    const party = {
      ...ROWS[0]!, name: `测试-${label}主管部门（测试）`, level, regionCodes: null, regionPath: null,
    }
    const fake = createFakeApi()
    fake.list.mockResolvedValueOnce({ ok: true, data: { items: [party], total: 1, page: 1, pageSize: 10 } })
    renderPage(level, fake)
    expect(await screen.findByRole("cell", { name: party.name })).toBeInTheDocument()

    expect(screen.queryByRole("columnheader", { name: "旧联系人" })).not.toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "旧联系方式" })).not.toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "所属公司" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "地区" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "级别" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "联系人账号" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "单位操作" })).toBeInTheDocument()
  })

  it.each([
    { level: 1 as const, heading: "省级主管部门" },
    { level: 2 as const, heading: "市级主管部门" },
    { level: 3 as const, heading: "区级主管部门" },
  ])("level=$level 固定类型与级别，不显示分类 tab", async ({ level, heading }) => {
    const fake = renderPage(level)

    expect(screen.getByRole("heading", { level: 2, name: heading })).toBeInTheDocument()
    expect(screen.queryByRole("tab", { name: "建设单位" })).not.toBeInTheDocument()
    expect(screen.queryByRole("tab", { name: "施工单位" })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(fake.list).toHaveBeenCalledWith(
        expect.objectContaining({ type: "authority", level, page: 1, pageSize: 10 }),
      )
    })
    expect(screen.getByRole("columnheader", { name: "所属公司" })).toBeInTheDocument()
    expect(screen.getByText(TENANT_A.name)).toBeInTheDocument()
  })

  it.each([
    { action: "新增主管部门", title: "新增区级主管部门" },
    { action: "编辑", title: "编辑参建单位" },
  ])("区级页 $action 表单提示须选择到区级", async ({ action, title }) => {
    const user = userEvent.setup()
    const districtParty = {
      ...ROWS[0]!,
      name: "测试-区级主管部门",
      level: 3,
      regionCodes: ["11", "1101", "110101"],
      regionPath: [
        { code: "11", name: "北京市" },
        { code: "1101", name: "市辖区" },
        { code: "110101", name: "东城区" },
      ],
    } satisfies PartyListItem
    const fake = createFakeApi()
    fake.list.mockResolvedValueOnce({
      ok: true, data: { items: [districtParty], total: 1, page: 1, pageSize: 10 },
    })
    fake.detail.mockResolvedValueOnce({ ok: true, data: { ...DETAIL, party: districtParty } })
    renderPage(3, fake)
    expect(await screen.findByRole("cell", { name: districtParty.name })).toBeInTheDocument()

    await user.click((action === "编辑" ? openActions() : screen).getByRole("button", { name: action }))
    const dialog = await screen.findByRole("dialog", { name: title })
    expect(within(dialog).getByRole("combobox", { name: "地区 区级" })).toBeInTheDocument()
    expect(within(dialog).getByText("须选择到区级；换上级会清空下级。")).toBeInTheDocument()
    expect(within(dialog).queryByText(/任一级即可保存/u)).not.toBeInTheDocument()
  })

  it("平台名册删除末页唯一一行后按原层级重新请求上一页", async () => {
    const user = userEvent.setup()
    const firstPage = Array.from({ length: 10 }, (_, index) => ({
      ...ROWS[0]!,
      id: `test-platform-first-page-${index}`,
      name: `测试-平台第一页主管部门 ${index + 1}`,
    }))
    const deletedParty = ROWS[0]!
    const fake = createFakeApi()
    fake.list
      .mockResolvedValueOnce({ ok: true, data: { items: firstPage, total: 11, page: 1, pageSize: 10 } })
      .mockResolvedValueOnce({ ok: true, data: { items: [deletedParty], total: 11, page: 2, pageSize: 10 } })
      .mockResolvedValueOnce({ ok: true, data: { items: [], total: 10, page: 2, pageSize: 10 } })
      .mockResolvedValueOnce({ ok: true, data: { items: firstPage, total: 10, page: 1, pageSize: 10 } })
    renderPage(1, fake)
    expect(await screen.findByRole("cell", { name: firstPage[0]!.name })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "下一页" }))
    expect(await screen.findByRole("cell", { name: deletedParty.name })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "第 2 页", current: "page" })).toBeInTheDocument()
    expect(fake.list.mock.lastCall?.[0].page).toBe(2)

    await user.click(openActions().getByRole("button", { name: "删除" }))
    const dialog = await screen.findByRole("dialog", { name: "删除参建单位？" })
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

    expect(await screen.findByRole("cell", { name: firstPage[0]!.name })).toBeInTheDocument()
    expect(fake.remove).toHaveBeenCalledExactlyOnceWith(deletedParty.id, "authority", TENANT_A.id)
    expect(screen.getByRole("button", { name: "第 1 页", current: "page" })).toBeInTheDocument()
    expect(fake.list.mock.lastCall?.[0]).toMatchObject({ type: "authority", level: 1, page: 1 })
  })

  it("按所属公司筛选传 tenantId，且行内写操作取该行 tenantId", async () => {
    const user = userEvent.setup()
    const fake = renderPage(1)
    await screen.findByText(TENANT_A.name)

    const filter = screen.getByRole("combobox", { name: "按所属公司筛选" })
    await user.click(filter)
    await user.click(await screen.findByRole("option", { name: TENANT_A.name }))
    await waitFor(() => {
      expect(fake.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "authority", level: 1, tenantId: TENANT_A.id }),
      )
    })

    expect(openActions().getByRole("button", { name: "编辑" })).toBeInTheDocument()

    await user.click(screen.getByRole("switch", { name: `${ROWS[0]!.name} 启用状态` }))
    await user.click(await screen.findByRole("button", { name: "确认停用" }))
    await waitFor(() => {
      expect(fake.update).toHaveBeenCalledWith(
        ROWS[0]!.id,
        "authority",
        { isActive: false },
        TENANT_A.id,
      )
    })

    await user.click(openActions().getByRole("button", { name: "删除" }))
    await user.click(await screen.findByRole("button", { name: "确认删除" }))
    await waitFor(() => {
      expect(fake.remove).toHaveBeenCalledWith(ROWS[0]!.id, "authority", TENANT_A.id)
    })
  })

  it("按所属公司筛选仍可选择停用公司", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi()
    render(<PlatformAuthorityPage level={1} api={fake.api} tenantsApi={createTenantsApi([INACTIVE_TENANT])} />)

    await user.click(await screen.findByRole("combobox", { name: "按所属公司筛选" }))
    const option = await screen.findByRole("option", { name: INACTIVE_TENANT.name })
    expect(option).toBeInTheDocument()
    await user.click(option)
    await waitFor(() => {
      expect(fake.list).toHaveBeenLastCalledWith(expect.objectContaining({ tenantId: INACTIVE_TENANT.id }))
    })
  })

  it("新建主管部门的所属公司只列启用公司", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi()
    render(<PlatformAuthorityPage level={1} api={fake.api} tenantsApi={createTenantsApi([INACTIVE_TENANT])} />)

    await user.click(await screen.findByRole("button", { name: "新增主管部门" }))
    const dialog = await screen.findByRole("dialog", { name: "新增省级主管部门" })
    await user.click(within(dialog).getByRole("combobox", { name: "所属公司" }))
    expect(await screen.findByRole("option", { name: TENANT_A.name })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: INACTIVE_TENANT.name })).not.toBeInTheDocument()
  })

  it("新建主管部门未填首联系人时显示候选加载失败，重试后展示项目", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi()
    fake.listProjectOptions.mockResolvedValueOnce({
      ok: false,
      error: new ApiError("测试-项目候选不可用", {
        code: "INTERNAL", status: 500, requestId: "test-authority-project-options",
      }),
    })
    renderPage(1, fake)
    await user.click(await screen.findByRole("button", { name: "新增主管部门" }))
    const form = within(await screen.findByRole("dialog", { name: "新增省级主管部门" }))
    const projects = within(form.getByRole("group", { name: "首联系人项目" }))
    expect(projects.getByText("请先选择所属公司。")).toBeInTheDocument()
    expect(form.getByRole("textbox", { name: "首联系人姓名" })).toHaveValue("")
    expect(form.getByRole("textbox", { name: "首联系人联系电话" })).toHaveValue("")

    await user.click(form.getByRole("combobox", { name: "所属公司" }))
    await user.click(await screen.findByRole("option", { name: TENANT_A.name }))
    const retry = await form.findByRole("button", { name: "重试" })
    expect(form.getByRole("alert")).toHaveTextContent("测试-项目候选不可用")
    expect(projects.getByText("项目加载失败，请点击重试。")).toBeInTheDocument()
    expect(projects.queryByText("当前公司暂无可选项目。")).not.toBeInTheDocument()
    expect(form.getByRole("button", { name: "保存" })).toBeEnabled()

    await user.click(retry)
    expect(await projects.findByRole("checkbox", {
      name: "首联系人项目 测试-项目甲（测试）",
    })).not.toBeChecked()
    expect(projects.queryByText("项目加载失败，请点击重试。")).not.toBeInTheDocument()
    expect(fake.listProjectOptions.mock.calls).toEqual([[TENANT_A.id], [TENANT_A.id]])
  })

  it("新建单位必须选所属公司，地区段数按级别，换公司清空已选项目并重新取候选", async () => {
    const user = userEvent.setup()
    const fake = renderPage(2)
    await screen.findByText(TENANT_A.name)

    await user.click(screen.getByRole("button", { name: "新增主管部门" }))
    const dialog = await screen.findByRole("dialog")

    // 市级页：只展示省/市两级地区选择，区级不出现。
    expect(within(dialog).getByRole("combobox", { name: "地区 省级" })).toBeInTheDocument()
    expect(within(dialog).getByRole("combobox", { name: "地区 市级" })).toBeInTheDocument()
    expect(within(dialog).queryByRole("combobox", { name: "地区 区级" })).not.toBeInTheDocument()
    // 市级页保存要求路径两段，提示与固定级别一致。
    expect(within(dialog).getByText("须选择到市级；换上级会清空下级。")).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText(/单位名称/u), "测试-新增主管部门（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请选择所属公司")
    expect(fake.create).not.toHaveBeenCalled()

    // 选择目标公司后才加载项目候选。
    await user.click(within(dialog).getByRole("combobox", { name: "所属公司" }))
    await user.click(await screen.findByRole("option", { name: TENANT_A.name }))
    await waitFor(() => {
      expect(fake.listProjectOptions).toHaveBeenCalledWith(TENANT_A.id)
    })
    const projectACheckbox = await within(dialog).findByRole("checkbox", {
      name: "首联系人项目 测试-项目甲（测试）",
    })
    await user.click(projectACheckbox)
    expect(projectACheckbox).toBeChecked()

    await user.click(within(dialog).getByRole("combobox", { name: "地区 省级" }))
    await user.click(await screen.findByRole("option", { name: "北京市" }))

    // 地区只到省级时保存被拒，提示必须选到市级。
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(await within(dialog).findByText("地区须选择到省级、市级")).toBeInTheDocument()

    // 换公司后清空项目候选并重新加载目标公司的候选。
    await user.click(within(dialog).getByRole("combobox", { name: "所属公司" }))
    await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
    await waitFor(() => {
      expect(fake.listProjectOptions).toHaveBeenLastCalledWith(TENANT_B.id)
    })

    // 首联系人项目候选来自所选公司，且同一时间只显示一家公司的项目。
    expect(within(dialog).queryByText("测试-项目甲（测试）")).not.toBeInTheDocument()
    const projectBCheckbox = await within(dialog).findByRole("checkbox", {
      name: "首联系人项目 测试-项目乙（测试）",
    })
    expect(projectBCheckbox).not.toBeChecked()
  })

  it("新建成功的一次性口令只在当次界面显示，关闭后清除且不落浏览器存储", async () => {
    const user = userEvent.setup()
    const fake = renderPage(1)
    await screen.findByText(TENANT_A.name)

    await user.click(screen.getByRole("button", { name: "新增主管部门" }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/单位名称/u), "测试-新增主管部门（测试）")
    await user.click(within(dialog).getByRole("combobox", { name: "所属公司" }))
    await user.click(await screen.findByRole("option", { name: TENANT_A.name }))
    await user.click(within(dialog).getByRole("combobox", { name: "地区 省级" }))
    await user.click(await screen.findByRole("option", { name: "北京市" }))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(fake.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "authority",
          name: "测试-新增主管部门（测试）",
          regionCodes: ["11"],
        }),
        TENANT_A.id,
      )
    })
    expect(await screen.findByText("TestOnlyTempPass2345")).toBeInTheDocument()
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(window.location.href).not.toContain("TestOnlyTempPass2345")

    await user.click(screen.getByRole("button", { name: "我已记录" }))
    expect(screen.queryByText("TestOnlyTempPass2345")).not.toBeInTheDocument()
  })

  it("展开联系人显示重置口令，新增联系人使用名册行的 tenantId", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({
      list: async (params) => ({
        ok: true,
        data: {
          items: ROWS,
          total: ROWS.length,
          page: params.page,
          pageSize: params.pageSize,
        },
      }),
    })
    renderPage(1, fake)
    await screen.findByText(TENANT_A.name)

    await user.click(screen.getByRole("button", { name: "联系人" }))
    const panel = await screen.findByRole("region", { name: `${ROWS[0]!.name} 的联系人账号` })
    expect(within(panel).getByText(ACCOUNT.name)).toBeInTheDocument()
    expect(openActions(within(panel)).getByRole("button", { name: "重置口令" })).toBeInTheDocument()

    await user.click(within(panel).getByRole("button", { name: "新增联系人" }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText("姓名"), "测试-新联系人（测试）")
    await user.type(within(dialog).getByLabelText("联系电话"), "19900001234")
    await within(dialog).findByText("测试-项目甲（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(fake.openContact).toHaveBeenCalledWith(
        ROWS[0]!.id,
        "authority",
        expect.objectContaining({ name: "测试-新联系人（测试）", phone: "19900001234" }),
        TENANT_A.id,
      )
    })
  })

  it("真实名册形状经平台适配器归一化后渲染，缺资料字段也不崩溃", async () => {
    const rosterItem = {
      id: "77777777-7777-4777-8777-777777777777",
      tenantId: TENANT_A.id,
      tenantName: TENANT_A.name,
      type: "authority",
      name: "测试-真实名册主管部门（测试）",
      isActive: true,
      accountStatus: "unopened",
      workerCount: 0,
      regionCodes: ["11", "1101"],
      regionPath: [
        { code: "11", name: "北京市" },
        { code: "1101", name: "市辖区" },
      ],
      level: 2,
      projectCount: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
    }
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({ items: [rosterItem], total: 1, page: 1, pageSize: 10 }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)
    setToken("test-platform-authority-token-0123456789", false)
    try {
      render(
        <PlatformAuthorityPage
          level={2}
          api={createPlatformPartiesPageApi()}
          tenantsApi={createTenantsApi()}
        />,
      )

      expect(await screen.findByText(rosterItem.name)).toBeInTheDocument()
      expect(screen.getByText(TENANT_A.name)).toBeInTheDocument()
      expect(screen.getByText("北京市 / 市辖区")).toBeInTheDocument()
      expect(screen.queryByRole("alert")).not.toBeInTheDocument()

      const [url] = fetchMock.mock.calls[0] as [string, RequestInit?]
      expect(url).toContain("/platform/party-accounts?")
      expect(url).toContain("type=authority")
      expect(url).toContain("level=2")
    } finally {
      clearToken()
      vi.unstubAllGlobals()
    }
  })
})

describe("F-90-3b 平台主管部门编辑与重置口令", () => {
  it("市级编辑必须选到市，按乙公司名册行保存；切到省级清除重置口令", async () => {
    const user = userEvent.setup()
    const [base] = ROWS
    const first = {
      ...base!,
      name: "（测试）甲主管部门",
      level: 2,
      regionCodes: ["11", "1101"],
    }
    const second = {
      ...first,
      id: "88888888-8888-4888-8888-888888888888",
      tenantId: TENANT_B.id,
      tenantName: TENANT_B.name,
      name: "（测试）乙主管部门",
    }
    const updatedName = "（测试）乙主管部门新名称"
    const temporaryPassword = "TestOnlyAuthorityReset5678"
    const json = (data: unknown, status = 200) => Response.json(data, { status })
    let saved = false
    const fetchMock = vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input, window.location.origin)
      const tenantId = url.searchParams.get("tenantId")
      if (url.pathname.endsWith("/platform/party-accounts")) {
        const items = url.searchParams.get("level") === "1"
          ? [base]
          : [first, saved ? { ...second, name: updatedName } : second]
        return json({ items, total: items.length, page: 1, pageSize: 10 })
      }
      if (url.pathname.endsWith("/platform/party-regions")) {
        const parent = url.searchParams.get("parent")
        return json({
          ...REGION_OPTIONS,
          items: parent === "31"
            ? [{ code: "3101", name: "市辖区", hasChildren: true }]
            : parent === "11"
              ? [{ code: "1101", name: "市辖区", hasChildren: true }]
              : [...REGION_OPTIONS.items, { code: "31", name: "上海市", hasChildren: true }],
        })
      }
      const pathname = `/platform/parties/${second.id}`
      if (!url.pathname.includes(pathname) || tenantId !== TENANT_B.id) {
        return json({ code: "NOT_FOUND", message: "（测试）目标公司不匹配" }, 404)
      }
      const party = {
        id: second.id,
        type: "authority",
        name: saved ? updatedName : second.name,
        creditCode: null,
        region: null,
        regionCodes: saved ? ["31", "3101"] : ["11", "1101"],
        regionPath: [
          saved ? { code: "31", name: "上海市" } : { code: "11", name: "北京市" },
          saved ? { code: "3101", name: "市辖区" } : { code: "1101", name: "市辖区" },
        ],
        level: 2,
        contactName: null,
        contactPhone: null,
        remark: null,
        isActive: true,
        projectIds: [],
        projectCount: 0,
        workerCount: 0,
        accountStatus: "opened",
      }
      if (url.pathname.endsWith(pathname) && init.method === "GET") {
        return json({ party, legacyContact: null, accounts: [ACCOUNT], projects: [] })
      }
      if (url.pathname.endsWith(pathname) && init.method === "PATCH") {
        saved = true
        return json({ ...party, name: updatedName })
      }
      if (url.pathname.endsWith(`${pathname}/contacts/${ACCOUNT.memberId}/reset-password`) && init.method === "POST") {
        return json({ temporaryPassword })
      }
      return json({ code: "NOT_FOUND", message: "（测试）路径不匹配" }, 404)
    })
    vi.stubGlobal("fetch", fetchMock)
    setToken("test-platform-authority-edit-reset", false)
    const tenantsApi = createTenantsApi()
    try {
      const view = render(<PlatformAuthorityPage level={2} tenantsApi={tenantsApi} />)
      expect(await screen.findByText(first.name)).toBeInTheDocument()
      const row = await screen.findByRole("row", { name: new RegExp(second.name, "u") })
      await user.click(openActions(within(row)).getByRole("button", { name: "编辑" }))
      const dialog = within(await screen.findByRole("dialog", { name: "编辑参建单位" }))
      expect(dialog.getByRole("textbox", { name: "所属公司" })).toHaveValue(TENANT_B.name)
      expect(dialog.getByRole("textbox", { name: "所属公司" })).toHaveAttribute("readonly")
      expect(dialog.queryByRole("combobox", { name: "地区 区级" })).not.toBeInTheDocument()
      const name = dialog.getByRole("textbox", { name: "单位名称" })
      await user.clear(name)
      await user.type(name, updatedName)

      await user.click(dialog.getByRole("combobox", { name: "地区 省级" }))
      await user.click(await screen.findByRole("option", { name: "上海市" }))
      await user.click(dialog.getByRole("button", { name: "保存" }))
      expect(await dialog.findByText("地区须选择到省级、市级")).toBeInTheDocument()
      expect(fetchMock.mock.calls.filter(([, init]) => init.method === "PATCH")).toHaveLength(0)

      await waitFor(() => expect(dialog.getByRole("combobox", { name: "地区 市级" })).toBeEnabled())
      await user.click(dialog.getByRole("combobox", { name: "地区 市级" }))
      await user.click(await screen.findByRole("option", { name: "市辖区" }))
      await user.click(dialog.getByRole("button", { name: "保存" }))
      const updated = await screen.findByRole("row", { name: new RegExp(updatedName, "u") })
      expect(within(updated).getByRole("cell", { name: TENANT_B.name })).toBeInTheDocument()
      const patches = fetchMock.mock.calls.filter(([, init]) => init.method === "PATCH")
      expect(patches).toHaveLength(1)
      expect(patches[0]![0]).toContain(`/platform/parties/${second.id}?type=authority&tenantId=${TENANT_B.id}`)
      expect(JSON.parse(String(patches[0]![1].body))).toStrictEqual({
        name: updatedName,
        regionCodes: ["31", "3101"],
      })

      await user.click(within(updated).getByRole("button", { name: "联系人" }))
      const panel = within(await screen.findByRole("region", { name: `${updatedName} 的联系人账号` }))
      await user.click(openActions(panel).getByRole("button", { name: "重置口令" }))
      await user.click(await screen.findByRole("button", { name: "确认重置" }))
      expect(await screen.findByTestId("one-time-password")).toHaveTextContent(temporaryPassword)
      const resets = fetchMock.mock.calls.filter(([, init]) => init.method === "POST")
      expect(resets).toHaveLength(1)
      expect(resets[0]![0]).toContain(`/platform/parties/${second.id}/contacts/${ACCOUNT.memberId}/reset-password?type=authority&tenantId=${TENANT_B.id}`)

      view.rerender(<PlatformAuthorityPage level={1} tenantsApi={tenantsApi} />)
      expect(await screen.findByText(base!.name)).toBeInTheDocument()
      expect(screen.queryByText(temporaryPassword)).not.toBeInTheDocument()
      view.rerender(<PlatformAuthorityPage level={2} tenantsApi={tenantsApi} />)
      expect(await screen.findByText(updatedName)).toBeInTheDocument()
      expect(screen.queryByTestId("one-time-password")).not.toBeInTheDocument()
    } finally {
      clearToken()
      vi.unstubAllGlobals()
    }
  })
})
