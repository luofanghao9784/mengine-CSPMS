import { openActions } from "@/test/open-actions"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type {
  PartiesPageApi,
  PartiesPageListParams,
} from "@/components/company/parties-page-api"
import type { ApiResult } from "@/lib/api/client"
import { formatCompanyProjectOption, type CompanyProjectOption } from "@/lib/api/company-project-options"
import { ApiError } from "@/lib/api/errors"
import type {
  PartyAccount,
  PartyCreateResult,
  PartyDetail,
  PartyListItem,
  PartyListResponse,
  PartyRegionChildrenResponse,
} from "@/lib/api/parties"
import { getApiActiveTenantId, setApiActiveTenantId } from "@/lib/api/session-tenant"
import { clearToken, setToken } from "@/lib/api/token-store"

import { createPlatformPartiesPageApi } from "./platform-parties-page-api"
import {
  PlatformContractorPage,
  PlatformOwnerPage,
} from "./platform-owner-contractor-pages"
import type {
  PlatformTenantList,
  PlatformTenantRow,
  PlatformTenantsApi,
} from "./platform-tenant-accounts-api"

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

const OWNER_ROW: PartyListItem = {
  id: "44444444-4444-4444-8444-444444444444",
  type: "owner",
  tenantId: TENANT_A.id,
  tenantName: TENANT_A.name,
  name: "测试-建设单位（测试）",
  creditCode: "91350100MA0000000X",
  region: null,
  regionCodes: null,
  regionPath: null,
  level: null,
  contactName: null,
  contactPhone: null,
  remark: null,
  isActive: true,
  projectIds: [],
  projectCount: 3,
  workerCount: 0,
}

const CONTRACTOR_ROW: PartyListItem = {
  id: "55555555-5555-4555-8555-555555555555",
  type: "contractor",
  tenantId: TENANT_A.id,
  tenantName: TENANT_A.name,
  name: "测试-施工单位（测试）",
  creditCode: null,
  region: null,
  regionCodes: null,
  regionPath: null,
  level: null,
  contactName: null,
  contactPhone: null,
  remark: null,
  isActive: true,
  projectIds: [],
  projectCount: 1,
  workerCount: 7,
}

const CONTRACTOR_EMPTY_ROW: PartyListItem = {
  ...CONTRACTOR_ROW,
  id: "66666666-6666-4666-8666-666666666666",
  name: "测试-零人施工单位（测试）",
  workerCount: 0,
}

