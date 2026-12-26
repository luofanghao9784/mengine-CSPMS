import { openActions } from "@/test/open-actions"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  createCompanyParty,
  deleteCompanyParty,
  getCompanyPartyDetail,
  listCompanyPartyRegions,
  listCompanyParties,
  openPartyContact,
  setPartyContactActive,
  updateCompanyParty,
  type PartyAccount,
  type PartyListItem,
} from "@/lib/api/parties"
import { ApiError } from "@/lib/api/errors"
import {
  listCompanyProjects,
  type CompanyProject,
  type CompanyProjectList,
} from "@/lib/api/company-projects"

import { PartiesPage } from "./parties-page"
import { createCompanyPartiesPageApi, type PartiesPageApi } from "./parties-page-api"

vi.mock("@/lib/api/company-projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/company-projects")>()
  return { ...actual, listCompanyProjects: vi.fn() }
})

vi.mock("@/lib/api/parties", () => ({
  listCompanyParties: vi.fn(),
  listCompanyPartyRegions: vi.fn(),
  createCompanyParty: vi.fn(),
  getCompanyPartyDetail: vi.fn(),
  updateCompanyParty: vi.fn(),
  deleteCompanyParty: vi.fn(),
  openPartyContact: vi.fn(),
  updatePartyContact: vi.fn(),
  setPartyContactActive: vi.fn(),
  deletePartyContact: vi.fn(),
  resetPartyContactPassword: vi.fn(),
}))

const PROJECTS = [
  { id: "demo-project-01", name: "演示项目-甲（测试）" },
  { id: "demo-project-02", name: "演示项目-乙（测试）" },
]

const FRESH_PROJECTS: CompanyProject[] = [
  {
    id: "demo-project-01",
    code: "PRJ-TEST-AAAAAA",
    name: "演示项目-甲（测试）",
    status: "in_progress",
    startDate: "2026-01-01",
    endDate: null,
    memberCount: 0,
    workerCount: 0,
    chiefSupervisor: null,
    hasSeal: false,
    canClose: false,
    canDelete: false,
  },
  {
    id: "demo-project-02",
    code: "PRJ-TEST-BBBBBB",
    name: "演示项目-乙（测试）",
    status: "in_progress",
    startDate: "2026-01-01",
    endDate: null,
    memberCount: 0,
    workerCount: 0,
    chiefSupervisor: null,
    hasSeal: false,
    canClose: false,
    canDelete: false,
  },
]

/** 打开授权/关联表单时按 pageSize=50 取当前公司全量项目。 */
function companyProjectPage(
  items: CompanyProject[],
  total = items.length,
  page = 1,
): { ok: true; data: CompanyProjectList } {
  return { ok: true, data: { items, total, page, pageSize: 50 } }
}

function projectFixture(id: string, name: string, code: string): CompanyProject {
  return { ...FRESH_PROJECTS[0]!, id, name, code }
}

const REGION_OPTIONS: Record<string, { code: string; name: string; hasChildren: boolean }[]> = {
  "11": [{ code: "1101", name: "市辖区", hasChildren: true }],
  "1101": [{ code: "110101", name: "东城区", hasChildren: false }],
  "52": [{ code: "5201", name: "贵阳市", hasChildren: true }],
  "5201": [{ code: "520102", name: "南明区", hasChildren: false }],
}
const PROVINCE_OPTIONS = [
  { code: "11", name: "北京市", hasChildren: true },
  { code: "52", name: "贵州省", hasChildren: true },
]

const ROWS: Record<"authority" | "owner" | "contractor", PartyListItem> = {
  authority: {
    id: "party-authority",
    type: "authority",
    name: "测试-主管部门（演示）",
    creditCode: null,
    region: "演示省/演示市/演示区",
    regionCodes: null,
    regionPath: null,
    level: null,
    contactName: "测试-联系人甲（演示）",
    contactPhone: "199****1001",
    remark: null,
    isActive: true,
    projectIds: [],
    projectCount: 0,
    workerCount: 0,
  },
  owner: {
    id: "party-owner",
    type: "owner",
    name: "测试-建设单位（演示）",
    creditCode: "91350100MA0000000X",
    region: null,
    regionCodes: null,
    regionPath: null,
    level: null,
    contactName: "测试-联系人乙（演示）",
    contactPhone: "199****1002",
    remark: null,
    isActive: true,
    projectIds: [PROJECTS[0]!.id],
    projectCount: 1,
    workerCount: 2,
  },
  contractor: {
    id: "party-contractor",
    type: "contractor",
    name: "测试-施工单位（演示）",
    creditCode: null,
    region: null,
    regionCodes: null,
    regionPath: null,
    level: null,
    contactName: "测试-联系人丙（演示）",
    contactPhone: "199****1003",
    remark: null,
    isActive: false,
    projectIds: [PROJECTS[0]!.id, PROJECTS[1]!.id],
    projectCount: 2,
    workerCount: 3,
  },
}

const VIEW_PERMISSIONS = new Set(["company.party.view"])
const MANAGE_PERMISSIONS = new Set(["company.party.view", "company.party.manage"])

async function pasteField(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, value: string) {
  await user.click(field)
  await user.paste(value)
}

async function openOwnerCreateDialog(projects = PROJECTS) {
  const user = userEvent.setup()
  render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={projects} />)
  await screen.findByText("测试-主管部门（演示）")
  await user.click(screen.getByRole("tab", { name: "建设单位" }))
  await screen.findByText("测试-建设单位（演示）")
  await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
  const dialog = await screen.findByRole("dialog", { name: /新增建设单位/ })
  return { user, dialog }
}

type DetailResult = Awaited<ReturnType<typeof getCompanyPartyDetail>>

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.mocked(listCompanyParties).mockImplementation(async ({ type }) => ({
    ok: true,
    data: { items: [ROWS[type]], total: 1, page: 1, pageSize: 10 },
  }))
  vi.mocked(listCompanyPartyRegions).mockImplementation(async (parent) => ({
    ok: true,
    data: {
      meta: { version: "2023（测试）", source: "国家统计局（测试）" },
      items: parent === undefined ? PROVINCE_OPTIONS : (REGION_OPTIONS[parent] ?? []),
    },
  }))
  vi.mocked(getCompanyPartyDetail).mockImplementation(async (_partyId, type) => ({
    ok: true,
    data: { party: ROWS[type], legacyContact: null, accounts: [], projects: [] },
  }))
  vi.mocked(createCompanyParty).mockResolvedValue({ ok: true, data: ROWS.owner })
  vi.mocked(updateCompanyParty).mockResolvedValue({ ok: true, data: ROWS.owner })
  vi.mocked(deleteCompanyParty).mockResolvedValue({ ok: true, data: undefined })
  vi.mocked(listCompanyProjects).mockResolvedValue(companyProjectPage(FRESH_PROJECTS))
})

describe("F-36 参建单位页面", () => {
  it("新建建设单位可选择未提供启用状态的公司", async () => {
    const user = userEvent.setup()
    const tenant = { id: "test-tenant-default-active", name: "测试-缺省状态公司（测试）" }
    render(
      <PartiesPage
        permissions={MANAGE_PERMISSIONS}
        projects={PROJECTS}
        platform={{ fixedType: "owner", tenants: [tenant] }}
      />,
    )

    await user.click(await screen.findByRole("button", { name: "新增建设单位" }))
    const dialog = await screen.findByRole("dialog", { name: "新增建设单位" })
    const company = within(dialog).getByRole("combobox", { name: "所属公司" })
    await user.click(company)
    await user.click(await screen.findByRole("option", { name: tenant.name }))
    expect(company).toHaveTextContent(tenant.name)
  })

  it("验收 9：三个 tab 切换显示不同列与不同数据", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={VIEW_PERMISSIONS} projects={PROJECTS} />)

    await screen.findByText("测试-主管部门（演示）")
    expect(screen.getByRole("columnheader", { name: "地区" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "级别" })).toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "信用代码" })).not.toBeInTheDocument()
    // 主管 tab 不显示施工人数列。
    expect(screen.queryByRole("columnheader", { name: "施工人数" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("tab", { name: "建设单位" }))
    await screen.findByText("测试-建设单位（演示）")
    expect(screen.getByRole("columnheader", { name: "信用代码" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "关联项目数" })).toBeInTheDocument()
    // 建设 tab 不显示施工人数列。
    expect(screen.queryByRole("columnheader", { name: "施工人数" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("tab", { name: "施工单位" }))
    await screen.findByText("测试-施工单位（演示）")
    expect(screen.getByRole("columnheader", { name: "施工人数" })).toBeInTheDocument()
    // 施工人数取接口返回的真实值，不再是固定 0。
    const contractorRow = screen.getByText("测试-施工单位（演示）").closest<HTMLElement>('[role="row"]')
    expect(contractorRow).not.toBeNull()
    expect(within(contractorRow as HTMLElement).getByText("3")).toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "地区" })).not.toBeInTheDocument()
  })

  it.each([
    { type: "authority", tab: "主管部门" },
    { type: "owner", tab: "建设单位" },
    { type: "contractor", tab: "施工单位" },
  ] as const)("公司侧$tab名册保留旧联系人列的顺序与内容", async ({ type, tab }) => {
    render(<PartiesPage permissions={VIEW_PERMISSIONS} projects={PROJECTS} />)
    if (type !== "authority") {
      await screen.findByRole("cell", { name: ROWS.authority.name })
      await userEvent.setup().click(screen.getByRole("tab", { name: tab }))
    }

    const party = ROWS[type]
    const row = await screen.findByRole("row", { name: new RegExp(party.name, "u") })
    const headers = screen.getAllByRole("columnheader")
    const nameIndex = headers.indexOf(screen.getByRole("columnheader", { name: "旧联系人" }))
    const phoneIndex = headers.indexOf(screen.getByRole("columnheader", { name: "旧联系方式" }))
    const accountsIndex = headers.indexOf(screen.getByRole("columnheader", { name: "联系人账号" }))
    expect(phoneIndex).toBe(nameIndex + 1)
    expect(phoneIndex).toBeLessThan(accountsIndex)

    const cells = within(row).getAllByRole("cell")
    expect(cells[nameIndex]?.textContent).toBe(party.contactName)
    expect(cells[phoneIndex]?.textContent).toBe(party.contactPhone)
  })

  it("主管部门列表：有结构化路径显示省/市/区与级别，无路径回退旧文本与「—」", async () => {
    const structured: PartyListItem = {
      ...ROWS.authority,
      id: "party-authority-structured",
      name: "测试-结构化地区主管（测试）",
      regionCodes: ["11", "1101", "110101"],
      regionPath: [
        { code: "11", name: "北京市" },
        { code: "1101", name: "市辖区" },
        { code: "110101", name: "东城区" },
      ],
      level: 3,
    }
    const legacyOnly: PartyListItem = {
      ...ROWS.authority,
      id: "party-authority-legacy",
      name: "测试-旧文本地区主管（测试）",
      region: "演示省/演示市/演示区（旧文本）",
      regionCodes: null,
      regionPath: null,
      level: null,
    }
    vi.mocked(listCompanyParties).mockResolvedValue({
      ok: true,
      data: { items: [structured, legacyOnly], total: 2, page: 1, pageSize: 10 },
    })
    render(<PartiesPage permissions={VIEW_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-结构化地区主管（测试）")

    const structuredRow = screen.getByText("测试-结构化地区主管（测试）").closest<HTMLElement>('[role="row"]')
    const legacyRow = screen.getByText("测试-旧文本地区主管（测试）").closest<HTMLElement>('[role="row"]')
    expect(structuredRow).not.toBeNull()
    expect(legacyRow).not.toBeNull()
    expect(
      within(structuredRow as HTMLElement).getByText("北京市 / 市辖区 / 东城区"),
    ).toBeInTheDocument()
    expect(within(structuredRow as HTMLElement).getByText("区级")).toBeInTheDocument()
    expect(
      within(legacyRow as HTMLElement).getByText("演示省/演示市/演示区（旧文本）"),
    ).toBeInTheDocument()
    expect(within(legacyRow as HTMLElement).getByText("—")).toBeInTheDocument()
  })

  it("主管部门新建：逐级选择省市区后展示完整地区路径", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))

    const dialog = await screen.findByRole("dialog", { name: /新增主管部门/ })
    const province = within(dialog).getByRole("combobox", { name: "地区 省级" })
    await waitFor(() => {
      expect(province).not.toBeDisabled()
    })
    await user.click(province)
    await user.click(await screen.findByRole("option", { name: "北京市" }))

    const city = within(dialog).getByRole("combobox", { name: "地区 市级" })
    await waitFor(() => {
      expect(city).not.toBeDisabled()
    })
    await user.click(city)
    await user.click(await screen.findByRole("option", { name: "市辖区" }))

    const district = within(dialog).getByRole("combobox", { name: "地区 区级" })
    await waitFor(() => {
      expect(district).not.toBeDisabled()
    })
    await user.click(district)
    await user.click(await screen.findByRole("option", { name: "东城区" }))

    expect(within(dialog).getByText("已选地区：北京市 / 市辖区 / 东城区")).toBeInTheDocument()
  })

  it("公司侧新增主管部门仍提示任选省市区一级即可保存", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    expect(await screen.findByRole("cell", { name: ROWS.authority.name })).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "新增参建单位" }))
    const dialog = await screen.findByRole("dialog", { name: "新增主管部门" })
    expect(within(dialog).getByText("选择到省、市、区任一级即可保存；换上级会清空下级。")).toBeInTheDocument()
  })

  it("主管部门新建：提交完整 regionCodes，不覆盖旧文本", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    const dialog = await screen.findByRole("dialog", { name: /新增主管部门/ })
    await pasteField(user, within(dialog).getByLabelText(/单位名称/), "测试-级联新建主管（测试）")

    await user.click(within(dialog).getByRole("combobox", { name: "地区 省级" }))
    await user.click(await screen.findByRole("option", { name: "北京市" }))
    await user.click(within(dialog).getByRole("combobox", { name: "地区 市级" }))
    await user.click(await screen.findByRole("option", { name: "市辖区" }))
    await user.click(within(dialog).getByRole("combobox", { name: "地区 区级" }))
    await user.click(await screen.findByRole("option", { name: "东城区" }))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(createCompanyParty).toHaveBeenCalledTimes(1)
    })
    const payload = vi.mocked(createCompanyParty).mock.calls[0]?.[0]
    expect(payload).toMatchObject({
      type: "authority",
      name: "测试-级联新建主管（测试）",
      regionCodes: ["11", "1101", "110101"],
    })
    expect(payload).not.toHaveProperty("region")
  })

  it("主管部门编辑：换上级清空下级，保存只带新路径不改旧文本", async () => {
    const user = userEvent.setup()
    const detailParty: PartyListItem = {
      ...ROWS.authority,
      regionCodes: ["11", "1101", "110101"],
      regionPath: [
        { code: "11", name: "北京市" },
        { code: "1101", name: "市辖区" },
        { code: "110101", name: "东城区" },
      ],
      level: 3,
    }
    vi.mocked(getCompanyPartyDetail).mockResolvedValue({
      ok: true,
      data: { party: detailParty, legacyContact: null, accounts: [], projects: [] },
    })
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(openActions().getByRole("button", { name: "编辑" }))

    const dialog = await screen.findByRole("dialog", { name: "编辑参建单位" })
    const province = within(dialog).getByRole("combobox", { name: "地区 省级" })
    await waitFor(() => {
      expect(province).toHaveTextContent("北京市")
    })
    await user.click(province)
    await user.click(await screen.findByRole("option", { name: "贵州省" }))

    expect(within(dialog).getByText("已选地区：贵州省")).toBeInTheDocument()
    await waitFor(() => {
      expect(within(dialog).getByRole("combobox", { name: "地区 市级" })).toHaveTextContent(
        "请选择城市",
      )
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updateCompanyParty).toHaveBeenCalledTimes(1)
    })
    const payload = vi.mocked(updateCompanyParty).mock.calls[0]?.[2]
    expect(payload).toMatchObject({ regionCodes: ["52"] })
    expect(payload).not.toHaveProperty("region")
  })

  it("主管部门编辑：重选原省原市不改地区，保存不携带 regionCodes 与 region", async () => {
    const user = userEvent.setup()
    const detailParty: PartyListItem = {
      ...ROWS.authority,
      regionCodes: ["11", "1101", "110101"],
      regionPath: [
        { code: "11", name: "北京市" },
        { code: "1101", name: "市辖区" },
        { code: "110101", name: "东城区" },
      ],
      level: 3,
    }
    vi.mocked(getCompanyPartyDetail).mockResolvedValue({
      ok: true,
      data: { party: detailParty, legacyContact: null, accounts: [], projects: [] },
    })
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(openActions().getByRole("button", { name: "编辑" }))

    const dialog = await screen.findByRole("dialog", { name: "编辑参建单位" })
    const province = within(dialog).getByRole("combobox", { name: "地区 省级" })
    await waitFor(() => {
      expect(province).toHaveTextContent("北京市")
    })
    await user.click(province)
    await user.click(await screen.findByRole("option", { name: "北京市" }))

    const city = within(dialog).getByRole("combobox", { name: "地区 市级" })
    await waitFor(() => {
      expect(city).toHaveTextContent("市辖区")
    })
    await user.click(city)
    await user.click(await screen.findByRole("option", { name: "市辖区" }))

    const nameInput = within(dialog).getByLabelText(/单位名称/)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-主管部门改名（演示）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updateCompanyParty).toHaveBeenCalledTimes(1)
    })
    const payload = vi.mocked(updateCompanyParty).mock.calls[0]?.[2]
    expect(payload).not.toHaveProperty("regionCodes")
    expect(payload).not.toHaveProperty("region")
    expect(payload).toMatchObject({ name: "测试-主管部门改名（演示）" })
  })

  it("施工人数按接口返回值展示，零人显示 0", async () => {
    const user = userEvent.setup()
    vi.mocked(listCompanyParties).mockImplementation(async ({ type }) => ({
      ok: true,
      data:
        type === "contractor"
          ? {
              items: [
                ROWS.contractor,
                {
                  ...ROWS.contractor,
                  id: "party-contractor-zero",
                  name: "测试-零人施工单位（演示）",
                  projectIds: [],
                  projectCount: 0,
                  workerCount: 0,
                },
              ],
              total: 2,
              page: 1,
              pageSize: 10,
            }
          : { items: [ROWS[type]], total: 1, page: 1, pageSize: 10 },
    }))
    render(<PartiesPage permissions={VIEW_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("tab", { name: "施工单位" }))
    await screen.findByText("测试-施工单位（演示）")

    const threeRow = screen.getByText("测试-施工单位（演示）").closest<HTMLElement>('[role="row"]')
    const zeroRow = screen.getByText("测试-零人施工单位（演示）").closest<HTMLElement>('[role="row"]')
    expect(threeRow).not.toBeNull()
    expect(zeroRow).not.toBeNull()
    expect(within(threeRow as HTMLElement).getByText("3")).toBeInTheDocument()
    expect(within(zeroRow as HTMLElement).getByText("0")).toBeInTheDocument()
  })

  it("验收 9：表单字段随 tab 变化，项目多选仅建设单位/施工单位显示", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")

    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    let dialog = await screen.findByRole("dialog", { name: /新增主管部门/ })
    expect(within(dialog).getByLabelText("地区")).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/统一社会信用代码/)).not.toBeInTheDocument()
    // 主管部门不显示关联项目多选（首联系人访问位仍有复选），但启用开关仍在。
    expect(within(dialog).queryByText("关联项目")).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole("checkbox", { name: /^关联项目 /u }),
    ).not.toBeInTheDocument()
    expect(within(dialog).getByRole("switch", { name: "启用该单位" })).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        "停用后该单位所有联系人账号会立即退出登录；重新启用不会自动恢复联系人账号与项目岗位。",
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "取消" }))

    await user.click(screen.getByRole("tab", { name: "建设单位" }))
    await screen.findByText("测试-建设单位（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    dialog = await screen.findByRole("dialog", { name: /新增建设单位/ })
    expect(within(dialog).getByLabelText(/统一社会信用代码/)).toBeInTheDocument()
    expect(within(dialog).getByText("关联项目")).toBeInTheDocument()
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 演示项目-甲（测试）",
      }),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole("switch", { name: "启用该单位" })).toBeInTheDocument()
    expect(within(dialog).queryByLabelText("地区")).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "取消" }))

    await user.click(screen.getByRole("tab", { name: "施工单位" }))
    await screen.findByText("测试-施工单位（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    dialog = await screen.findByRole("dialog", { name: /新增施工单位/ })
    expect(within(dialog).getByText("关联项目")).toBeInTheDocument()
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 演示项目-甲（测试）",
      }),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole("switch", { name: "启用该单位" })).toBeInTheDocument()
  })

  it("验收 9：无 manage 不显示写操作按钮，有 manage 显示新增/编辑/删除", async () => {
    const { unmount } = render(<PartiesPage permissions={VIEW_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    expect(screen.queryByRole("button", { name: /新增参建单位/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    unmount()

    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    expect(screen.getByRole("button", { name: /新增参建单位/ })).toBeInTheDocument()
    expect(openActions().getByRole("button", { name: "编辑" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "删除" })).toBeInTheDocument()
  })

  it("新建建设单位首联系人项目候选只包含已选关联项目", async () => {
    const { user, dialog } = await openOwnerCreateDialog()
    const projectA = await within(dialog).findByRole("checkbox", {
      name: "关联项目 演示项目-甲（测试）",
    })
    expect(within(dialog).queryAllByRole("checkbox", { name: /^首联系人项目 /u })).toHaveLength(0)
    await user.click(projectA)
    const contactProject = await within(dialog).findByRole("checkbox", {
      name: "首联系人项目 演示项目-甲（测试）",
    })
    expect(within(dialog).getAllByRole("checkbox", { name: /^首联系人项目 /u })).toEqual([
      contactProject,
    ])
  })

  it("新建建设单位保存时提交名称、信用代码、首联系人与关联项目的完整载荷", async () => {
    const { user, dialog } = await openOwnerCreateDialog()
    await pasteField(user, within(dialog).getByLabelText(/单位名称/), "测试-新建单位（演示）")
    await pasteField(user, within(dialog).getByLabelText(/统一社会信用代码/), "91350100MA0000000X")
    await pasteField(user, within(dialog).getByLabelText("首联系人姓名"), "测试-首联系人（测试）")
    await pasteField(user, within(dialog).getByLabelText("首联系人联系电话"), "19900001234")
    await user.click(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 演示项目-甲（测试）",
      }),
    )
    // 首联系人项目只能从本表单已选项目中选。
    await user.click(
      await within(dialog).findByRole("checkbox", {
        name: "首联系人项目 演示项目-甲（测试）",
      }),
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(createCompanyParty).toHaveBeenCalledWith({
        type: "owner",
        name: "测试-新建单位（演示）",
        creditCode: "91350100MA0000000X",
        region: null,
        remark: null,
        isActive: true,
        projectIds: [PROJECTS[0]!.id],
        firstContact: {
          name: "测试-首联系人（测试）",
          phone: "19900001234",
          projectIds: [PROJECTS[0]!.id],
          partyAccess: 1,
        },
      })
    })
  })

  it("首联系人姓名与联系电话只填一项时不提交并提示", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    const dialog = await screen.findByRole("dialog", { name: /新增主管部门/ })
    await user.type(within(dialog).getByLabelText(/单位名称/), "测试-首联系人缺项（测试）")
    await user.type(within(dialog).getByLabelText("首联系人姓名"), "测试-只有姓名（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(
      await within(dialog).findByText("首联系人姓名与联系电话需要同时填写"),
    ).toBeInTheDocument()
    expect(createCompanyParty).not.toHaveBeenCalled()
  })

  async function createOwnerWithFirstContact() {
    vi.mocked(createCompanyParty).mockResolvedValue({
      ok: true,
      data: {
        ...ROWS.owner,
        account: {
          memberId: "member-first",
          name: "测试-首联系人（测试）",
          phoneMasked: "199****1234",
          isActive: true,
          partyAccess: 1,
          projectIds: [],
          accountStatus: "opened",
        },
        temporaryPassword: "测试-临时口令-ABCD1234",
      },
    })
    const { user, dialog } = await openOwnerCreateDialog()
    await pasteField(user, within(dialog).getByLabelText(/单位名称/), "测试-首联系人开户（测试）")
    await pasteField(user, within(dialog).getByLabelText(/统一社会信用代码/), "91350100MA0000000X")
    await pasteField(user, within(dialog).getByLabelText("首联系人姓名"), "测试-首联系人（测试）")
    await pasteField(user, within(dialog).getByLabelText("首联系人联系电话"), "19900001234")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    const credential = await screen.findByRole("dialog", { name: "临时口令（仅显示一次）" })
    return { user, credential }
  }

  it("首联系人开户成功：一次性口令弹窗展示接口返回的口令", async () => {
    const { credential } = await createOwnerWithFirstContact()
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-ABCD1234",
    )
  })

  it("首联系人开户成功：关闭一次性口令弹窗即清除口令", async () => {
    const { user, credential } = await createOwnerWithFirstContact()
    expect(within(credential).getByTestId("one-time-password")).toHaveTextContent(
      "测试-临时口令-ABCD1234",
    )
    await user.click(within(credential).getByRole("button", { name: "我已记录" }))
    await waitFor(() => {
      expect(screen.queryByTestId("one-time-password")).not.toBeInTheDocument()
    })
  })

  it("新增施工单位弹窗含项目多选与启用开关，保存载荷带所选项目与启用状态", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("tab", { name: "施工单位" }))
    await screen.findByText("测试-施工单位（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))

    const dialog = await screen.findByRole("dialog", { name: /新增施工单位/ })
    await user.type(within(dialog).getByLabelText(/单位名称/), "测试-新建施工单位（演示）")
    // 施工单位首联系人没有访问位区块。
    expect(
      within(dialog).queryByRole("checkbox", { name: "首联系人访问权限 首页" }),
    ).not.toBeInTheDocument()
    const activeSwitch = within(dialog).getByRole("switch", { name: "启用该单位" })
    expect(activeSwitch).toBeChecked()
    await user.click(activeSwitch)
    expect(activeSwitch).not.toBeChecked()
    await user.click(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 演示项目-乙（测试）",
      }),
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(createCompanyParty).toHaveBeenCalledWith({
        type: "contractor",
        name: "测试-新建施工单位（演示）",
        region: null,
        remark: null,
        isActive: false,
        projectIds: [PROJECTS[1]!.id],
      })
    })
  })

  it("编辑保存：载荷不含 type 与旧文字联系人字段", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")

    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑参建单位" })
    expect(within(dialog).queryByRole("switch", { name: "启用该单位" })).toBeNull()
    expect(within(dialog).queryByText(/停用后该单位所有联系人账号会立即退出登录/)).not.toBeInTheDocument()
    const nameInput = within(dialog).getByLabelText(/单位名称/)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-主管部门改名（演示）")
    // 旧地区文本只读展示，不再是可编辑输入。
    expect(
      within(dialog).getByText(/原地区文本：演示省\/演示市\/演示区/),
    ).toBeInTheDocument()
    // 旧文字联系人字段不再由页面录入。
    expect(within(dialog).queryByLabelText(/联系电话/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updateCompanyParty).toHaveBeenCalledTimes(1)
    })
    const call = vi.mocked(updateCompanyParty).mock.calls[0]
    expect(call?.[0]).toBe("party-authority")
    expect(call?.[1]).toBe("authority")
    const payload = call?.[2]
    expect(payload).not.toHaveProperty("type")
    expect(payload).not.toHaveProperty("contactPhone")
    expect(payload).not.toHaveProperty("contactName")
    // 未动地区选择：不携带 regionCodes，也不回写旧 region 文本。
    expect(payload).not.toHaveProperty("region")
    expect(payload).not.toHaveProperty("regionCodes")
    expect(payload).not.toHaveProperty("isActive")
    expect(payload).toMatchObject({
      name: "测试-主管部门改名（演示）",
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑参建单位" })).not.toBeInTheDocument()
    })
  })

  it("编辑施工单位弹窗有项目多选、无启用开关，载荷只含所选项目", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("tab", { name: "施工单位" }))
    await screen.findByText("测试-施工单位（演示）")

    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑参建单位" })
    expect(within(dialog).queryByRole("switch", { name: "启用该单位" })).toBeNull()
    expect(within(dialog).queryByText(/停用后该单位所有联系人账号会立即退出登录/)).not.toBeInTheDocument()
    // 该单位原本关联两个项目，取消乙项目，只保留甲项目。
    await user.click(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 演示项目-乙（测试）",
      }),
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(updateCompanyParty).toHaveBeenCalledTimes(1)
    })
    const call = vi.mocked(updateCompanyParty).mock.calls[0]
    expect(call?.[0]).toBe("party-contractor")
    expect(call?.[1]).toBe("contractor")
    const payload = call?.[2]
    expect(payload).not.toHaveProperty("type")
    expect(payload).not.toHaveProperty("isActive")
    expect(payload).toStrictEqual({
      projectIds: [PROJECTS[0]!.id],
    })
  })

  it("公司侧编辑打开后他处新增项目，只改名称时只提交名称", async () => {
    const user = userEvent.setup()
    let party = ROWS.owner
    vi.mocked(getCompanyPartyDetail).mockImplementation(async () => ({
      ok: true,
      data: { party, legacyContact: null, accounts: [], projects: [] },
    }))
    vi.mocked(updateCompanyParty).mockImplementation(async (_id, _type, payload) => {
      party = { ...party, ...payload }
      return { ok: true, data: party }
    })
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await user.click(screen.getByRole("tab", { name: "建设单位" }))
    await screen.findByText(ROWS.owner.name)
    await user.click(openActions().getByRole("button", { name: "编辑" }))

    const dialog = within(await screen.findByRole("dialog", { name: "编辑参建单位" }))
    expect(dialog.queryByRole("switch", { name: "启用该单位" })).toBeNull()
    expect(dialog.queryByText(/停用后该单位所有联系人账号会立即退出登录/)).not.toBeInTheDocument()
    expect(dialog.queryByLabelText(/地区/)).toBeNull()
    const projectB = await dialog.findByRole("checkbox", { name: /关联项目.*演示项目-乙/ })
    party = { ...party, projectIds: [PROJECTS[0]!.id, PROJECTS[1]!.id] }
    expect(projectB).not.toBeChecked()
    const name = "（测试）建设单位并发改名"
    await user.clear(dialog.getByRole("textbox", { name: "单位名称" }))
    await user.paste(name)
    await user.click(dialog.getByRole("button", { name: "保存" }))

    expect(updateCompanyParty).toHaveBeenCalledExactlyOnceWith(ROWS.owner.id, "owner", { name })
    expect(vi.mocked(updateCompanyParty).mock.calls[0]?.[2]).not.toHaveProperty("isActive")
    expect(party.projectIds).toStrictEqual([PROJECTS[0]!.id, PROJECTS[1]!.id])
  })

  it("公司侧编辑改项目才提交项目集合，清空时提交空数组", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await user.click(screen.getByRole("tab", { name: "施工单位" }))
    await screen.findByText(ROWS.contractor.name)
    const dialogName = "编辑参建单位"
    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog", { name: dialogName }))
    await user.click(await dialog.findByRole("checkbox", { name: /关联项目.*演示项目-乙/ }))
    await user.click(dialog.getByRole("button", { name: "保存" }))

    const projectIds = [PROJECTS[0]!.id]
    expect(updateCompanyParty).toHaveBeenNthCalledWith(1, ROWS.contractor.id, "contractor", { projectIds })
    await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).not.toBeInTheDocument())
    vi.mocked(getCompanyPartyDetail).mockResolvedValueOnce({
      ok: true,
      data: { party: { ...ROWS.contractor, projectIds }, legacyContact: null, accounts: [], projects: [] },
    })
    await screen.findByRole("button", { name: "更多操作" })
    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const reopened = within(await screen.findByRole("dialog", { name: dialogName }))
    await user.click(await reopened.findByRole("checkbox", { name: /关联项目.*演示项目-甲/ }))
    await user.click(reopened.getByRole("button", { name: "保存" }))

    expect(updateCompanyParty).toHaveBeenNthCalledWith(2, ROWS.contractor.id, "contractor", { projectIds: [] })
    expect(updateCompanyParty).toHaveBeenCalledTimes(2)
  })

  it("公司侧编辑无任何改动时关闭弹窗且不发请求", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByRole("button", { name: "更多操作" })
    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const dialogName = "编辑参建单位"
    const dialog = within(await screen.findByRole("dialog", { name: dialogName }))

    await user.click(dialog.getByRole("button", { name: "保存" }))

    await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).not.toBeInTheDocument())
    expect(updateCompanyParty).not.toHaveBeenCalled()
  })

  it("删除需二次确认，确认后调用删除接口", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")

    await user.click(openActions().getByRole("button", { name: "删除" }))
    const dialog = await screen.findByRole("dialog", { name: "删除参建单位？" })
    expect(
      within(dialog).getByText(
        "仅在没有联系人账号、项目成员和施工人员引用时可删除；删除后「测试-主管部门（演示）」不再出现在列表与选项中。",
      ),
    ).toBeInTheDocument()
    expect(deleteCompanyParty).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(deleteCompanyParty).toHaveBeenCalledWith("party-authority", "authority")
    })
  })

  it("行内停用单位需二次确认，说明联系人会话立即失效且不自动恢复", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")

    const row = screen.getByText("测试-主管部门（演示）").closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const toggle = within(row as HTMLElement).getByRole("switch", {
      name: "测试-主管部门（演示） 启用状态",
    })
    await user.click(toggle)

    const dialog = await screen.findByRole("dialog", { name: "停用参建单位？" })
    expect(within(dialog).getByText(/该单位所有联系人账号会立即退出登录/u)).toBeInTheDocument()
    expect(within(dialog).getByText(/重新启用不会自动恢复联系人账号与项目岗位/u)).toBeInTheDocument()
    expect(updateCompanyParty).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole("button", { name: "确认停用" }))
    await waitFor(() => {
      expect(updateCompanyParty).toHaveBeenCalledWith("party-authority", "authority", {
        isActive: false,
      })
    })
  })

  it("删除遇 409 时在确认框内显示接口返回的原因文案", async () => {
    const user = userEvent.setup()
    vi.mocked(deleteCompanyParty).mockResolvedValue({
      ok: false,
      error: new ApiError("该单位仍有外部联系人账号，不能删除", {
        code: "PARTY_IN_USE",
        status: 409,
        requestId: "req-delete-in-use",
      }),
    })
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")

    await user.click(openActions().getByRole("button", { name: "删除" }))
    const dialog = await screen.findByRole("dialog", { name: "删除参建单位？" })
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

    expect(
      await within(dialog).findByText("该单位仍有外部联系人账号，不能删除"),
    ).toBeInTheDocument()
    expect(deleteCompanyParty).toHaveBeenCalledWith("party-authority", "authority")
  })

  it("编辑从详情回填真实资料与项目，弹窗无启用开关和脱敏电话输入", async () => {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("tab", { name: "施工单位" }))
    await screen.findByText("测试-施工单位（演示）")

    const detailParty: PartyListItem = {
      ...ROWS.contractor,
      name: "测试-详情回填施工单位（测试）",
      contactName: "测试-详情联系人（测试）",
      contactPhone: "199****8888",
      remark: "测试-详情备注（测试）",
      isActive: true,
      projectIds: [PROJECTS[1]!.id],
      projectCount: 1,
    }
    vi.mocked(getCompanyPartyDetail).mockResolvedValue({
      ok: true,
      data: {
        party: detailParty,
        legacyContact: { name: "测试-详情联系人（测试）", phoneMasked: "199****8888" },
        accounts: [],
        projects: [{ id: PROJECTS[1]!.id, name: PROJECTS[1]!.name }],
      },
    })

    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑参建单位" })
    expect(getCompanyPartyDetail).toHaveBeenCalledWith("party-contractor", "contractor")
    expect(within(dialog).getByLabelText(/单位名称/)).toHaveValue("测试-详情回填施工单位（测试）")
    expect(within(dialog).getByLabelText(/备注/)).toHaveValue("测试-详情备注（测试）")
    // 编辑表单不再回填旧文字联系人，也没有联系电话输入。
    expect(within(dialog).queryByLabelText(/联系电话/)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("switch", { name: "启用该单位" })).toBeNull()
    expect(within(dialog).queryByText(/停用后该单位所有联系人账号会立即退出登录/)).not.toBeInTheDocument()
    // 详情仅关联乙项目，列表行关联两个项目。
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 演示项目-甲（测试）",
      }),
    ).not.toBeChecked()
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 演示项目-乙（测试）",
      }),
    ).toBeChecked()

    // 只新增勾选甲项目：载荷相对详情快照只含项目集合（详情为乙），其余未改字段全部省略。
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "关联项目 演示项目-甲（测试）",
      }),
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(updateCompanyParty).toHaveBeenCalledTimes(1)
    })
    const call = vi.mocked(updateCompanyParty).mock.calls[0]
    expect(call?.[0]).toBe("party-contractor")
    expect(call?.[1]).toBe("contractor")
    const payload = call?.[2]
    expect(payload).not.toHaveProperty("type")
    expect(payload).not.toHaveProperty("contactPhone")
    expect(payload).not.toHaveProperty("contactName")
    expect(payload).not.toHaveProperty("name")
    expect(payload).not.toHaveProperty("remark")
    expect(payload).not.toHaveProperty("isActive")
    expect(payload).toEqual({
      projectIds: expect.arrayContaining([PROJECTS[0]!.id, PROJECTS[1]!.id]),
    })
    expect((payload as { projectIds: string[] }).projectIds).toHaveLength(2)
  })

  it("详情加载失败（含 404）显示错误且不打开空表单", async () => {
    const user = userEvent.setup()
    vi.mocked(getCompanyPartyDetail).mockResolvedValue({
      ok: false,
      error: new ApiError("该单位不存在", {
        code: "NOT_FOUND",
        status: 404,
        requestId: "req-detail-404",
      }),
    })
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")

    await user.click(openActions().getByRole("button", { name: "编辑" }))

    expect(await screen.findByText("该单位不存在")).toBeInTheDocument()
    expect(screen.queryByRole("dialog", { name: "编辑参建单位" })).not.toBeInTheDocument()
  })

  it("行内「联系人」展开加载详情并显示联系人账号，切 tab 收起", async () => {
    const user = userEvent.setup()
    vi.mocked(getCompanyPartyDetail).mockResolvedValue({
      ok: true,
      data: {
        party: ROWS.authority,
        legacyContact: { name: "测试-旧文字联系人（测试）", phoneMasked: "199****0000" },
        accounts: [
          {
            memberId: "member-expanded",
            name: "测试-展开联系人（测试）",
            phoneMasked: "199****1111",
            isActive: true,
            partyAccess: 1,
            projectIds: [],
            accountStatus: "opened",
          },
        ],
        projects: [],
      },
    })
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("button", { name: "联系人" }))

    expect(getCompanyPartyDetail).toHaveBeenCalledWith("party-authority", "authority")
    expect(await screen.findByText("测试-展开联系人（测试）")).toBeInTheDocument()
    expect(screen.getByText("199****1111")).toBeInTheDocument()
    expect(screen.getByText("测试-旧文字联系人（测试）")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "新增联系人" })).toBeInTheDocument()

    await user.click(screen.getByRole("tab", { name: "建设单位" }))
    await waitFor(() => {
      expect(screen.queryByText("测试-展开联系人（测试）")).not.toBeInTheDocument()
    })
  })

  it("列表为空时标题为「暂无数据」，补充说明保留", async () => {
    vi.mocked(listCompanyParties).mockResolvedValue({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    })
    render(<PartiesPage permissions={VIEW_PERMISSIONS} projects={PROJECTS} />)

    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(
      screen.getByText("当前分类或筛选条件下没有单位，可以调整条件后重试。"),
    ).toBeInTheDocument()
  })

  it("详情延迟返回：等待中新增并填写后，旧详情不回填也不覆盖新增内容", async () => {
    const user = userEvent.setup()
    const detail = deferred<DetailResult>()
    vi.mocked(getCompanyPartyDetail).mockImplementation(() => detail.promise)
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-主管部门（演示）")

    await user.click(openActions().getByRole("button", { name: "编辑" }))
    expect(getCompanyPartyDetail).toHaveBeenCalledWith("party-authority", "authority")

    // 详情尚未返回时改为新增并填写内容。
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    let dialog = await screen.findByRole("dialog", { name: /新增主管部门/ })
    await user.type(within(dialog).getByLabelText(/单位名称/), "测试-新增未保存（测试）")
    expect(within(dialog).getByLabelText(/单位名称/)).toHaveValue("测试-新增未保存（测试）")

    const staleParty: PartyListItem = {
      ...ROWS.authority,
      name: "测试-甲单位详情（测试）",
      contactName: "测试-甲联系人（测试）",
    }
    await act(async () => {
      detail.resolve({
        ok: true,
        data: { party: staleParty, legacyContact: null, accounts: [], projects: [] },
      })
      await detail.promise
    })

    // 过期详情不得弹出编辑表单，也不得覆盖正在填写的新增内容。
    expect(screen.queryByRole("dialog", { name: "编辑参建单位" })).not.toBeInTheDocument()
    dialog = screen.getByRole("dialog", { name: /新增主管部门/ })
    expect(within(dialog).getByLabelText(/单位名称/)).toHaveValue("测试-新增未保存（测试）")

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(createCompanyParty).toHaveBeenCalledTimes(1)
    })
    expect(createCompanyParty).toHaveBeenCalledWith(
      expect.objectContaining({ type: "authority", name: "测试-新增未保存（测试）" }),
    )
    expect(updateCompanyParty).not.toHaveBeenCalled()
  })

  it("详情延迟返回：连续编辑两行时只回填后一行，保存走后者", async () => {
    const user = userEvent.setup()
    const firstRow: PartyListItem = {
      ...ROWS.authority,
      id: "party-authority-a",
      name: "测试-甲单位（测试）",
    }
    const secondRow: PartyListItem = {
      ...ROWS.authority,
      id: "party-authority-b",
      name: "测试-乙单位（测试）",
    }
    vi.mocked(listCompanyParties).mockImplementation(async ({ type }) => ({
      ok: true,
      data: {
        items: type === "authority" ? [firstRow, secondRow] : [ROWS[type]],
        total: type === "authority" ? 2 : 1,
        page: 1,
        pageSize: 10,
      },
    }))
    const firstDetail = deferred<DetailResult>()
    const secondDetail = deferred<DetailResult>()
    vi.mocked(getCompanyPartyDetail).mockImplementation((partyId) =>
      partyId === firstRow.id ? firstDetail.promise : secondDetail.promise,
    )
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await screen.findByText("测试-甲单位（测试）")

    const firstTableRow = screen.getByText("测试-甲单位（测试）").closest<HTMLElement>('[role="row"]')
    const secondTableRow = screen.getByText("测试-乙单位（测试）").closest<HTMLElement>('[role="row"]')
    expect(firstTableRow).not.toBeNull()
    expect(secondTableRow).not.toBeNull()
    await user.click(openActions(within(firstTableRow as HTMLElement)).getByRole("button", { name: "编辑" }))
    await user.click(openActions(within(secondTableRow as HTMLElement)).getByRole("button", { name: "编辑" }))
    expect(getCompanyPartyDetail).toHaveBeenCalledTimes(2)

    // 甲的详情先返回，但已被乙的编辑操作作废，不得回填或打开表单。
    await act(async () => {
      firstDetail.resolve({
        ok: true,
        data: {
          party: {
            ...firstRow,
            name: "测试-甲详情（测试）",
            contactName: "测试-甲联系人（测试）",
          },
          legacyContact: null,
          accounts: [],
          projects: [],
        },
      })
      await firstDetail.promise
    })
    expect(screen.queryByRole("dialog", { name: "编辑参建单位" })).not.toBeInTheDocument()

    // 乙的详情最后返回，只有它回填并打开表单。
    await act(async () => {
      secondDetail.resolve({
        ok: true,
        data: {
          party: {
            ...secondRow,
            name: "测试-乙详情（测试）",
            contactName: "测试-乙联系人（测试）",
          },
          legacyContact: null,
          accounts: [],
          projects: [],
        },
      })
      await secondDetail.promise
    })

    const dialog = await screen.findByRole("dialog", { name: "编辑参建单位" })
    expect(within(dialog).getByLabelText(/单位名称/)).toHaveValue("测试-乙详情（测试）")

    const nameInput = within(dialog).getByLabelText(/单位名称/)
    await user.clear(nameInput)
    await user.click(nameInput)
    await user.paste("测试-乙详情改名（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(updateCompanyParty).toHaveBeenCalledTimes(1)
    })
    const call = vi.mocked(updateCompanyParty).mock.calls[0]
    expect(call?.[0]).toBe("party-authority-b")
    expect(call?.[1]).toBe("authority")
    expect(call?.[2]).toEqual({ name: "测试-乙详情改名（测试）" })
  })

  it("CSP-321 对调改名：联系人项目授权按最新名称展示并提交对应项目 ID", async () => {
    const user = userEvent.setup()
    const idA = "test-project-aaa"
    const idB = "test-project-bbb"
    const staleProjects = [
      { id: idA, name: "甲（测试）" },
      { id: idB, name: "乙（测试）" },
    ]
    const row: PartyListItem = {
      ...ROWS.owner,
      id: "party-owner-swap",
      name: "测试-对调单位（测试）",
      projectIds: [idA],
      projectCount: 1,
    }
    vi.mocked(listCompanyParties).mockImplementation(async ({ type }) => ({
      ok: true,
      data: {
        items: type === "owner" ? [row] : [ROWS[type]],
        total: 1,
        page: 1,
        pageSize: 10,
      },
    }))
    // 会话快照仍是对调前的名称，最新列表已把 idA 叫「乙」、idB 叫「丙」。
    vi.mocked(listCompanyProjects).mockResolvedValue(
      companyProjectPage([
        projectFixture(idA, "乙（测试）", "PRJ-TEST-AAAAAA"),
        projectFixture(idB, "丙（测试）", "PRJ-TEST-BBBBBB"),
      ]),
    )
    vi.mocked(getCompanyPartyDetail).mockResolvedValue({
      ok: true,
      data: {
        party: row,
        legacyContact: null,
        accounts: [
          {
            memberId: "member-swap",
            name: "测试-联系人（测试）",
            phoneMasked: "199****0001",
            isActive: true,
            partyAccess: 1,
            projectIds: [],
            accountStatus: "opened",
          },
        ],
        projects: [{ id: idA, name: "甲（测试）" }],
      },
    })
    vi.mocked(openPartyContact).mockResolvedValue({
      ok: true,
      data: {
        account: {
          memberId: "member-swap-new",
          name: "测试-新联系人（测试）",
          phoneMasked: "199****1234",
          isActive: true,
          partyAccess: 1,
          projectIds: [idA],
          accountStatus: "opened",
        },
        temporaryPassword: "测试-临时口令-SWAP1234",
      },
    })

    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={staleProjects} />)
    await user.click(screen.getByRole("tab", { name: "建设单位" }))
    await screen.findByText("测试-对调单位（测试）")
    await user.click(screen.getByRole("button", { name: "联系人" }))
    await screen.findByText("测试-联系人（测试）")
    await user.click(screen.getByRole("button", { name: "新增联系人" }))

    const dialog = await screen.findByRole("dialog", { name: "新增联系人" })
    const swappedOption = await within(dialog).findByRole("checkbox", {
      name: "项目 乙（测试）",
    })
    expect(swappedOption).toBeInTheDocument()
    // 不展示会话里的过期名称，也不展示本单位未关联的 idB。
    expect(
      within(dialog).queryByRole("checkbox", { name: /项目 甲（测试）/u }),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole("checkbox", { name: /项目 丙（测试）/u }),
    ).not.toBeInTheDocument()

    await user.type(within(dialog).getByLabelText("姓名"), "测试-新联系人（测试）")
    await user.type(within(dialog).getByLabelText("联系电话"), "19900001234")
    await user.click(swappedOption)
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(openPartyContact).toHaveBeenCalledWith("party-owner-swap", "owner", {
        name: "测试-新联系人（测试）",
        phone: "19900001234",
        projectIds: [idA],
        partyAccess: 1,
      })
    })
    const submitted = vi.mocked(openPartyContact).mock.calls[0]?.[2]
    expect(submitted?.projectIds).not.toContain(idB)
  })

  async function openOwnerCreateDialogWithRenamedProjects() {
    const idA = "test-project-aaa"
    const idB = "test-project-bbb"
    const staleProjects = [
      { id: idA, name: "甲（测试）" },
      { id: idB, name: "乙（测试）" },
    ]
    vi.mocked(listCompanyProjects).mockResolvedValue(
      companyProjectPage([
        projectFixture(idA, "乙（测试）", "PRJ-TEST-AAAAAA"),
        projectFixture(idB, "丙（测试）", "PRJ-TEST-BBBBBB"),
      ]),
    )

    const { user, dialog } = await openOwnerCreateDialog(staleProjects)
    const renamedProject = await within(dialog).findByRole("checkbox", {
      name: "关联项目 乙（测试）",
    })
    return { user, dialog, renamedProject, idA, idB }
  }

  it("CSP-321 对调改名：单位关联项目按最新名称展示", async () => {
    const { dialog } = await openOwnerCreateDialogWithRenamedProjects()
    expect(
      within(dialog).getByRole("checkbox", {
        name: "关联项目 丙（测试）",
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole("checkbox", { name: /关联项目 甲（测试）/u }),
    ).not.toBeInTheDocument()
  })

  it("CSP-321 对调改名：选中最新名称后提交对应项目 ID", async () => {
    const { user, dialog, renamedProject, idA, idB } = await openOwnerCreateDialogWithRenamedProjects()
    await pasteField(user, within(dialog).getByLabelText(/单位名称/), "测试-对调新建单位（测试）")
    await pasteField(user, within(dialog).getByLabelText(/统一社会信用代码/), "91350100MA0000000X")
    await user.click(renamedProject)
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(createCompanyParty).toHaveBeenCalledTimes(1)
    })
    const payload = vi.mocked(createCompanyParty).mock.calls[0]?.[0]
    expect(payload).toMatchObject({ type: "owner", projectIds: [idA] })
    expect(payload?.projectIds).not.toContain(idB)
  })

  it("CSP-321 项目列表加载失败：不显示过期名称、禁止提交并可重试", async () => {
    const user = userEvent.setup()
    const staleProjects = [
      { id: "test-project-aaa", name: "甲（测试）" },
      { id: "test-project-bbb", name: "乙（测试）" },
    ]
    vi.mocked(listCompanyProjects).mockResolvedValue({
      ok: false,
      error: new ApiError("当前公司项目加载失败（测试）", {
        code: "PROJECT_LIST_FAILED",
        status: 500,
        requestId: "req-project-list",
      }),
    })

    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={staleProjects} />)
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("tab", { name: "建设单位" }))
    await screen.findByText("测试-建设单位（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))

    const dialog = await screen.findByRole("dialog", { name: /新增建设单位/ })
    expect(
      await within(dialog).findByText("当前公司项目加载失败（测试）"),
    ).toBeInTheDocument()
    // 不回退到 projects 属性里的过期名称。
    expect(within(dialog).queryByText(/乙（测试）/u)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("checkbox", { name: /关联项目 /u })).not.toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled()

    // 重试成功后展示最新列表并恢复提交。
    vi.mocked(listCompanyProjects).mockResolvedValue(
      companyProjectPage([
        projectFixture("test-project-aaa", "乙（测试）", "PRJ-TEST-AAAAAA"),
      ]),
    )
    await user.click(within(dialog).getByRole("button", { name: "重试" }))
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 乙（测试）",
      }),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "保存" })).not.toBeDisabled()

    // 关闭后重新打开会再次请求当前公司项目。
    const callsBeforeReopen = vi.mocked(listCompanyProjects).mock.calls.length
    await user.click(within(dialog).getByRole("button", { name: "取消" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /新增建设单位/ })).not.toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    await screen.findByRole("dialog", { name: /新增建设单位/ })
    await waitFor(() => {
      expect(vi.mocked(listCompanyProjects).mock.calls.length).toBe(callsBeforeReopen + 1)
    })
  })

  it("CSP-321 打开表单时按 pageSize=50 与 total 翻页取全量项目", async () => {
    const user = userEvent.setup()
    const firstPage = Array.from({ length: 50 }, (_, index) =>
      projectFixture(
        `test-project-${String(index).padStart(2, "0")}`,
        `测试项目${String(index).padStart(2, "0")}（测试）`,
        `PRJ-TEST-${String(index).padStart(4, "0")}`,
      ),
    )
    const lastPage = [
      projectFixture("test-project-50", "测试项目50（测试）", "PRJ-TEST-0050"),
    ]
    vi.mocked(listCompanyProjects).mockImplementation(async (query) =>
      companyProjectPage(
        query.page === 1 ? firstPage : lastPage,
        51,
        query.page,
      ),
    )

    render(
      <PartiesPage
        permissions={MANAGE_PERMISSIONS}
        projects={[{ id: "test-project-50", name: "测试项目50（旧名称）（测试）" }]}
      />,
    )
    await screen.findByText("测试-主管部门（演示）")
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))

    const dialog = await screen.findByRole("dialog", { name: /新增主管部门/ })
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "首联系人项目 测试项目50（测试）",
      }),
    ).toBeInTheDocument()
    expect(listCompanyProjects).toHaveBeenNthCalledWith(1, { page: 1, pageSize: 50 })
    expect(listCompanyProjects).toHaveBeenNthCalledWith(2, { page: 2, pageSize: 50 })
  })
})