const PROJECT_A = { id: "77777777-7777-4777-8777-777777777777", name: "测试-项目甲（测试）", code: "PRJ-甲" }
const PROJECT_B = { id: "88888888-8888-4888-8888-888888888888", name: "测试-项目乙（测试）", code: "PRJ-乙" }
const UNLINKED_PROJECT = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "测试-未关联项目（测试）", code: "PRJ-未关联" }
const PROJECT_OPTIONS: Record<string, CompanyProjectOption[]> = {
  [TENANT_A.id]: [PROJECT_A, UNLINKED_PROJECT],
  [TENANT_B.id]: [PROJECT_B],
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

function createTenantsApi(list?: PlatformTenantsApi["list"]): PlatformTenantsApi {
  return {
    list:
      list ??
      vi.fn(async (): Promise<ApiResult<PlatformTenantList>> => ({
        ok: true,
        data: {
          items: [tenantRow(TENANT_A), tenantRow(TENANT_B)],
          total: 2,
          page: 1,
          pageSize: 100,
        },
      })),
    detail: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    setActive: vi.fn(),
    remove: vi.fn(),
  }
}

const INACTIVE_TENANT = {
  ...tenantRow({ id: "99999999-9999-4999-8999-999999999999", name: "测试-停用公司（测试）" }),
  isActive: false,
}

function createTenantsApiWithInactiveTenant(): PlatformTenantsApi {
  const items = [tenantRow(TENANT_A), INACTIVE_TENANT]
  return createTenantsApi(async () => ({
    ok: true,
    data: { items, total: items.length, page: 1, pageSize: 100 },
  }))
}

interface FakeApiOptions {
  readonly rows?: readonly PartyListItem[]
}

function createFakeApi(options: FakeApiOptions = {}) {
  const rows = options.rows ?? [OWNER_ROW]
  const party = rows[0] ?? OWNER_ROW
  const detailData: PartyDetail = {
    party,
    legacyContact: null,
    accounts: [ACCOUNT],
    projects: [PROJECT_A],
  }
  const list = vi.fn(
    async (params: PartiesPageListParams): Promise<ApiResult<PartyListResponse>> => ({
      ok: true,
      data: { items: [...rows], total: rows.length, page: params.page, pageSize: params.pageSize },
    }),
  )
  const detail = vi.fn(async (): Promise<ApiResult<PartyDetail>> => ({
    ok: true,
    data: detailData,
  }))
  const create = vi.fn<PartiesPageApi["create"]>(async (): Promise<ApiResult<PartyCreateResult>> => ({
    ok: true,
    data: {
      ...party,
      account: ACCOUNT,
      temporaryPassword: "TestOnlyTempPass2345",
    },
  }))
  const update = vi.fn(async () => ({ ok: true as const, data: party }))
  const remove = vi.fn<PartiesPageApi["delete"]>(async () => ({ ok: true, data: undefined }))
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
  const listProjectOptions = vi.fn<PartiesPageApi["listProjectOptions"]>(async (tenantId) => ({
    ok: true,
    data: PROJECT_OPTIONS[tenantId ?? ""] ?? [],
  }))
  const listRegions = vi.fn(async () => ({ ok: true as const, data: REGION_OPTIONS }))

  const api: PartiesPageApi = {
    list,
    detail,
    create,
    update,
    delete: remove,
    openContact,
    updateContact,
    setContactActive,
    deleteContact,
    listProjectOptions,
    listRegions,
  }
  return { api, list, detail, create, update, remove, openContact, updateContact, setContactActive, deleteContact, listProjectOptions }
}

describe("F-90-6 平台建设单位账号页", () => {
  it("固定 owner 类型、不显示分类 tab，隐藏平台名册没有的信用代码列", async () => {
    const fake = createFakeApi()
    render(<PlatformOwnerPage api={fake.api} tenantsApi={createTenantsApi()} />)

    expect(screen.getByRole("heading", { level: 2, name: "建设单位" })).toBeInTheDocument()
    expect(screen.queryAllByRole("tab")).toHaveLength(0)
    await screen.findByText(OWNER_ROW.name)
    await waitFor(() => {
      expect(fake.list).toHaveBeenCalledWith(
        expect.objectContaining({ type: "owner", page: 1, pageSize: 10 }),
      )
    })
    // 建设/施工页不传 level，且不出现主管部门的地区字段。
    expect(fake.list.mock.calls[0]?.[0]).not.toHaveProperty("level")
    expect(screen.getByRole("columnheader", { name: "所属公司" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "关联项目数" })).toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "信用代码" })).not.toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "地区" })).not.toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "级别" })).not.toBeInTheDocument()
    expect(screen.getByText(TENANT_A.name)).toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "旧联系人" })).not.toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "旧联系方式" })).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole("button", { name: "使用说明" }))
    expect(screen.getByText("按所属公司维护建设单位资料与联系人账号；项目授权只能选择所属公司已有项目。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "新增建设单位" })).toBeInTheDocument()
    expect(openActions().getByRole("button", { name: "编辑" })).toBeInTheDocument()
  })

  it("新建建设单位未选所属公司时提示必填且不提交", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi()
    render(<PlatformOwnerPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "新增建设单位" }))
    const form = within(await screen.findByRole("dialog", { name: "新增建设单位" }))

    await user.click(form.getByLabelText(/单位名称/u))
    await user.paste("测试-新增建设单位（测试）")
    await user.click(form.getByLabelText(/统一社会信用代码/u))
    await user.paste("91350100MA0000000X")
    await user.click(form.getByRole("button", { name: "保存" }))
    expect(await form.findByRole("alert")).toHaveTextContent("请选择所属公司")
    expect(form.getByRole("combobox", { name: "所属公司" })).toHaveAccessibleDescription("请选择所属公司")
    expect(fake.create).not.toHaveBeenCalled()
    expect(fake.listProjectOptions).not.toHaveBeenCalled()
  })

  it("新建建设单位按所属公司加载项目，换公司清空勾选并重取候选", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi()
    let resolveTenantBProjects!: (result: ApiResult<CompanyProjectOption[]>) => void
    const tenantBProjects = new Promise<ApiResult<CompanyProjectOption[]>>((resolve) => {
      resolveTenantBProjects = resolve
    })
    fake.listProjectOptions.mockImplementation(async (tenantId) => {
      if (tenantId === TENANT_B.id) return tenantBProjects
      return { ok: true, data: PROJECT_OPTIONS[tenantId ?? ""] ?? [] }
    })
    render(<PlatformOwnerPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "新增建设单位" }))
    const form = within(await screen.findByRole("dialog", { name: "新增建设单位" }))
    const company = form.getByRole("combobox", { name: "所属公司" })

    await user.click(company)
    await user.click(await screen.findByRole("option", { name: TENANT_A.name }))
    await waitFor(() => {
      expect(fake.listProjectOptions).toHaveBeenCalledWith(TENANT_A.id)
    })
    const projectA = await form.findByRole("checkbox", {
      name: "关联项目 测试-项目甲（测试）",
    })
    await user.click(projectA)
    expect(projectA).toBeChecked()
    const contactProjectA = form.getByRole("checkbox", {
      name: "首联系人项目 测试-项目甲（测试）",
    })
    await user.click(contactProjectA)
    expect(contactProjectA).toBeChecked()

    await user.click(company)
    await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
    await waitFor(() => {
      expect(fake.listProjectOptions).toHaveBeenLastCalledWith(TENANT_B.id)
    })
    // 乙公司的候选请求仍在进行，甲公司的项目与首联系人勾选已不可见。
    expect(form.queryByLabelText("关联项目 测试-项目甲（测试）")).not.toBeInTheDocument()
    expect(form.queryByLabelText("首联系人项目 测试-项目甲（测试）")).not.toBeInTheDocument()
    expect(form.getByText("正在加载当前公司项目…")).toBeInTheDocument()

    await act(async () => {
      resolveTenantBProjects({ ok: true, data: [PROJECT_B] })
    })
    const projectB = await form.findByRole("checkbox", {
      name: "关联项目 测试-项目乙（测试）",
    })
    expect(projectB).not.toBeChecked()
    expect(form.getAllByRole("checkbox", { name: /^关联项目 /u })).toEqual([projectB])
  })

  it("新建建设单位换公司后提交，单位与首联系人项目为空，口令只显示一次", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [] })
    render(<PlatformOwnerPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByText("新增建设单位", { selector: "button" }))
    const form = within(await screen.findByLabelText("新增建设单位", { selector: '[role="dialog"]' }))
    const company = form.getByLabelText("所属公司")

    await user.click(form.getByLabelText(/单位名称/u))
    await user.paste("测试-新增建设单位（测试）")
    await user.click(form.getByLabelText(/统一社会信用代码/u))
    await user.paste("91350100MA0000000X")
    await user.click(form.getByLabelText("首联系人姓名"))
    await user.paste(ACCOUNT.name)
    await user.click(form.getByLabelText("首联系人联系电话"))
    await user.paste("19900001234")

    // 先勾选甲公司的单位项目和首联系人项目，再验证切换后的提交参数。
    await user.click(company)
    await user.click(await screen.findByRole("option", { name: TENANT_A.name }))
    await user.click(await form.findByLabelText("关联项目 测试-项目甲（测试）"))
    await user.click(form.getByRole("checkbox", { name: "首联系人项目 测试-项目甲（测试）" }))
    await user.click(company)
    await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
    await form.findByLabelText("关联项目 测试-项目乙（测试）")

    await user.click(form.getByText("保存", { selector: "button" }))
    await waitFor(() => {
      expect(fake.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "owner",
          name: "测试-新增建设单位（测试）",
          projectIds: [],
          firstContact: { name: ACCOUNT.name, phone: "19900001234", partyAccess: 1, projectIds: [] },
        }),
        TENANT_B.id,
      )
    })

    // 一次性口令关闭后清除，也不会写入浏览器存储或 URL。
    expect(await screen.findByText("TestOnlyTempPass2345")).toBeInTheDocument()
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(window.location.href).not.toContain("TestOnlyTempPass2345")
    await user.click(screen.getByText("我已记录", { selector: "button" }))
    expect(screen.queryByText("TestOnlyTempPass2345")).not.toBeInTheDocument()
  })
})