describe("#395 / #428 建设与施工单位编辑保存", () => {
  const dialogName = "编辑参建单位"
  const unitTypes = [
    { type: "owner", label: "建设单位" },
    { type: "contractor", label: "施工单位" },
  ] as const
  const failedProjects = {
    ok: false,
    error: new ApiError("测试-项目候选不可用", {
      code: "PROJECT_LIST_FAILED",
      status: 500,
      requestId: "test-edit-project-options",
    }),
  } as const

  async function openEditForm(type: "owner" | "contractor", party = ROWS[type]) {
    const user = userEvent.setup()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await user.click(screen.getByRole("tab", { name: type === "owner" ? "建设单位" : "施工单位" }))
    const row = within(await screen.findByRole("row", { name: new RegExp(ROWS[type].name, "u") }))
    await user.click(openActions(row).getByRole("button", { name: "编辑" }))
    const form = within(await screen.findByRole("dialog", { name: dialogName }))
    expect(getCompanyPartyDetail).toHaveBeenCalledWith(party.id, type)
    expect(form.getByRole("textbox", { name: "单位名称" })).toHaveValue(party.name)
    return { user, form }
  }

  it.each(unitTypes)("编辑$label候选加载中，无改动保存不更新并关闭", async ({ type }) => {
    const pending = deferred<Awaited<ReturnType<typeof listCompanyProjects>>>()
    vi.mocked(listCompanyProjects).mockReturnValueOnce(pending.promise)
    const { user, form } = await openEditForm(type)
    const projects = within(form.getByRole("group", { name: "关联项目" }))
    expect(projects.getByText("正在加载项目…")).toBeInTheDocument()
    expect(projects.queryByRole("checkbox")).not.toBeInTheDocument()

    const save = form.getByRole("button", { name: "保存" })
    expect(save).toBeEnabled()
    await user.click(save)
    await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).not.toBeInTheDocument())
    expect(updateCompanyParty).not.toHaveBeenCalled()

    await act(async () => pending.resolve(companyProjectPage(FRESH_PROJECTS)))
  })

  it.each(unitTypes)("编辑$label候选加载失败，无改动保存不更新并关闭", async ({ type }) => {
    vi.mocked(listCompanyProjects).mockResolvedValueOnce(failedProjects)
    const { user, form } = await openEditForm(type)
    const projects = within(form.getByRole("group", { name: "关联项目" }))
    expect(await projects.findByText("项目加载失败，请点击重试。")).toBeInTheDocument()
    expect(projects.queryByRole("checkbox")).not.toBeInTheDocument()

    const save = form.getByRole("button", { name: "保存" })
    expect(save).toBeEnabled()
    await user.click(save)
    await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).not.toBeInTheDocument())
    expect(updateCompanyParty).not.toHaveBeenCalled()
  })

  it("编辑施工单位候选加载失败，改名保存提示候选未就绪并保留表单", async () => {
    vi.mocked(listCompanyProjects).mockResolvedValueOnce(failedProjects)
    const { user, form } = await openEditForm("contractor")
    expect(await form.findByRole("alert")).toHaveTextContent("测试-项目候选不可用")
    const name = form.getByRole("textbox", { name: "单位名称" })
    await user.clear(name)
    await pasteField(user, name, "测试-改名后的施工单位（演示）")
    await user.click(form.getByRole("button", { name: "保存" }))

    expect(await form.findByText("当前公司项目尚未加载完成，请稍后重试")).toHaveAttribute("role", "alert")
    expect(screen.getByRole("dialog", { name: dialogName })).toBeInTheDocument()
    expect(name).toHaveValue("测试-改名后的施工单位（演示）")
    expect(updateCompanyParty).not.toHaveBeenCalled()
  })

  it("编辑建设单位候选加载失败，清空信用代码仍触发必填校验", async () => {
    vi.mocked(listCompanyProjects).mockResolvedValueOnce(failedProjects)
    const { user, form } = await openEditForm("owner")
    expect(await form.findByRole("alert")).toHaveTextContent("测试-项目候选不可用")
    const creditCode = form.getByRole("textbox", { name: "统一社会信用代码" })
    expect(creditCode).toHaveValue(ROWS.owner.creditCode)
    await user.clear(creditCode)
    await user.click(form.getByRole("button", { name: "保存" }))

    expect(creditCode).toHaveAttribute("aria-invalid", "true")
    expect(creditCode).toHaveAccessibleDescription("请填写此项")
    expect(screen.getByRole("dialog", { name: dialogName })).toBeInTheDocument()
    expect(updateCompanyParty).not.toHaveBeenCalled()
  })

  it.each(unitTypes)("编辑$label清空备注后只提交 remark: null 并关闭弹窗", async ({ type, label }) => {
    const party = { ...ROWS[type], name: `（测试）清空备注${label}`, remark: "（测试）原备注" }
    vi.mocked(getCompanyPartyDetail).mockResolvedValueOnce({
      ok: true,
      data: { party, legacyContact: null, accounts: [], projects: [] },
    })
    vi.mocked(updateCompanyParty).mockResolvedValueOnce({ ok: true, data: { ...party, remark: null } })

    const { user, form } = await openEditForm(type, party)
    expect(await form.findByRole("checkbox", { name: /关联项目.*演示项目-甲/ })).toBeChecked()
    const remark = form.getByRole("textbox", { name: "备注" })
    expect(remark).toHaveValue(party.remark)
    await user.clear(remark)
    await user.click(form.getByRole("button", { name: "保存" }))

    await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).not.toBeInTheDocument())
    expect(updateCompanyParty).toHaveBeenCalledExactlyOnceWith(party.id, type, { remark: null })
    expect(vi.mocked(updateCompanyParty).mock.calls[0]?.[2]).toStrictEqual({ remark: null })
  })

  it("编辑建设单位候选加载就绪，清空信用代码触发必填校验并保留弹窗", async () => {
    const { user, form } = await openEditForm("owner")
    expect(await form.findByRole("checkbox", { name: /关联项目.*演示项目-甲/ })).toBeChecked()
    const creditCode = form.getByRole("textbox", { name: "统一社会信用代码" })
    expect(creditCode).toHaveValue(ROWS.owner.creditCode)
    await user.clear(creditCode)
    await user.click(form.getByRole("button", { name: "保存" }))

    expect(updateCompanyParty).not.toHaveBeenCalled()
    expect(creditCode).toHaveAttribute("aria-invalid", "true")
    expect(creditCode).toHaveAccessibleDescription("请填写此项")
    expect(screen.getByRole("dialog", { name: dialogName })).toBeInTheDocument()
  })

  it("施工单位编辑弹窗没有地区和信用代码输入框", async () => {
    const { form } = await openEditForm("contractor")
    expect(form.queryByLabelText(/地区/)).toBeNull()
    expect(form.queryByLabelText(/统一社会信用代码/)).toBeNull()
  })
})