describe("F-90-6 平台施工单位账号页", () => {
  it("平台施工单位名册隐藏旧联系人两列", async () => {
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    expect(await screen.findByRole("cell", { name: CONTRACTOR_ROW.name })).toBeInTheDocument()

    expect(screen.queryByRole("columnheader", { name: "旧联系人" })).not.toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "旧联系方式" })).not.toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "所属公司" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "施工人数" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "联系人账号" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "单位操作" })).toBeInTheDocument()
  })

  it("固定 contractor 类型，施工人数显示名册真实施工计数且零人显示 0", async () => {
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW, CONTRACTOR_EMPTY_ROW] })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)

    expect(screen.getByRole("heading", { level: 2, name: "施工单位" })).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole("button", { name: "使用说明" }))
    expect(screen.getByText("按所属公司维护施工单位资料与联系人账号；项目授权只能选择所属公司已有项目。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "新增施工单位" })).toBeInTheDocument()
    await screen.findByText(CONTRACTOR_ROW.name)
    await waitFor(() => {
      expect(fake.list).toHaveBeenCalledWith(
        expect.objectContaining({ type: "contractor", page: 1, pageSize: 10 }),
      )
    })
    expect(fake.list.mock.calls[0]?.[0]).not.toHaveProperty("level")

    expect(screen.getByRole("columnheader", { name: "施工人数" })).toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "信用代码" })).not.toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "地区" })).not.toBeInTheDocument()

    const workerRow = screen.getByRole("row", { name: new RegExp(CONTRACTOR_ROW.name, "u") })
    expect(within(workerRow).getByRole("cell", { name: "7" })).toBeInTheDocument()
    const emptyRow = screen.getByRole("row", { name: new RegExp(CONTRACTOR_EMPTY_ROW.name, "u") })
    expect(within(emptyRow).getByRole("cell", { name: "0" })).toBeInTheDocument()

    // 新建弹窗按施工类型提交，不再出现主管部门的地区字段。
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "新增施工单位" }))
    const dialog = await screen.findByRole("dialog", { name: "新增施工单位" })
    expect(within(dialog).queryByRole("checkbox", { name: "首联系人访问权限 首页" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("combobox", { name: "地区 省级" })).not.toBeInTheDocument()
  })

  it("新建施工单位未选所属公司时提示必填且不提交", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "新增施工单位" }))
    const form = within(await screen.findByRole("dialog", { name: "新增施工单位" }))

    await user.click(form.getByLabelText(/单位名称/u))
    await user.paste(CONTRACTOR_ROW.name)
    await user.click(form.getByRole("button", { name: "保存" }))
    expect(await form.findByRole("alert")).toHaveTextContent("请选择所属公司")
    expect(fake.create).not.toHaveBeenCalled()
    expect(fake.listProjectOptions).not.toHaveBeenCalled()
  })

  it("新建施工单位加载项目失败时禁用保存，按所选公司重试", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    fake.listProjectOptions.mockResolvedValueOnce({
      ok: false,
      error: new ApiError("测试-项目候选不可用", { code: "INTERNAL", status: 500, requestId: "test-project-options" }),
    })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "新增施工单位" }))
    const form = within(await screen.findByRole("dialog", { name: "新增施工单位" }))

    await user.click(form.getByLabelText(/单位名称/u))
    await user.paste(CONTRACTOR_ROW.name)
    await user.click(form.getByRole("combobox", { name: "所属公司" }))
    await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
    const retry = await form.findByRole("button", { name: "重试" })
    expect(retry.closest('[role="alert"]')).toHaveTextContent("测试-项目候选不可用")
    expect(form.getByRole("button", { name: "保存" })).toBeDisabled()
    await user.click(retry)
    expect(fake.listProjectOptions.mock.calls).toEqual([[TENANT_B.id], [TENANT_B.id]])
    await form.findByRole("checkbox", { name: "关联项目 测试-项目乙（测试）" })
  })

  it("新建施工单位候选成功返回空列表时显示两个项目区的空态", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    fake.listProjectOptions.mockResolvedValueOnce({ ok: true, data: [] })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "新增施工单位" }))
    const form = within(await screen.findByRole("dialog", { name: "新增施工单位" }))
    const projects = within(form.getByRole("group", { name: "关联项目" }))
    const contactProjects = within(form.getByRole("group", { name: "首联系人项目" }))
    expect(projects.getByText("请先选择所属公司。")).toBeInTheDocument()

    await user.click(form.getByRole("combobox", { name: "所属公司" }))
    await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
    expect(await projects.findByText("当前公司暂无可关联项目。")).toBeInTheDocument()
    expect(contactProjects.getByText("当前公司暂无可选项目。")).toBeInTheDocument()
    expect(fake.listProjectOptions.mock.calls).toEqual([[TENANT_B.id]])
    expect(form.queryByRole("button", { name: "重试" })).not.toBeInTheDocument()
    expect(form.getByRole("button", { name: "保存" })).toBeEnabled()
  })

  it("新建施工单位提交关联项目与首联系人项目到所选公司", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    fake.listProjectOptions.mockResolvedValueOnce({
      ok: false,
      error: new ApiError("测试-项目候选不可用", { code: "INTERNAL", status: 500, requestId: "test-project-options" }),
    })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "新增施工单位" }))
    const form = within(await screen.findByRole("dialog", { name: "新增施工单位" }))

    await user.click(form.getByLabelText(/单位名称/u))
    await user.paste(CONTRACTOR_ROW.name)
    await user.click(form.getByRole("combobox", { name: "所属公司" }))
    await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
    await user.click(await form.findByRole("button", { name: "重试" }))

    const projectLabel = "测试-项目乙（测试）"
    const projectB = await form.findByRole("checkbox", { name: `关联项目 ${projectLabel}` })
    expect(form.queryByRole("checkbox", { name: `首联系人项目 ${projectLabel}` })).not.toBeInTheDocument()
    await user.click(projectB)
    await user.click(form.getByRole("checkbox", { name: `首联系人项目 ${projectLabel}` }))
    await user.click(form.getByLabelText("首联系人姓名"))
    await user.paste(ACCOUNT.name)
    await user.click(form.getByLabelText("首联系人联系电话"))
    await user.paste("19900001234")
    await user.click(form.getByRole("button", { name: "保存" }))
    expect(fake.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "contractor",
        projectIds: [PROJECT_B.id],
        firstContact: { name: ACCOUNT.name, phone: "19900001234", projectIds: [PROJECT_B.id] },
      }),
      TENANT_B.id,
    )
  })

  it("单位停用和软删按行指定公司，删除冲突沿用确认框与接口原因", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    const conflict = "该单位仍有关联施工人员，不能删除"
    fake.remove.mockResolvedValueOnce({
      ok: false,
      error: new ApiError(conflict, { code: "CONFLICT", status: 409, requestId: "test-delete-party" }),
    })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("switch", { name: `${CONTRACTOR_ROW.name} 启用状态` }))
    const deactivate = await screen.findByRole("dialog", { name: "停用参建单位？" })
    expect(fake.update).not.toHaveBeenCalled()
    await user.click(within(deactivate).getByRole("button", { name: "确认停用" }))
    expect(fake.update).toHaveBeenCalledWith(CONTRACTOR_ROW.id, "contractor", { isActive: false }, TENANT_A.id)

    await screen.findByRole("button", { name: "更多操作" })
    await user.click(openActions().getByRole("button", { name: "删除" }))
    const remove = await screen.findByRole("dialog", { name: "删除参建单位？" })
    expect(fake.remove).not.toHaveBeenCalled()
    await user.click(within(remove).getByRole("button", { name: "确认删除" }))
    expect(await within(remove).findByRole("alert")).toHaveTextContent(conflict)
    expect(fake.remove).toHaveBeenCalledExactlyOnceWith(CONTRACTOR_ROW.id, "contractor", TENANT_A.id)
  })

  it("展开、添加和编辑联系人均按行指定公司，只能授权单位已关联项目", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "联系人" }))
    const panel = within(await screen.findByRole("region", { name: `${CONTRACTOR_ROW.name} 的联系人账号` }))
    expect(fake.detail).toHaveBeenCalledWith(CONTRACTOR_ROW.id, "contractor", TENANT_A.id)
    expect(panel.getByRole("cell", { name: ACCOUNT.phoneMasked ?? "" })).toBeInTheDocument()
    expect(openActions(panel).getByRole("button", { name: "重置口令" })).toBeInTheDocument()

    await user.click(panel.getByRole("button", { name: "新增联系人" }))
    const add = within(await screen.findByRole("dialog", { name: "新增联系人" }))
    await user.type(add.getByLabelText("姓名"), ACCOUNT.name)
    await user.type(add.getByLabelText("联系电话"), "19900001234")
    const projectA = await add.findByRole("checkbox", { name: /测试-项目甲/u })
    expect(add.queryByRole("checkbox", { name: /测试-未关联项目/u })).not.toBeInTheDocument()
    expect(fake.listProjectOptions).toHaveBeenCalledWith(TENANT_A.id)
    await user.click(projectA)
    await user.click(add.getByRole("button", { name: "保存" }))
    expect(fake.openContact).toHaveBeenCalledWith(
      CONTRACTOR_ROW.id,
      "contractor",
      { name: ACCOUNT.name, phone: "19900001234", projectIds: [PROJECT_A.id] },
      TENANT_A.id,
    )
    await user.click(await screen.findByRole("button", { name: "我已记录" }))

    await user.click(openActions(panel).getByRole("button", { name: "编辑" }))
    const edit = within(await screen.findByRole("dialog", { name: "编辑联系人" }))
    await user.click(await edit.findByRole("checkbox", { name: /测试-项目甲/u }))
    await user.click(edit.getByRole("button", { name: "保存" }))
    expect(fake.updateContact).toHaveBeenCalledWith(
      CONTRACTOR_ROW.id, "contractor", ACCOUNT.memberId, { projectIds: [PROJECT_A.id] }, TENANT_A.id,
    )
  })

  it("联系人停用和软删需确认，且按行指定公司", async () => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [CONTRACTOR_ROW] })
    render(<PlatformContractorPage api={fake.api} tenantsApi={createTenantsApi()} />)
    await user.click(await screen.findByRole("button", { name: "联系人" }))
    const panel = within(await screen.findByRole("region", { name: `${CONTRACTOR_ROW.name} 的联系人账号` }))

    await user.click(openActions(panel).getByRole("button", { name: "停用" }))
    const deactivate = within(await screen.findByRole("dialog", { name: "停用联系人？" }))
    expect(fake.setContactActive).not.toHaveBeenCalled()
    await user.click(deactivate.getByRole("button", { name: "确认停用" }))
    expect(fake.setContactActive).toHaveBeenCalledExactlyOnceWith(
      CONTRACTOR_ROW.id, "contractor", ACCOUNT.memberId, false, TENANT_A.id,
    )

    await user.click(openActions(panel).getByRole("button", { name: "删除" }))
    const remove = within(await screen.findByRole("dialog", { name: "删除联系人账号？" }))
    expect(fake.deleteContact).not.toHaveBeenCalled()
    await user.click(remove.getByRole("button", { name: "确认删除" }))
    expect(fake.deleteContact).toHaveBeenCalledExactlyOnceWith(
      CONTRACTOR_ROW.id, "contractor", ACCOUNT.memberId, TENANT_A.id,
    )
  })
})

describe("F-90-6 所属公司候选（与主管部门页共用）", () => {
  it.each([
    ["建设单位", PlatformOwnerPage, OWNER_ROW],
    ["施工单位", PlatformContractorPage, CONTRACTOR_ROW],
  ] as const)("新建%s的所属公司只列启用公司", async (label, Page, row) => {
    const user = userEvent.setup()
    const fake = createFakeApi({ rows: [row] })
    render(<Page api={fake.api} tenantsApi={createTenantsApiWithInactiveTenant()} />)

    const title = `新增${label}`
    await user.click(await screen.findByRole("button", { name: title }))
    const dialog = await screen.findByRole("dialog", { name: title })
    await user.click(within(dialog).getByRole("combobox", { name: "所属公司" }))
    expect(await screen.findByRole("option", { name: TENANT_A.name })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: INACTIVE_TENANT.name })).not.toBeInTheDocument()
  })

  it.each([
    { Page: PlatformOwnerPage, row: OWNER_ROW },
    { Page: PlatformContractorPage, row: CONTRACTOR_ROW },
  ])("$row.type 取完公司分页后可按第二页公司筛选，清除筛选时不传 tenantId", async ({ Page, row }) => {
    const user = userEvent.setup()
    const list = vi.fn<PlatformTenantsApi["list"]>(async ({ page, pageSize }) => ({
      ok: true,
      data: { items: [tenantRow(page === 1 ? TENANT_A : TENANT_B)], page, pageSize, total: 2 },
    }))
    const fake = createFakeApi({ rows: [row] })
    render(<Page api={fake.api} tenantsApi={createTenantsApi(list)} />)
    expect(screen.getByText("所属公司候选加载中…")).toBeInTheDocument()
    await screen.findByText(row.name)

    const filter = screen.getByRole("combobox", { name: "按所属公司筛选" })
    await user.click(filter)
    await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
    expect(list.mock.calls).toEqual([[{ page: 1, pageSize: 100 }], [{ page: 2, pageSize: 100 }]])
    expect(fake.list).toHaveBeenLastCalledWith(expect.objectContaining({ type: row.type, tenantId: TENANT_B.id, page: 1 }))

    await user.click(filter)
    await user.click(await screen.findByRole("option", { name: "全部公司" }))
    expect(fake.list.mock.lastCall?.[0]).not.toHaveProperty("tenantId")
  })
  it("候选加载失败给出重试，重试成功后可用于新建单位", async () => {
    const user = userEvent.setup()
    const list = vi
      .fn<PlatformTenantsApi["list"]>()
      .mockResolvedValueOnce({
        ok: false,
        error: new ApiError("公司列表暂时无法加载", {
          code: "INTERNAL",
          status: 500,
          requestId: "test-platform-tenants",
        }),
      })
      .mockResolvedValue({
        ok: true,
        data: {
          items: [tenantRow(TENANT_A)],
          total: 1,
          page: 1,
          pageSize: 100,
        },
      })
    const fake = createFakeApi()
    render(<PlatformOwnerPage api={fake.api} tenantsApi={createTenantsApi(list)} />)

    expect(await screen.findByRole("alert")).toHaveTextContent("所属公司候选加载失败")
    await user.click(screen.getByRole("button", { name: "重试" }))
    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(2)
    })

    await user.click(await screen.findByRole("button", { name: "新增建设单位" }))
    const dialog = await screen.findByRole("dialog", { name: "新增建设单位" })
    await user.click(within(dialog).getByRole("combobox", { name: "所属公司" }))
    expect(await screen.findByRole("option", { name: TENANT_A.name })).toBeInTheDocument()
  })
})