describe("#396 删除后的名册分页", () => {
  const firstPage = Array.from({ length: 10 }, (_, index) => ({
    ...ROWS.authority,
    id: `test-delete-first-page-${index}`,
    name: `测试-删除分页第一页单位 ${index + 1}`,
  }))
  const deletedParty = { ...ROWS.authority, id: "test-delete-party", name: "测试-第二页待删单位" }

  it("删除末页唯一一行后回到上一页并保持加载到数据返回", async () => {
    const user = userEvent.setup()
    const fallback = deferred<Awaited<ReturnType<PartiesPageApi["list"]>>>()
    const list = vi.fn<PartiesPageApi["list"]>()
      .mockResolvedValueOnce({ ok: true, data: { items: firstPage, total: 11, page: 1, pageSize: 10 } })
      .mockResolvedValueOnce({ ok: true, data: { items: [deletedParty], total: 11, page: 2, pageSize: 10 } })
      .mockResolvedValueOnce({ ok: true, data: { items: [], total: 10, page: 2, pageSize: 10 } })
      .mockReturnValueOnce(fallback.promise)
    const api = { ...createCompanyPartiesPageApi(), list }

    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} api={api} />)
    expect(await screen.findByRole("cell", { name: firstPage[0]!.name })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "下一页" }))
    expect(await screen.findByRole("cell", { name: deletedParty.name })).toBeInTheDocument()
    expect(screen.getAllByRole("row")).toHaveLength(2)
    expect(screen.getByRole("button", { name: "第 2 页", current: "page" })).toBeInTheDocument()
    expect(list.mock.lastCall?.[0].page).toBe(2)

    await user.click(openActions().getByRole("button", { name: "删除" }))
    const dialog = await screen.findByRole("dialog", { name: "删除参建单位？" })
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))
    await waitFor(() => expect(list.mock.calls.map(([query]) => query.page)).toEqual([1, 2, 2, 1]))
    expect(deleteCompanyParty).toHaveBeenCalledWith(deletedParty.id, "authority")
    expect(within(screen.getByRole("navigation", { name: "分页" })).getByText("加载中…")).toBeInTheDocument()
    expect(screen.queryByText("暂无数据")).not.toBeInTheDocument()

    await act(async () => fallback.resolve({ ok: true, data: { items: firstPage, total: 10, page: 1, pageSize: 10 } }))
    expect(screen.getByRole("cell", { name: firstPage[0]!.name })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "第 1 页", current: "page" })).toBeInTheDocument()
    expect(list.mock.lastCall?.[0].page).toBe(1)
  })

  it("删除后当前页仍有行时保留请求页与显示页", async () => {
    const user = userEvent.setup()
    const remaining = { ...deletedParty, id: "test-remaining-party", name: "测试-第二页保留单位" }
    const list = vi.fn<PartiesPageApi["list"]>()
      .mockResolvedValueOnce({ ok: true, data: { items: firstPage, total: 12, page: 1, pageSize: 10 } })
      .mockResolvedValueOnce({
        ok: true, data: { items: [deletedParty, remaining], total: 12, page: 2, pageSize: 10 },
      })
      .mockResolvedValueOnce({ ok: true, data: { items: [remaining], total: 11, page: 2, pageSize: 10 } })
    const api = { ...createCompanyPartiesPageApi(), list }

    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} api={api} />)
    expect(await screen.findByRole("cell", { name: firstPage[0]!.name })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "下一页" }))
    const target = await screen.findByRole("cell", { name: deletedParty.name })
    expect(screen.getByRole("cell", { name: remaining.name })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "第 2 页", current: "page" })).toBeInTheDocument()
    expect(list.mock.lastCall?.[0].page).toBe(2)

    await user.click(openActions(within(target.closest<HTMLElement>('[role="row"]')!)).getByRole("button", { name: "删除" }))
    const dialog = await screen.findByRole("dialog", { name: "删除参建单位？" })
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

    expect(await screen.findByText("第 11–11 条，共 11 条")).toBeInTheDocument()
    expect(deleteCompanyParty).toHaveBeenCalledWith(deletedParty.id, "authority")
    expect(screen.getByRole("cell", { name: remaining.name })).toBeInTheDocument()
    expect(screen.queryByRole("cell", { name: deletedParty.name })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "第 2 页", current: "page" })).toBeInTheDocument()
    expect(list.mock.calls.map(([query]) => query.page)).toEqual([1, 2, 2])
  })
})