describe("F-90-6 与真实平台名册同形状的适配器归一化", () => {
  const OWNER_ROSTER = {
    id: "99999999-9999-4999-8999-999999999999",
    tenantId: TENANT_A.id,
    tenantName: TENANT_A.name,
    type: "owner",
    name: "测试-真实名册建设单位（测试）",
    isActive: true,
    accountStatus: "unopened",
    workerCount: 0,
    regionCodes: null,
    // 后端 `listItemResponse`：regionCodes 为 null 时 regionPath 与 level 都为 null。
    regionPath: null,
    level: null,
    projectCount: 4,
    createdAt: "2026-01-01T00:00:00.000Z",
  }

  const CONTRACTOR_ROSTER = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    tenantId: TENANT_B.id,
    tenantName: TENANT_B.name,
    type: "contractor",
    name: "测试-真实名册施工单位（测试）",
    isActive: true,
    accountStatus: "unopened",
    workerCount: 9,
    regionCodes: null,
    regionPath: null,
    level: null,
    projectCount: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  }

  function stubRosterFetch(rosterItem: typeof OWNER_ROSTER | typeof CONTRACTOR_ROSTER) {
    const fetchMock = vi.fn(async (input: string) => {
      const url = new URL(input, window.location.origin)
      if (!url.pathname.endsWith("/platform/party-accounts")) return new Response(null, { status: 404 })
      return new Response(
        JSON.stringify({ items: [rosterItem], total: 1, page: 1, pageSize: 10 }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    })
    vi.stubGlobal("fetch", fetchMock)
    setToken("test-platform-owner-contractor-token-0123456789", false)
    return fetchMock
  }

  it("owner 行（regionCodes/regionPath/level 均为 null、无 creditCode）渲染所属公司与关联项目数", async () => {
    const fetchMock = stubRosterFetch(OWNER_ROSTER)
    try {
      render(
        <PlatformOwnerPage api={createPlatformPartiesPageApi()} tenantsApi={createTenantsApi()} />,
      )

      const row = await screen.findByRole("row", { name: new RegExp(OWNER_ROSTER.name, "u") })
      expect(within(row).getByRole("cell", { name: TENANT_A.name })).toBeInTheDocument()
      expect(within(row).getByRole("cell", { name: "4" })).toBeInTheDocument()
      expect(screen.queryByRole("alert")).not.toBeInTheDocument()
      expect(screen.queryByRole("columnheader", { name: "信用代码" })).not.toBeInTheDocument()

      const urls = fetchMock.mock.calls.map(([input]) => String(input))
      const rosterUrl = urls.find((url) => url.includes("/platform/party-accounts?"))
      expect(rosterUrl).toContain("type=owner")
      expect(rosterUrl).not.toContain("level=")
    } finally {
      clearToken()
      vi.unstubAllGlobals()
    }
  })

  it("contractor 行渲染真实 workerCount（非 0）与所属公司", async () => {
    const fetchMock = stubRosterFetch(CONTRACTOR_ROSTER)
    const api = createPlatformPartiesPageApi()
    const list = vi.spyOn(api, "list")
    try {
      render(<PlatformContractorPage api={api} tenantsApi={createTenantsApi()} />)

      const row = await screen.findByRole("row", { name: new RegExp(CONTRACTOR_ROSTER.name, "u") })
      expect(within(row).getByRole("cell", { name: TENANT_B.name })).toBeInTheDocument()
      expect(within(row).getByRole("cell", { name: "9" })).toBeInTheDocument()
      expect(screen.queryByRole("alert")).not.toBeInTheDocument()
      await expect(list.mock.results[0]?.value).resolves.toMatchObject({
        ok: true,
        data: { items: [{ id: CONTRACTOR_ROSTER.id, regionCodes: null, regionPath: null, level: null, projectCount: 1, workerCount: 9 }] },
      })

      const urls = fetchMock.mock.calls.map(([input]) => String(input))
      const rosterUrl = urls.find((url) => url.includes("/platform/party-accounts?"))
      expect(rosterUrl).toContain("type=contractor")
      expect(rosterUrl).not.toContain("level=")
    } finally {
      clearToken()
      vi.unstubAllGlobals()
    }
  })
})

it("平台适配器读取项目候选及新建单位时只用显式目标公司", async () => {
  const previousTenantId = getApiActiveTenantId()
  const fetchMock = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input, window.location.origin)
    const headers = { "content-type": "application/json" }
    if (url.pathname.endsWith("/platform/project-options") && init.method === "GET") {
      return new Response(JSON.stringify({ items: [PROJECT_B], total: 1, page: 1, pageSize: 50 }), { headers })
    }
    if (url.pathname.endsWith("/platform/parties") && init.method === "POST") {
      return new Response(JSON.stringify(CONTRACTOR_ROW), { status: 201, headers })
    }
    return new Response(null, { status: 404 })
  })
  setApiActiveTenantId(TENANT_A.id)
  setToken("test-platform-target-tenant", false)
  vi.stubGlobal("fetch", fetchMock)
  try {
    const api = createPlatformPartiesPageApi()
    const payload = { type: "contractor" as const, name: CONTRACTOR_ROW.name, projectIds: [PROJECT_B.id] }
    expect(await api.listProjectOptions(TENANT_B.id)).toEqual({ ok: true, data: [PROJECT_B] })
    expect(await api.create(payload, TENANT_B.id)).toMatchObject({ ok: true, data: { id: CONTRACTOR_ROW.id } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(`/platform/project-options?tenantId=${TENANT_B.id}&page=1&pageSize=50`),
      expect.objectContaining({ method: "GET" }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(`/platform/parties?tenantId=${TENANT_B.id}`),
      expect.objectContaining({ method: "POST", body: JSON.stringify(payload) }),
    )
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init.headers).has("X-Tenant-Id")).toBe(false)
    }
  } finally {
    setApiActiveTenantId(previousTenantId)
    clearToken()
    vi.unstubAllGlobals()
  }
})

describe("F-90-3b 平台建设与施工单位编辑和重置口令", () => {
  it.each([
    { type: "owner", Page: PlatformOwnerPage, detail: OWNER_ROW },
    { type: "contractor", Page: PlatformContractorPage, detail: CONTRACTOR_ROW },
  ] as const)("$type 编辑和重置取点击行的公司，详情只用于回填资料", async ({ type, Page, detail }) => {
    const user = userEvent.setup()
    const previousTenantId = getApiActiveTenantId()
    const first = {
      id: detail.id,
      tenantId: TENANT_A.id,
      tenantName: TENANT_A.name,
      type,
      name: "（测试）甲名册单位",
      regionCodes: null,
      regionPath: null,
      level: null,
      isActive: true,
      workerCount: 0,
      projectCount: 0,
      accountStatus: "opened",
      createdAt: "2026-01-01T00:00:00.000Z",
    }
    const second = {
      ...first,
      id: "99999999-9999-4999-8999-999999999999",
      name: "（测试）乙名册单位",
      tenantId: TENANT_B.id,
      tenantName: TENANT_B.name,
      projectCount: 1,
    }
    const updatedName = "（测试）乙编辑后单位"
    const oldCredit = "00000000000000000X"
    const newCredit = "00000000000000000Y"
    const temporaryPassword = "TestOnlyResetF90Case2345"
    const json = (data: unknown, status = 200) => Response.json(data, { status })
    let saved = false
    const fetchMock = vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input, window.location.origin)
      const tenantId = url.searchParams.get("tenantId")
      if (url.pathname.endsWith("/platform/party-accounts")) {
        const rows = [first, saved ? { ...second, name: updatedName } : second]
        const items = tenantId === null ? rows : rows.filter((row) => row.tenantId === tenantId)
        return json({ items, total: items.length, page: 1, pageSize: 10 })
      }
      if (url.pathname.endsWith("/platform/project-options") && tenantId === TENANT_B.id) {
        return json({ items: [PROJECT_B], total: 1 })
      }
      const pathname = `/platform/parties/${second.id}`
      if (!url.pathname.includes(pathname) || tenantId !== TENANT_B.id) {
        return json({ code: "NOT_FOUND", message: "（测试）目标公司不匹配" }, 404)
      }
      const party = {
        id: second.id,
        type,
        name: saved ? updatedName : second.name,
        isActive: true,
        accountStatus: "opened",
        creditCode: type === "owner" ? (saved ? newCredit : oldCredit) : null,
        region: null,
        regionCodes: null,
        regionPath: null,
        level: null,
        contactName: null,
        contactPhone: null,
        remark: null,
        projectIds: [PROJECT_B.id],
        projectCount: 1,
        workerCount: 0,
      }
      if (url.pathname.endsWith(pathname) && init.method === "GET") {
        return json({ party, legacyContact: null, accounts: [ACCOUNT], projects: [PROJECT_B] })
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

    setApiActiveTenantId(TENANT_A.id)
    setToken("test-platform-f90-edit-reset", false)
    vi.stubGlobal("fetch", fetchMock)
    try {
      render(<Page tenantsApi={createTenantsApi()} />)
      expect(await screen.findByText(first.name)).toBeInTheDocument()
      const row = await screen.findByRole("row", { name: new RegExp(second.name, "u") })
      await user.click(openActions(within(row)).getByRole("button", { name: "编辑" }))
      const dialog = within(await screen.findByRole("dialog", { name: "编辑参建单位" }))
      const tenant = dialog.getByRole("textbox", { name: "所属公司" })
      expect(tenant).toHaveValue(TENANT_B.name)
      expect(tenant).toHaveAttribute("readonly")
      expect(dialog.queryByRole("switch", { name: "启用该单位" })).not.toBeInTheDocument()
      const project = await dialog.findByRole("checkbox", { name: /关联项目.*项目乙/u })
      expect(project).toBeChecked()
      const name = dialog.getByRole("textbox", { name: "单位名称" })
      await user.clear(name)
      await user.type(name, updatedName)
      if (type === "owner") {
        const credit = dialog.getByRole("textbox", { name: "统一社会信用代码" })
        expect(credit).toHaveValue(oldCredit)
        await user.clear(credit)
        await user.type(credit, newCredit)
      }
      await user.click(dialog.getByRole("button", { name: "保存" }))
      const updatedRow = await screen.findByRole("row", { name: new RegExp(updatedName, "u") })
      expect(within(updatedRow).getByRole("cell", { name: TENANT_B.name })).toBeInTheDocument()
      const patches = fetchMock.mock.calls.filter(([, init]) => init.method === "PATCH")
      expect(patches).toHaveLength(1)
      const [patchUrl, patchInit] = patches[0]!
      expect(new URL(patchUrl, window.location.origin).searchParams.get("tenantId")).toBe(TENANT_B.id)
      expect(new Headers(patchInit.headers).has("X-Tenant-Id")).toBe(false)
      expect(JSON.parse(String(patchInit.body))).toStrictEqual({
        name: updatedName,
        ...(type === "owner" ? { creditCode: newCredit } : {}),
      })

      await user.click(within(updatedRow).getByRole("button", { name: "联系人" }))
      const panel = within(await screen.findByRole("region", { name: `${updatedName} 的联系人账号` }))
      await user.click(openActions(panel).getByRole("button", { name: "重置口令" }))
      const confirm = within(await screen.findByRole("dialog", { name: "重置联系人口令？" }))
      expect(confirm.getByText(/旧口令与现有登录会立即失效/u)).toBeInTheDocument()
      expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(0)
      await user.click(confirm.getByRole("button", { name: "确认重置" }))
      const credential = within(await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" }))
      expect(credential.getByTestId("one-time-password")).toHaveTextContent(temporaryPassword)
      expect(screen.getAllByText(temporaryPassword)).toHaveLength(1)
      const resets = fetchMock.mock.calls.filter(([, init]) => init.method === "POST")
      expect(resets).toHaveLength(1)
      const [resetUrl, resetInit] = resets[0]!
      expect(resetUrl).toContain(`/platform/parties/${second.id}/contacts/${ACCOUNT.memberId}/reset-password?type=${type}&tenantId=${TENANT_B.id}`)
      expect(new Headers(resetInit.headers).has("X-Tenant-Id")).toBe(false)
      expect(window.location.href).not.toContain(temporaryPassword)
      expect(JSON.stringify(window.localStorage)).not.toContain(temporaryPassword)
      expect(JSON.stringify(window.sessionStorage)).not.toContain(temporaryPassword)
      await user.click(credential.getByRole("button", { name: "我已记录" }))
      expect(screen.queryByText(temporaryPassword)).not.toBeInTheDocument()

      await user.click(screen.getByRole("combobox", { name: "按所属公司筛选" }))
      await user.click(await screen.findByRole("option", { name: TENANT_A.name }))
      await waitFor(() => expect(screen.queryByText(updatedName)).not.toBeInTheDocument())
      await user.click(screen.getByRole("combobox", { name: "按所属公司筛选" }))
      await user.click(await screen.findByRole("option", { name: TENANT_B.name }))
      const secondRow = await screen.findByRole("row", { name: new RegExp(updatedName, "u") })
      await user.click(within(secondRow).getByRole("button", { name: "联系人" }))
      expect(await screen.findByRole("region", { name: `${updatedName} 的联系人账号` })).toBeInTheDocument()
      expect(screen.queryByTestId("one-time-password")).not.toBeInTheDocument()
      expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1)
    } finally {
      setApiActiveTenantId(previousTenantId)
      clearToken()
      vi.unstubAllGlobals()
    }
  })
})