describe("#393 列表上下文与详情一致性", () => {
  const editTitle = "编辑参建单位"
  const secondPageParty = { ...ROWS.authority, id: "test-page-2", name: "测试-第二页单位" }
  const tenant = { id: "test-tenant-a", name: "测试-甲公司" }
  const cityParty = {
    ...ROWS.authority,
    tenantId: tenant.id,
    tenantName: tenant.name,
    regionCodes: ["11", "1101"],
    regionPath: [{ code: "11", name: "北京市" }, { code: "1101", name: "市辖区" }],
    level: 2,
  } satisfies PartyListItem
  const contact: PartyAccount = {
    memberId: "test-panel-contact",
    name: "测试-面板联系人",
    phoneMasked: "199****0000",
    isActive: true,
    partyAccess: 1,
    projectIds: PROJECTS.map(({ id }) => id),
    accountStatus: "opened",
  }

  function mockPaginatedList() {
    const firstPage = [ROWS.authority, ...Array.from({ length: 9 }, (_, index) => ({
      ...ROWS.authority,
      id: `test-page-1-${index}`,
      name: `测试-第一页单位 ${index}`,
    }))]
    vi.mocked(listCompanyParties).mockImplementation(async ({ page, pageSize }) => ({
      ok: true,
      data: { items: page === 1 ? firstPage : [secondPageParty], total: 11, page, pageSize },
    }))
  }

  function detailFor(party: PartyListItem, accounts: readonly PartyAccount[] = []): DetailResult {
    return { ok: true, data: { party, accounts, legacyContact: null, projects: PROJECTS } }
  }

  async function openCityAuthorityEdit(party: PartyListItem) {
    const user = userEvent.setup()
    vi.mocked(listCompanyParties).mockResolvedValueOnce({
      ok: true, data: { items: [cityParty], total: 1, page: 1, pageSize: 10 },
    })
    vi.mocked(getCompanyPartyDetail).mockResolvedValueOnce(detailFor(party))
    render(
      <PartiesPage
        permissions={MANAGE_PERMISSIONS}
        projects={PROJECTS}
        platform={{ fixedType: "authority", fixedLevel: 2, tenants: [tenant], canEditParty: true }}
      />,
    )
    const city = await screen.findByRole("cell", { name: "市级" })
    const row = within(city.closest<HTMLElement>('[role="row"]')!)
    expect(row.getByRole("cell", { name: cityParty.name })).toBeInTheDocument()
    await user.click(openActions(row).getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: editTitle })
    expect(within(dialog).getByRole("textbox", { name: "单位名称" })).toHaveValue(party.name)
    return { user, dialog }
  }

  it("翻页后丢弃尚未返回的编辑详情", async () => {
    const user = userEvent.setup()
    const pending = deferred<DetailResult>()
    mockPaginatedList()
    vi.mocked(getCompanyPartyDetail).mockReturnValueOnce(pending.promise)
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    const name = await screen.findByRole("cell", { name: ROWS.authority.name })
    await user.click(openActions(within(name.closest<HTMLElement>('[role="row"]')!)).getByRole("button", { name: "编辑" }))
    expect(getCompanyPartyDetail).toHaveBeenCalledExactlyOnceWith(ROWS.authority.id, "authority")
    expect(screen.queryByRole("dialog", { name: editTitle })).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "下一页" }))
    expect(await screen.findByRole("cell", { name: secondPageParty.name })).toBeInTheDocument()
    await act(async () => pending.resolve(detailFor(ROWS.authority)))

    expect(screen.queryByRole("dialog", { name: editTitle })).not.toBeInTheDocument()
  })

  it("切换所属公司筛选后丢弃尚未返回的编辑详情", async () => {
    const user = userEvent.setup()
    const pending = deferred<DetailResult>()
    const nextTenant = { id: "test-tenant-b", name: "测试-乙公司" }
    const nextRow = {
      ...cityParty, id: "test-party-b", name: "测试-乙公司单位",
      tenantId: nextTenant.id, tenantName: nextTenant.name,
    }
    const api = {
      ...createCompanyPartiesPageApi(),
      list: vi.fn<PartiesPageApi["list"]>(async ({ tenantId, page, pageSize }) => {
        const items = tenantId === nextTenant.id ? [nextRow] : [cityParty, nextRow]
        return { ok: true, data: { items, total: items.length, page, pageSize } }
      }),
      detail: vi.fn<PartiesPageApi["detail"]>(() => pending.promise),
    }
    render(
      <PartiesPage
        permissions={MANAGE_PERMISSIONS}
        projects={PROJECTS}
        api={api}
        platform={{ fixedType: "authority", fixedLevel: 2, tenants: [tenant, nextTenant], canEditParty: true }}
      />,
    )
    const name = await screen.findByRole("cell", { name: cityParty.name })
    await user.click(openActions(within(name.closest<HTMLElement>('[role="row"]')!)).getByRole("button", { name: "编辑" }))
    expect(api.detail).toHaveBeenCalledExactlyOnceWith(cityParty.id, "authority", tenant.id)
    expect(screen.queryByRole("dialog", { name: editTitle })).not.toBeInTheDocument()

    const filter = screen.getByRole("combobox", { name: "按所属公司筛选" })
    expect(filter).toHaveTextContent("全部公司")
    await user.click(filter)
    await user.click(await screen.findByRole("option", { name: nextTenant.name }))
    expect(await screen.findByRole("cell", { name: nextRow.name })).toBeInTheDocument()
    expect(screen.queryByRole("cell", { name: cityParty.name })).not.toBeInTheDocument()
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ tenantId: nextTenant.id, page: 1 }))
    await act(async () => pending.resolve(detailFor(cityParty)))

    expect(screen.queryByRole("dialog", { name: editTitle })).not.toBeInTheDocument()
  })

  it("翻页后保留已打开的编辑表单和输入", async () => {
    const user = userEvent.setup()
    mockPaginatedList()
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    const name = await screen.findByRole("cell", { name: ROWS.authority.name })
    const nextPage = screen.getByRole("button", { name: "下一页" })
    await user.click(openActions(within(name.closest<HTMLElement>('[role="row"]')!)).getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: editTitle })
    const input = within(dialog).getByRole("textbox", { name: "单位名称" })
    expect(input).toHaveValue(ROWS.authority.name)
    await user.type(input, "（测试-未保存）")

    // 直接派发底层翻页事件，模拟模态表单保持打开时的列表上下文变化。
    fireEvent.click(nextPage)
    expect(listCompanyParties).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    const stillOpen = screen.getByRole("dialog", { name: editTitle })
    expect(within(stillOpen).getByRole("textbox", { name: "单位名称" })).toHaveValue(`${ROWS.authority.name}（测试-未保存）`)
  })

  it.each([
    { action: "停用", isActive: true },
    { action: "启用", isActive: false },
  ])("单位$action成功后收起已展开的联系人面板", async ({ action, isActive }) => {
    const user = userEvent.setup()
    const party = { ...ROWS.authority, isActive }
    const updated = { ...party, isActive: !isActive }
    const panelName = `${party.name} 的联系人账号`
    vi.mocked(listCompanyParties)
      .mockResolvedValueOnce({ ok: true, data: { items: [party], total: 1, page: 1, pageSize: 10 } })
      .mockResolvedValueOnce({ ok: true, data: { items: [updated], total: 1, page: 1, pageSize: 10 } })
    vi.mocked(getCompanyPartyDetail).mockResolvedValueOnce(detailFor(party, [{ ...contact, isActive }]))
    const pending = deferred<Awaited<ReturnType<typeof updateCompanyParty>>>()
    vi.mocked(updateCompanyParty).mockReturnValueOnce(pending.promise)
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await user.click(await screen.findByRole("button", { name: "联系人" }))
    const panel = within(await screen.findByRole("region", { name: panelName }))
    const contactCell = panel.getByRole("cell", { name: contact.name })
    const cells = within(contactCell.closest<HTMLElement>('[role="row"]')!).getAllByRole("cell")
    expect(panel.getAllByRole("columnheader").map(header => header.textContent)).toEqual([
      "选择", "姓名", "状态", "访问权限", "项目数", "联系电话", "操作",
    ])
    expect(cells[2]).toHaveTextContent(isActive ? "启用" : "停用")
    expect(cells[4]).toHaveTextContent(/^2$/)
    expect(screen.getByRole("button", { name: "收起联系人" })).toHaveAttribute("aria-expanded", "true")

    const toggleName = `${party.name} 启用状态`
    const toggle = screen.getByRole("switch", { name: toggleName })
    expect(toggle).toHaveAttribute("aria-checked", String(isActive))
    await user.click(toggle)
    if (action === "停用") {
      const dialog = await screen.findByRole("dialog", { name: "停用参建单位？" })
      await user.click(within(dialog).getByRole("button", { name: "确认停用" }))
    }
    expect(contactCell).toBeInTheDocument()
    expect(updateCompanyParty).toHaveBeenCalledExactlyOnceWith(party.id, "authority", { isActive: !isActive })
    await act(async () => pending.resolve({ ok: true, data: updated }))

    expect(await screen.findByRole("switch", { name: toggleName })).toHaveAttribute("aria-checked", String(!isActive))
    expect(screen.getByRole("button", { name: "联系人" })).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByRole("region", { name: panelName })).not.toBeInTheDocument()
  })

  it("停用联系人后详情重读失败，显示错误并保留已显示的联系人信息", async () => {
    const user = userEvent.setup()
    const party = ROWS.authority
    const reload = deferred<DetailResult>()
    vi.mocked(getCompanyPartyDetail)
      .mockResolvedValueOnce(detailFor(party, [contact]))
      .mockReturnValueOnce(reload.promise)
    vi.mocked(setPartyContactActive).mockResolvedValueOnce({
      ok: true, data: { account: { ...contact, isActive: false, projectIds: [] } },
    })
    render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)
    await user.click(await screen.findByRole("button", { name: "联系人" }))
    const panel = within(await screen.findByRole("region", { name: `${party.name} 的联系人账号` }))
    const contactCell = panel.getByRole("cell", { name: contact.name })
    expect(panel.getByRole("cell", { name: contact.phoneMasked! })).toBeInTheDocument()
    expect(panel.queryByRole("alert")).not.toBeInTheDocument()

    await user.click(openActions(within(contactCell.closest<HTMLElement>('[role="row"]')!)).getByRole("button", { name: "停用" }))
    const dialog = await screen.findByRole("dialog", { name: "停用联系人？" })
    await user.click(within(dialog).getByRole("button", { name: "确认停用" }))
    expect(setPartyContactActive).toHaveBeenCalledExactlyOnceWith(party.id, "authority", contact.memberId, false)
    expect(getCompanyPartyDetail).toHaveBeenCalledTimes(2)
    expect(getCompanyPartyDetail).toHaveBeenLastCalledWith(party.id, "authority")
    await act(async () => reload.resolve({
      ok: false,
      error: new ApiError("测试-详情服务暂不可用", {
        code: "TEST_UNAVAILABLE", status: 503, requestId: "test-detail-reload",
      }),
    }))

    expect(await panel.findByRole("alert")).toHaveTextContent("联系人账号刷新失败：测试-详情服务暂不可用")
    expect(contactCell).toBeInTheDocument()
    expect(panel.getByRole("cell", { name: contact.phoneMasked! })).toBeInTheDocument()
  })

  it("主管部门无变更保存时，名册与详情级别不一致则提示并保留表单", async () => {
    const provinceParty = {
      ...cityParty, level: 1, regionCodes: cityParty.regionCodes.slice(0, 1),
      regionPath: cityParty.regionPath.slice(0, 1),
    } satisfies PartyListItem
    const { user, dialog } = await openCityAuthorityEdit(provinceParty)
    const form = within(dialog)
    expect(form.getByRole("combobox", { name: "地区 省级" })).toHaveTextContent("北京市")
    expect(form.getByRole("combobox", { name: "地区 市级" })).toHaveTextContent("请选择城市")
    await user.click(form.getByRole("button", { name: "保存" }))

    expect(await form.findByRole("alert")).toHaveTextContent("主管部门级别与名册不一致（名册：市级，详情：省级）")
    expect(screen.getByRole("dialog", { name: editTitle })).toBe(dialog)
    expect(updateCompanyParty).not.toHaveBeenCalled()
    expect(listCompanyParties).toHaveBeenCalledTimes(1)
  })

  it("主管部门无变更保存时，名册与详情级别一致则直接关窗", async () => {
    const { user, dialog } = await openCityAuthorityEdit(cityParty)
    expect(within(dialog).getByRole("combobox", { name: "地区 市级" })).toHaveTextContent("市辖区")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => expect(screen.queryByRole("dialog", { name: editTitle })).not.toBeInTheDocument())
    expect(updateCompanyParty).not.toHaveBeenCalled()
    expect(listCompanyParties).toHaveBeenCalledTimes(1)
  })
})