describe("平台建设单位编辑按详情快照提交变更", () => {
  const updatedName = "（测试）改名后建设单位"

  it.each([
    { title: "只改名称时只提交名称", name: updatedName, expectedPatch: { name: updatedName } },
    {
      title: "新增项目选择时提交完整的新集合",
      toggleProjects: [UNLINKED_PROJECT],
      expectedPatch: { projectIds: [PROJECT_A.id, UNLINKED_PROJECT.id] },
    },
    {
      title: "全部取消项目时提交空集合",
      toggleProjects: [PROJECT_A],
      expectedPatch: { projectIds: [] },
    },
    { title: "无改动时关闭弹窗且不发 PATCH" },
    {
      title: "恢复项目选择时忽略集合顺序差异",
      initialProjectIds: [PROJECT_A.id, UNLINKED_PROJECT.id],
      toggleProjects: [PROJECT_A, PROJECT_A],
    },
    {
      title: "另一页签新增关联后，只改名称仍保留新关联",
      name: updatedName,
      concurrentLink: true,
      expectedPatch: { name: updatedName },
    },
  ])("$title", async ({
    name: nextName,
    initialProjectIds = [PROJECT_A.id],
    toggleProjects = [],
    concurrentLink,
    expectedPatch,
  }) => {
    const user = userEvent.setup()
    const projects = [PROJECT_A, UNLINKED_PROJECT]
    const detailPath = `/platform/parties/${OWNER_ROW.id}`
    let party: PartyListItem = {
      ...OWNER_ROW,
      region: "（测试）旧地区",
      remark: "（测试）旧备注",
      projectIds: initialProjectIds,
    }
    const fetchMock = vi.fn(async (input: string, init: RequestInit) => {
      const { pathname } = new URL(input, window.location.origin)
      if (pathname.endsWith("/platform/party-accounts") && init.method === "GET") {
        return Response.json({ items: [{ ...OWNER_ROW, name: party.name }], total: 1, page: 1, pageSize: 10 })
      }
      if (pathname.endsWith("/platform/project-options") && init.method === "GET") {
        return Response.json({ items: projects, total: projects.length })
      }
      if (pathname.endsWith(detailPath) && init.method === "GET") {
        return Response.json({
          party,
          legacyContact: null,
          accounts: [],
          projects: projects.filter((project) => party.projectIds.includes(project.id)),
        })
      }
      if (pathname.endsWith(detailPath) && init.method === "PATCH") {
        const patch = JSON.parse(String(init.body)) as Partial<Pick<PartyListItem, "name" | "projectIds">>
        party = { ...party, ...patch }
        return Response.json(party)
      }
      return new Response(null, { status: 404 })
    })

    setToken("test-platform-edit-snapshot", false)
    vi.stubGlobal("fetch", fetchMock)
    try {
      render(<PlatformOwnerPage tenantsApi={createTenantsApi()} />)
      await screen.findByRole("button", { name: "更多操作" })
      await user.click(openActions().getByRole("button", { name: "编辑" }))
      const dialogName = "编辑参建单位"
      const dialog = within(await screen.findByRole("dialog", { name: dialogName }))
      const projectLabel = (project: CompanyProjectOption) => `关联项目 ${formatCompanyProjectOption(project)}`
      expect(await dialog.findByRole("checkbox", { name: projectLabel(PROJECT_A) })).toBeChecked()
      expect(dialog.getByRole("textbox", { name: "备注" })).toHaveValue(party.remark)
      if (concurrentLink) {
        // 模拟另一页签在当前表单回填后已保存新增关联。
        party = { ...party, projectIds: [...party.projectIds, UNLINKED_PROJECT.id] }
        expect(dialog.getByRole("checkbox", { name: projectLabel(UNLINKED_PROJECT) })).not.toBeChecked()
      }
      if (nextName !== undefined) {
        const name = dialog.getByRole("textbox", { name: "单位名称" })
        await user.clear(name)
        await user.type(name, nextName)
      }
      for (const project of toggleProjects) {
        await user.click(dialog.getByRole("checkbox", { name: projectLabel(project) }))
      }

      await user.click(dialog.getByRole("button", { name: "保存" }))
      await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).not.toBeInTheDocument())
      const patches = fetchMock.mock.calls.filter(([, init]) => init.method === "PATCH")
      if (expectedPatch === undefined) {
        expect(patches).toHaveLength(0)
      } else {
        expect(patches).toHaveLength(1)
        expect(JSON.parse(String(patches[0]![1].body))).toStrictEqual(expectedPatch)
      }
      if (concurrentLink) {
        expect(party.projectIds).toStrictEqual([PROJECT_A.id, UNLINKED_PROJECT.id])
      }
      expect(fetchMock.mock.calls.filter(([url, init]) => init.method === "GET" && url.includes(detailPath))).toHaveLength(1)
    } finally {
      clearToken()
      vi.unstubAllGlobals()
    }
  })
})