describe("#394 参建单位表单提交生命周期", () => {
  const firstTenant = { id: "test-tenant-a", name: "测试-甲公司（演示）" }
  const secondTenant = { id: "test-tenant-b", name: "测试-乙公司（演示）" }
  const createTitle = "新增施工单位"
  const editTitle = "编辑参建单位"

  async function openPlatformCreate(api?: PartiesPageApi) {
    const user = userEvent.setup()
    render(
      <PartiesPage
        permissions={MANAGE_PERMISSIONS}
        projects={PROJECTS}
        platform={{ fixedType: "contractor", tenants: [firstTenant, secondTenant] }}
        api={api}
      />,
    )
    await user.click(await screen.findByRole("button", { name: createTitle }))
    const dialog = await screen.findByRole("dialog", { name: createTitle })
    return { user, dialog }
  }

  it.each([
    ["成功", { ok: true, data: ROWS.authority }],
    ["失败", { ok: false, error: new ApiError("测试-甲单位保存失败", {
      code: "TEST_UNAVAILABLE", status: 503, requestId: "test-update-a",
    }) }],
  ] satisfies Array<[string, Awaited<ReturnType<typeof updateCompanyParty>>]>)(
    "甲单位保存%s返回时，乙单位编辑仍打开且保留输入",
    async (_outcome, result) => {
      const user = userEvent.setup()
      const firstParty = ROWS.authority
      const secondParty = { ...firstParty, id: "test-party-b", name: "测试-乙单位（演示）" }
      const pending = deferred<Awaited<ReturnType<typeof updateCompanyParty>>>()
      vi.mocked(listCompanyParties).mockResolvedValue({
        ok: true, data: { items: [firstParty, secondParty], total: 2, page: 1, pageSize: 10 },
      })
      vi.mocked(getCompanyPartyDetail).mockResolvedValueOnce({
        ok: true, data: { party: firstParty, legacyContact: null, accounts: [], projects: [] },
      }).mockResolvedValueOnce({
        ok: true, data: { party: secondParty, legacyContact: null, accounts: [], projects: [] },
      })
      vi.mocked(updateCompanyParty).mockReturnValueOnce(pending.promise)
      render(<PartiesPage permissions={MANAGE_PERMISSIONS} projects={PROJECTS} />)

      const firstCell = await screen.findByRole("cell", { name: firstParty.name })
      await user.click(openActions(within(firstCell.closest<HTMLElement>('[role="row"]')!)).getByRole("button", { name: "编辑" }))
      const firstForm = within(await screen.findByRole("dialog", { name: editTitle }))
      const firstName = firstForm.getByRole("textbox", { name: "单位名称" })
      expect(firstName).toHaveValue(firstParty.name)
      fireEvent.change(firstName, { target: { value: "测试-甲改名" } })
      await user.click(firstForm.getByRole("button", { name: "保存" }))
      expect(updateCompanyParty).toHaveBeenCalledExactlyOnceWith(firstParty.id, "authority", { name: "测试-甲改名" })

      await user.click(firstForm.getByRole("button", { name: "取消" }))
      const confirm = await screen.findByRole("dialog", { name: "放弃未保存的修改？" })
      await user.click(within(confirm).getByRole("button", { name: "放弃修改" }))
      expect(screen.queryByRole("dialog", { name: editTitle })).not.toBeInTheDocument()
      const secondCell = screen.getByRole("cell", { name: secondParty.name })
      await user.click(openActions(within(secondCell.closest<HTMLElement>('[role="row"]')!)).getByRole("button", { name: "编辑" }))
      const secondForm = within(await screen.findByRole("dialog", { name: editTitle }))
      const secondName = secondForm.getByRole("textbox", { name: "单位名称" })
      expect(secondName).toHaveValue(secondParty.name)
      fireEvent.change(secondName, { target: { value: "测试-乙未保存输入" } })

      await act(async () => pending.resolve(result))

      const currentForm = within(screen.getByRole("dialog", { name: editTitle }))
      expect(currentForm.getByRole("textbox", { name: "单位名称" })).toHaveValue("测试-乙未保存输入")
      expect(currentForm.queryByRole("alert")).not.toBeInTheDocument()
    },
  )

  it("平台创建在途切换公司，旧成功响应只刷新名册，写入仍提交给原公司", async () => {
    const pending = deferred<Awaited<ReturnType<PartiesPageApi["create"]>>>()
    const api = { ...createCompanyPartiesPageApi(), create: vi.fn<PartiesPageApi["create"]>(() => pending.promise) }
    const { user, dialog } = await openPlatformCreate(api)
    const form = within(dialog)
    const company = form.getByRole("combobox", { name: "所属公司" })
    const name = form.getByRole("textbox", { name: "单位名称" })
    const save = form.getByRole("button", { name: "保存" })
    expect(company).toHaveTextContent("请选择所属公司")
    expect(name).toHaveValue("")
    await user.click(company)
    await user.click(await screen.findByRole("option", { name: firstTenant.name }))
    expect(company).toHaveTextContent(firstTenant.name)
    const partyName = "测试-新建施工单位"
    const contactName = "测试-首联系人"
    const phone = "00000"
    fireEvent.change(name, { target: { value: partyName } })
    fireEvent.change(form.getByRole("textbox", { name: "首联系人姓名" }), { target: { value: contactName } })
    fireEvent.change(form.getByRole("textbox", { name: "首联系人联系电话" }), { target: { value: phone } })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    const expectedPayload = {
      type: "contractor", name: partyName, remark: null, region: null, projectIds: [], isActive: true,
      firstContact: { name: contactName, phone, projectIds: [] },
    }
    expect(api.create).toHaveBeenCalledExactlyOnceWith(expectedPayload, firstTenant.id)
    expect(listCompanyParties).toHaveBeenCalledTimes(1)

    await user.click(company)
    await user.click(await screen.findByRole("option", { name: secondTenant.name }))
    expect(company).toHaveTextContent(secondTenant.name)
    await act(async () => pending.resolve({
      ok: true,
      data: {
        ...ROWS.contractor, name: partyName, tenantId: firstTenant.id,
        account: {
          memberId: "test-member-contact", name: contactName, phoneMasked: null,
          isActive: true, partyAccess: null, projectIds: [], accountStatus: "opened",
        },
        temporaryPassword: "测试-旧临时口令",
      },
    }))

    expect(listCompanyParties).toHaveBeenCalledTimes(2)
    expect(api.create).toHaveBeenCalledExactlyOnceWith(expectedPayload, firstTenant.id)
    expect(screen.queryByRole("dialog", { name: "临时口令（仅显示一次）" })).not.toBeInTheDocument()
    const currentForm = within(screen.getByRole("dialog", { name: createTitle }))
    expect(currentForm.getByRole("combobox", { name: "所属公司" })).toHaveTextContent(secondTenant.name)
    expect(currentForm.getByRole("textbox", { name: "单位名称" })).toHaveValue(partyName)
  })

  it("平台新建选定所属公司后立即清除公司必填错误与描述", async () => {
    const { user, dialog } = await openPlatformCreate()
    const form = within(dialog)
    const company = form.getByRole("combobox", { name: "所属公司" })
    expect(company).toHaveTextContent("请选择所属公司")
    expect(company).toHaveAttribute("aria-invalid", "false")
    fireEvent.change(form.getByRole("textbox", { name: "单位名称" }), { target: { value: "测试-施工单位待提交" } })
    await user.click(form.getByRole("button", { name: "保存" }))
    expect(company).toHaveAttribute("aria-invalid", "true")
    expect(company).toHaveAccessibleDescription("请选择所属公司")
    expect(form.getByRole("alert")).toHaveTextContent("请选择所属公司")
    expect(createCompanyParty).not.toHaveBeenCalled()

    await user.click(company)
    await user.click(await screen.findByRole("option", { name: firstTenant.name }))
    expect(company).toHaveTextContent(firstTenant.name)
    expect(company).toHaveAttribute("aria-invalid", "false")
    expect(company).not.toHaveAttribute("aria-describedby")
    expect(form.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("平台新建表单只提供取消与保存，不显示暂存", async () => {
    const { dialog } = await openPlatformCreate()
    const form = within(dialog)
    expect(form.getByRole("button", { name: "取消" })).toBeEnabled()
    expect(form.getByRole("button", { name: "保存" })).toBeEnabled()
    expect(form.queryByRole("button", { name: "暂存" })).not.toBeInTheDocument()
  })

  it("公司侧新建表单仅保留有效操作，不能触发空暂存", async () => {
    const { dialog } = await openOwnerCreateDialog()
    const form = within(dialog)
    await waitFor(() => expect(form.getByRole("button", { name: "保存" })).toBeEnabled())
    expect(form.getByRole("button", { name: "取消" })).toBeEnabled()
    expect(form.queryByRole("button", { name: "暂存" })).not.toBeInTheDocument()
    expect(screen.getByRole("dialog", { name: "新增建设单位" })).toBe(dialog)
    expect(createCompanyParty).not.toHaveBeenCalled()
  })
})
