import { openActions } from "@/test/open-actions"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import type {
  BatchCloseResult,
  BatchDeleteResult,
  ChiefCandidate,
  CompanyProject,
  CompanyProjectList,
  ProjectStaffMember,
} from "@/lib/api/company-projects"

import { CompanyProjectsPage, type CompanyProjectsApi } from "./company-projects-page"

const PENDING_PROJECT: CompanyProject = {
  id: "11111111-1111-4111-8111-111111111111",
  code: "PRJ-20261129-AAAAAA",
  name: "演示项目-进行中（测试）",
  status: "in_progress",
  startDate: "2026-01-01",
  endDate: null,
  memberCount: 3,
  workerCount: 4,
  chiefSupervisor: { memberId: "22222222-2222-4222-8222-222222222222", displayName: "测试-总监甲（演示）" },
  hasSeal: false,
  canClose: true,
  canDelete: false,
}

const CLOSED_PROJECT: CompanyProject = {
  id: "33333333-3333-4333-8333-333333333333",
  code: "PRJ-20261129-BBBBBB",
  name: "演示项目-已结束（测试）",
  status: "closed",
  startDate: "2026-01-01",
  endDate: "2026-06-30",
  memberCount: 1,
  workerCount: 0,
  chiefSupervisor: null,
  hasSeal: false,
  canClose: false,
  canDelete: true,
}

function listResult(items: CompanyProject[]): ApiResult<CompanyProjectList> {
  return {
    ok: true,
    data: { items, total: items.length, page: 1, pageSize: 10 },
  }
}

const STAFF_PROF: ProjectStaffMember = {
  id: "44444444-4444-4444-8444-444444444444",
  tenantMemberId: "55555555-5555-4555-8555-555555555555",
  name: "测试-专监甲（演示）",
  position: "prof_supervisor",
  createdAt: "2026-01-01T00:00:00.000Z",
}

const STAFF_INSPECTOR: ProjectStaffMember = {
  id: "66666666-6666-4666-8666-666666666666",
  tenantMemberId: "77777777-7777-4777-8777-777777777777",
  name: "测试-监理员乙（演示）",
  position: "inspector",
  createdAt: "2026-01-02T00:00:00.000Z",
}

const CANDIDATE_A: ChiefCandidate = {
  id: "88888888-8888-4888-8888-888888888888",
  displayName: "测试-候选甲（演示）",
}

const CANDIDATE_B: ChiefCandidate = {
  id: "99999999-9999-4999-8999-999999999999",
  displayName: "测试-候选乙（演示）",
}

type CreateApiOptions = {
  candidates?: ChiefCandidate[]
  staff?: Record<string, ProjectStaffMember[]>
  sealBlob?: Blob
  /** 项目详情接口返回的使用费用（整数分）；未列出按 null。 */
  costs?: Record<string, number | null>
}

function createApi(
  items: CompanyProject[] = [PENDING_PROJECT, CLOSED_PROJECT],
  options: CreateApiOptions = {},
): CompanyProjectsApi {
  const mutatedProject = {
    id: PENDING_PROJECT.id,
    code: PENDING_PROJECT.code,
    name: PENDING_PROJECT.name,
    status: PENDING_PROJECT.status,
    startDate: PENDING_PROJECT.startDate,
    endDate: PENDING_PROJECT.endDate,
  }
  const candidates = options.candidates ?? []
  const memberCounts = new Map(items.map((item) => [item.id, item.memberCount]))
  const currentItems = (): CompanyProject[] =>
    items.map((item) => ({
      ...item,
      memberCount: memberCounts.get(item.id) ?? item.memberCount,
    }))
  const staffByProject = new Map<string, ProjectStaffMember[]>(
    Object.entries(options.staff ?? {}).map(([projectId, staff]) => [projectId, [...staff]]),
  )
  return {
    listCompanyProjects: vi.fn(
      async (): Promise<ApiResult<CompanyProjectList>> => listResult(currentItems()),
    ),
    listChiefCandidates: vi.fn(
      async (): Promise<ApiResult<{ members: ChiefCandidate[] }>> => ({
        ok: true,
        data: { members: candidates },
      }),
    ),
    getCompanyProject: vi.fn(
      async (
        projectId: string,
      ): ReturnType<CompanyProjectsApi["getCompanyProject"]> => {
        const project = items.find((item) => item.id === projectId) ?? PENDING_PROJECT
        return {
          ok: true,
          data: {
            ...project,
            memberCount: memberCounts.get(project.id) ?? project.memberCount,
            cost: options.costs?.[projectId] ?? null,
          },
        }
      },
    ),
    createCompanyProject: vi.fn(
      async (): ReturnType<CompanyProjectsApi["createCompanyProject"]> => ({
        ok: true,
        data: mutatedProject,
      }),
    ),
    updateCompanyProject: vi.fn(
      async (): ReturnType<CompanyProjectsApi["updateCompanyProject"]> => ({
        ok: true,
        data: mutatedProject,
      }),
    ),
    transitionCompanyProject: vi.fn(
      async (): ReturnType<CompanyProjectsApi["transitionCompanyProject"]> => ({
        ok: true,
        data: { project: PENDING_PROJECT, event: {} },
      }),
    ),
    batchCloseCompanyProjects: vi.fn(
      async (): Promise<ApiResult<{ results: BatchCloseResult[] }>> => ({
        ok: true,
        data: { results: [] },
      }),
    ),
    batchDeleteCompanyProjects: vi.fn(
      async (): Promise<ApiResult<{ results: BatchDeleteResult[] }>> => ({
        ok: true,
        data: { results: [] },
      }),
    ),
    deleteCompanyProject: vi.fn(
      async (): Promise<ApiResult<undefined>> => ({ ok: true, data: undefined }),
    ),
    getCompanyProjectSeal: vi.fn(
      async () => ({
        ok: true as const,
        data: {
          blob:
            options.sealBlob ??
            new Blob(["测试-电子章内容（测试）"], { type: "image/png" }),
        },
      }),
    ),
    uploadCompanyProjectSeal: vi.fn(
      async (projectId: string) => ({
        ok: true as const,
        data: { id: projectId, hasSeal: true },
      }),
    ),
    removeCompanyProjectSeal: vi.fn(
      async (projectId: string): Promise<ApiResult<{ id: string; hasSeal: boolean }>> => ({
        ok: true,
        data: { id: projectId, hasSeal: false },
      }),
    ),
    listProjectStaff: vi.fn(
      async (projectId: string): Promise<ApiResult<{ staff: ProjectStaffMember[] }>> => ({
        ok: true,
        data: { staff: [...(staffByProject.get(projectId) ?? [])] },
      }),
    ),
    addProjectStaffMember: vi.fn(
      async (
        projectId: string,
        input: { tenantMemberId: string; position: ProjectStaffMember["position"] },
      ): Promise<ApiResult<ProjectStaffMember>> => {
        const member: ProjectStaffMember = {
          id: `staff-${input.tenantMemberId}`,
          tenantMemberId: input.tenantMemberId,
          name:
            candidates.find((candidate) => candidate.id === input.tenantMemberId)?.displayName ??
            "测试-新成员（演示）",
          position: input.position,
          createdAt: "2026-01-03T00:00:00.000Z",
        }
        staffByProject.set(projectId, [...(staffByProject.get(projectId) ?? []), member])
        // 项目人数含总监与全部在职成员，按接口口径在添加后加一。
        memberCounts.set(projectId, (memberCounts.get(projectId) ?? 0) + 1)
        return { ok: true, data: member }
      },
    ),
    updateProjectStaffPosition: vi.fn(
      async (
        projectId: string,
        projectMemberId: string,
        input: { position: ProjectStaffMember["position"] },
      ): Promise<ApiResult<ProjectStaffMember>> => {
        const staff = staffByProject.get(projectId) ?? []
        const target = staff.find((member) => member.id === projectMemberId)
        if (target === undefined) {
          throw new Error("测试桩：找不到项目成员")
        }
        const updated: ProjectStaffMember = { ...target, position: input.position }
        staffByProject.set(
          projectId,
          staff.map((member) => (member.id === projectMemberId ? updated : member)),
        )
        return { ok: true, data: updated }
      },
    ),
    removeProjectStaffMember: vi.fn(
      async (projectId: string, projectMemberId: string): Promise<ApiResult<undefined>> => {
        const staff = staffByProject.get(projectId) ?? []
        staffByProject.set(
          projectId,
          staff.filter((member) => member.id !== projectMemberId),
        )
        // 移出后项目人数减一，仍由列表接口返回的 memberCount 展示。
        memberCounts.set(projectId, Math.max(0, (memberCounts.get(projectId) ?? 0) - 1))
        return { ok: true, data: undefined }
      },
    ),
  }
}

describe("公司项目管理页：双向权限", () => {
  it("切换器刷新后只在当前公司的数量或状态等信息变化时重查列表", async () => {
    const items = [PENDING_PROJECT, CLOSED_PROJECT]
    const api = createApi(items)
    const permissions = new Set(["company.project.view"])
    const page = () => {
      const projects = items.map(({ id, code, name, status }) => ({
        projectId: id, tenantId: "demo-tenant", code, name, status, via: "member", role: null, position: null,
      }))
      return (
        <CompanyProjectsPage
          canCreate={false}
          permissions={permissions}
          api={api}
          workspace={{ currentTenantId: "demo-tenant", projects }}
        />
      )
    }
    const view = render(page())
    expect(await screen.findByText(CLOSED_PROJECT.name)).toBeInTheDocument()
    view.rerender(page())
    expect(api.listCompanyProjects).toHaveBeenCalledTimes(1)
    items[0] = { ...PENDING_PROJECT, status: "closing" }
    view.rerender(page())
    expect(await screen.findByText("结束申请中")).toBeInTheDocument()
    items.pop()
    view.rerender(page())
    await waitFor(() => expect(screen.queryByText(CLOSED_PROJECT.name)).not.toBeInTheDocument())
    expect(api.listCompanyProjects).toHaveBeenCalledTimes(3)
  })

  it("不允许新建时，即使保留管理权限也不能从链接打开添加项目", async () => {
    const api = createApi()
    const originalUrl = window.location.href
    try {
      window.history.replaceState({}, "", "/company/projects?create=1")
      render(
        <CompanyProjectsPage
          canCreate={false}
          permissions={new Set(["company.project.view", "company.project.manage"])}
          api={api}
        />,
      )
      expect(await screen.findByText("演示项目-进行中（测试）")).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "添加项目" })).not.toBeInTheDocument()
      expect(screen.queryByRole("dialog", { name: "添加项目" })).not.toBeInTheDocument()
      expect(api.createCompanyProject).not.toHaveBeenCalled()
    } finally {
      window.history.replaceState({}, "", originalUrl)
    }
  })

  it("（测试）有 manage/delete 权限的主管理员：显示新建、编辑、状态操作；删除只出现在已结束行", async () => {
    const api = createApi()
    render(
      <CompanyProjectsPage
        canCreate
        permissions={new Set(["company.project.view", "company.project.manage", "company.project.delete"])}
        api={api}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    expect(screen.getByRole("button", { name: "添加项目" })).toBeInTheDocument()
    expect(
      screen.queryByText("施工人数待施工人员模块接入后显示实际人数。"),
    ).not.toBeInTheDocument()
    const inProgressRow = screen.getByText("演示项目-进行中（测试）").closest<HTMLElement>('[role="row"]')
    const closedRow = screen.getByText("演示项目-已结束（测试）").closest<HTMLElement>('[role="row"]')
    expect(inProgressRow).not.toBeNull()
    expect(closedRow).not.toBeNull()

    // 施工人数按接口返回值展示，不再固定为 0。
    expect(within(inProgressRow as HTMLElement).getByRole("cell", { name: "4" })).toBeInTheDocument()
    expect(within(closedRow as HTMLElement).getByRole("cell", { name: "0" })).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(within(inProgressRow as HTMLElement).getByRole("button", { name: "更多操作" }))
    expect(screen.getByRole("button", { name: "编辑" })).toBeInTheDocument()
    expect(await screen.findByRole("button", { name: "申请结束" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    await user.keyboard("{Escape}")

    await user.click(within(closedRow as HTMLElement).getByRole("button", { name: "更多操作" }))
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(await screen.findByRole("button", { name: "重新启动" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "删除" })).toBeInTheDocument()
    await user.keyboard("{Escape}")
  })

  it("无 manage/delete 权限：不显示新建、编辑、状态操作与删除，但列表仍可见", async () => {
    const api = createApi([
      { ...PENDING_PROJECT, canClose: false, canDelete: false },
      { ...CLOSED_PROJECT, canClose: false, canDelete: false },
    ])
    render(<CompanyProjectsPage canCreate={false} permissions={new Set(["company.project.view"])} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    expect(screen.queryByRole("button", { name: "添加项目" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "更多操作" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "申请结束" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "重新启动" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    // 无管理权限时弹窗不出现，也就没有使用费用输入，且不会请求详情回显费用。
    expect(screen.queryByLabelText(/使用费用/)).not.toBeInTheDocument()
    expect(api.getCompanyProject).not.toHaveBeenCalled()
  })

  it("（测试）非主管理员即使有 delete 权限也看不到行内删除，批量删除入口不出现", async () => {
    const api = createApi([
      { ...PENDING_PROJECT, canClose: true, canDelete: false },
      { ...CLOSED_PROJECT, canClose: false, canDelete: false },
    ])
    render(
      <CompanyProjectsPage
        canCreate
        permissions={new Set(["company.project.view", "company.project.manage", "company.project.delete"])}
        api={api}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText("演示项目-已结束（测试）")).toBeInTheDocument()
    })

    const closedRow = screen.getByText("演示项目-已结束（测试）").closest<HTMLElement>('[role="row"]')
    expect(closedRow).not.toBeNull()
    expect(openActions(within(closedRow as HTMLElement)).queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除项目" })).not.toBeInTheDocument()

    // 即使勾选已结束行，也没有可提交的批量删除入口，接口不会被调用。
    await userEvent
      .setup()
      .click(screen.getByRole("checkbox", { name: `选择 ${CLOSED_PROJECT.name}` }))
    expect(api.batchDeleteCompanyProjects).not.toHaveBeenCalled()
    expect(api.deleteCompanyProject).not.toHaveBeenCalled()
  })
})

describe("公司项目管理页：批量操作按行能力过滤", () => {
  const permissions = new Set([
    "company.project.view",
    "company.project.manage",
    "company.project.delete",
  ])

  it("勾选混合状态时，批量结束只提交 canClose 为 true 的 id，并写明处理/跳过条数", async () => {
    const user = userEvent.setup()
    const api = createApi()
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${PENDING_PROJECT.name}` }))
    await user.click(screen.getByRole("checkbox", { name: `选择 ${CLOSED_PROJECT.name}` }))
    await user.click(screen.getByRole("button", { name: "批量申请结束" }))

    const dialog = screen.getByRole("dialog", { name: "批量申请结束项目？" })
    expect(within(dialog).getByText(/将为 1 个项目申请结束，跳过 1 个不可结束项目/u)).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "确认申请" }))

    await waitFor(() => {
      expect(api.batchCloseCompanyProjects).toHaveBeenCalledWith([PENDING_PROJECT.id])
    })
    expect(api.batchCloseCompanyProjects).toHaveBeenCalledTimes(1)
  })

  it("可结束数为 0 时不发请求，并给出明确提示", async () => {
    const user = userEvent.setup()
    const api = createApi()
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-已结束（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${CLOSED_PROJECT.name}` }))
    const action = screen.getByRole("button", { name: "批量申请结束" })
    expect(action).toBeDisabled()
    await user.click(action)
    expect(screen.queryByRole("dialog", { name: "批量申请结束项目？" })).not.toBeInTheDocument()

    expect(
      await screen.findByText("所选项目中没有可结束的项目（仅进行中项目可结束），未提交请求。"),
    ).toBeInTheDocument()
    expect(api.batchCloseCompanyProjects).not.toHaveBeenCalled()
  })

  it("勾选混合状态时，批量删除只提交 canDelete 为 true 的 id", async () => {
    const user = userEvent.setup()
    const api = createApi()
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-已结束（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${PENDING_PROJECT.name}` }))
    await user.click(screen.getByRole("checkbox", { name: `选择 ${CLOSED_PROJECT.name}` }))
    await user.click(screen.getByRole("button", { name: "删除项目" }))

    const dialog = screen.getByRole("dialog", { name: "删除所选项目？" })
    expect(within(dialog).getByText(/将删除 1 个项目，跳过 1 个不可删除项目/u)).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(api.batchDeleteCompanyProjects).toHaveBeenCalledWith([CLOSED_PROJECT.id])
    })
    expect(api.batchDeleteCompanyProjects).toHaveBeenCalledTimes(1)
  })

  it("可删除数为 0 时不发请求，并给出明确提示", async () => {
    const user = userEvent.setup()
    const api = createApi()
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${PENDING_PROJECT.name}` }))
    const action = screen.getByRole("button", { name: "删除项目" })
    expect(action).toBeDisabled()
    await user.click(action)
    expect(screen.queryByRole("dialog", { name: "删除所选项目？" })).not.toBeInTheDocument()

    expect(
      await screen.findByText("所选项目中没有可删除的项目（仅已结束项目可删除），未提交请求。"),
    ).toBeInTheDocument()
    expect(api.batchDeleteCompanyProjects).not.toHaveBeenCalled()
  })
})

describe("公司项目管理页：新建表单校验", () => {
  it("名称必填与日期顺序都有中文提示，校验不通过不提交", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(
      <CompanyProjectsPage
        canCreate
        permissions={new Set(["company.project.view", "company.project.manage"])}
        api={api}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    expect((await within(dialog).findAllByText("请填写此项")).length).toBe(2)
    expect(api.createCompanyProject).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText(/项目名称/), {
      target: { value: "演示项目-新建（测试）" },
    })
    fireEvent.change(within(dialog).getByLabelText(/开始时间/), {
      target: { value: "2026-02-01" },
    })
    fireEvent.change(within(dialog).getByLabelText(/结束时间/), {
      target: { value: "2026-01-01" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(await within(dialog).findByText("结束时间不能早于开始时间")).toBeInTheDocument()
    expect(api.createCompanyProject).not.toHaveBeenCalled()
  })
})

describe("公司项目管理页：普通人员维护", () => {
  const permissions = new Set([
    "company.project.view",
    "company.project.manage",
    "company.project.delete",
  ])

  function renderStaffPage(api: CompanyProjectsApi) {
    const user = userEvent.setup()
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)
    return user
  }

  async function showStaffDialog(user: ReturnType<typeof userEvent.setup>, row: HTMLElement) {
    await user.click(openActions(within(row)).getByRole("button", { name: "普通人员" }))
    return screen.findByRole("dialog", { name: "普通人员维护" })
  }

  async function openStaffDialog(api: CompanyProjectsApi, project: CompanyProject) {
    const user = renderStaffPage(api)
    await waitFor(() => {
      expect(screen.getByText(project.name)).toBeInTheDocument()
    })
    const row = screen.getByText(project.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const dialog = await showStaffDialog(user, row as HTMLElement)
    await waitFor(() => {
      expect(api.listProjectStaff).toHaveBeenCalledWith(project.id)
    })
    return { user, dialog }
  }

  function staffApi() {
    return createApi([PENDING_PROJECT], {
      candidates: [CANDIDATE_A, CANDIDATE_B],
      staff: { [PENDING_PROJECT.id]: [STAFF_PROF, STAFF_INSPECTOR] },
    })
  }

  async function openProjectStaff(api: CompanyProjectsApi, project: CompanyProject) {
    const user = renderStaffPage(api)
    const row = (await screen.findByText(project.name)).closest<HTMLElement>('[role="row"]') as HTMLElement
    const dialog = await showStaffDialog(user, row)
    return { user, dialog }
  }

  it("有管理权限：普通人员按姓名和岗位中文名展示", async () => {
    const api = staffApi()
    const { dialog } = await openStaffDialog(api, PENDING_PROJECT)

    // 在册人员按姓名 + 岗位中文名展示。
    expect(within(dialog).getByText(STAFF_PROF.name)).toBeInTheDocument()
    expect(within(dialog).getByText(STAFF_INSPECTOR.name)).toBeInTheDocument()
    expect(within(dialog).getByText("专业监理工程师")).toBeInTheDocument()
    expect(within(dialog).getByText("监理员")).toBeInTheDocument()
  })

  it("有管理权限：添加普通人员提交正确请求体，添加后同一人不再出现在候选", async () => {
    const api = staffApi()
    const { user, dialog } = await openProjectStaff(api, PENDING_PROJECT)

    // 添加人员：选候选人与岗位后 POST 的 body 只含 tenantMemberId + position。
    await user.click(within(dialog).getByRole("combobox", { name: "待添加人员" }))
    await user.click(await screen.findByRole("option", { name: CANDIDATE_A.displayName }))
    await user.click(within(dialog).getByRole("combobox", { name: "岗位" }))
    await user.click(await screen.findByRole("option", { name: "安全监理工程师" }))
    await user.click(within(dialog).getByRole("button", { name: "添加人员" }))

    await waitFor(() => {
      expect(api.addProjectStaffMember).toHaveBeenCalledWith(PENDING_PROJECT.id, {
        tenantMemberId: CANDIDATE_A.id,
        position: "safety_supervisor",
      })
    })
    expect(api.addProjectStaffMember).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(within(dialog).getByText(CANDIDATE_A.displayName)).toBeInTheDocument()
    })

    // 添加后同一人从候选排除，其他候选人仍可选。
    await user.click(within(dialog).getByRole("combobox", { name: "待添加人员" }))
    await screen.findByRole("option", { name: CANDIDATE_B.displayName })
    expect(
      screen.queryByRole("option", { name: CANDIDATE_A.displayName }),
    ).not.toBeInTheDocument()
  })

  async function changeProfessionalToInspector(
    user: ReturnType<typeof userEvent.setup>,
    dialog: HTMLElement,
    api: CompanyProjectsApi,
  ) {
    const profRow = (await within(dialog).findByText(STAFF_PROF.name)).closest("li")
    expect(profRow).not.toBeNull()
    await user.click(
      within(profRow as HTMLElement).getByRole("combobox", {
        name: `${STAFF_PROF.name} 的岗位`,
      }),
    )
    await user.click(await screen.findByRole("option", { name: "监理员" }))
    await waitFor(() => {
      expect(api.updateProjectStaffPosition).toHaveBeenCalledWith(
        PENDING_PROJECT.id,
        STAFF_PROF.id,
        { position: "inspector" },
      )
    })
  }

  it("有管理权限：普通人员改岗只提交 position", async () => {
    const api = staffApi()
    const { user, dialog } = await openProjectStaff(api, PENDING_PROJECT)
    await changeProfessionalToInspector(user, dialog, api)
    expect(api.removeProjectStaffMember).not.toHaveBeenCalled()
  })

  it("有管理权限：确认移出普通人员后发出正确请求并移除名单项", async () => {
    const api = staffApi()
    const { user, dialog } = await openProjectStaff(api, PENDING_PROJECT)
    await changeProfessionalToInspector(user, dialog, api)

    // 移出：确认后 DELETE。
    const inspector = within(dialog).getByText(STAFF_INSPECTOR.name).closest("li")!
    await user.click(openActions(within(inspector)).getByRole("button", { name: `移出 ${STAFF_INSPECTOR.name}` }))
    const confirm = screen.getByRole("dialog", { name: "从本项目移出人员？" })
    await user.click(within(confirm).getByRole("button", { name: "确认移出" }))
    await waitFor(() => {
      expect(api.removeProjectStaffMember).toHaveBeenCalledWith(
        PENDING_PROJECT.id,
        STAFF_INSPECTOR.id,
      )
    })
    expect(api.removeProjectStaffMember).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(within(dialog).queryByText(STAFF_INSPECTOR.name)).not.toBeInTheDocument()
    })
  })

  it("同一岗位可以添加第二人，不限制岗位人数", async () => {
    const api = createApi([PENDING_PROJECT], {
      candidates: [CANDIDATE_A, CANDIDATE_B],
      staff: { [PENDING_PROJECT.id]: [STAFF_PROF] },
    })
    const { user, dialog } = await openStaffDialog(api, PENDING_PROJECT)

    await user.click(within(dialog).getByRole("combobox", { name: "待添加人员" }))
    await user.click(await screen.findByRole("option", { name: CANDIDATE_A.displayName }))
    await user.click(within(dialog).getByRole("combobox", { name: "岗位" }))
    await user.click(await screen.findByRole("option", { name: "专业监理工程师" }))
    await user.click(within(dialog).getByRole("button", { name: "添加人员" }))
    await waitFor(() => {
      expect(api.addProjectStaffMember).toHaveBeenCalledWith(PENDING_PROJECT.id, {
        tenantMemberId: CANDIDATE_A.id,
        position: "prof_supervisor",
      })
    })

    await user.click(within(dialog).getByRole("combobox", { name: "待添加人员" }))
    await user.click(await screen.findByRole("option", { name: CANDIDATE_B.displayName }))
    await user.click(within(dialog).getByRole("combobox", { name: "岗位" }))
    await user.click(await screen.findByRole("option", { name: "专业监理工程师" }))
    await user.click(within(dialog).getByRole("button", { name: "添加人员" }))

    await waitFor(() => {
      expect(api.addProjectStaffMember).toHaveBeenCalledTimes(2)
    })
    expect(api.addProjectStaffMember).toHaveBeenLastCalledWith(PENDING_PROJECT.id, {
      tenantMemberId: CANDIDATE_B.id,
      position: "prof_supervisor",
    })
    expect(within(dialog).getByText(STAFF_PROF.name)).toBeInTheDocument()
    expect(within(dialog).getByText(CANDIDATE_A.displayName)).toBeInTheDocument()
    expect(within(dialog).getByText(CANDIDATE_B.displayName)).toBeInTheDocument()
  })

  it("无 company.project.manage 权限：看不到普通人员入口，也不拉取 staff", async () => {
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate={false} permissions={new Set(["company.project.view"])} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })

    expect(screen.queryByRole("button", { name: "普通人员" })).not.toBeInTheDocument()
    expect(api.listProjectStaff).not.toHaveBeenCalled()
    expect(api.addProjectStaffMember).not.toHaveBeenCalled()
    expect(api.updateProjectStaffPosition).not.toHaveBeenCalled()
    expect(api.removeProjectStaffMember).not.toHaveBeenCalled()
  })

  it("已结束项目不提供普通人员入口，也不发出任何 staff 写请求", async () => {
    const api = createApi([CLOSED_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(CLOSED_PROJECT.name)).toBeInTheDocument()
    })
    const row = screen.getByText(CLOSED_PROJECT.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()

    expect(
      openActions(within(row as HTMLElement)).queryByRole("button", { name: "普通人员" }),
    ).not.toBeInTheDocument()
    expect(api.listProjectStaff).not.toHaveBeenCalled()
    expect(api.addProjectStaffMember).not.toHaveBeenCalled()
    expect(api.updateProjectStaffPosition).not.toHaveBeenCalled()
    expect(api.removeProjectStaffMember).not.toHaveBeenCalled()
  })

  function staffCountFixture() {
    // workerCount 取不同值，避免与人数断言混淆。
    const project: CompanyProject = { ...PENDING_PROJECT, workerCount: 8 }
    const api = createApi([project], {
      candidates: [CANDIDATE_A],
      staff: { [project.id]: [STAFF_PROF, STAFF_INSPECTOR] },
    })
    return { project, api }
  }

  async function addStaffForMemberCount(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
    await user.click(within(dialog).getByRole("combobox", { name: "待添加人员" }))
    await user.click(await screen.findByRole("option", { name: CANDIDATE_A.displayName }))
    await user.click(within(dialog).getByRole("combobox", { name: "岗位" }))
    await user.click(await screen.findByRole("option", { name: "专业监理工程师" }))
    await user.click(within(dialog).getByRole("button", { name: "添加人员" }))
  }

  function memberCountRow(project: CompanyProject) {
    return screen.getByText(project.name).closest<HTMLElement>('[role="row"]')
  }

  it("添加普通人员后，列表重新拉取，关闭弹窗显示增加后的 memberCount", async () => {
    const { project, api } = staffCountFixture()
    const { user, dialog } = await openStaffDialog(api, project)

    const row = memberCountRow(project)
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByRole("cell", { name: "3", hidden: true })).toBeInTheDocument()

    await addStaffForMemberCount(user, dialog)
    await waitFor(() => {
      expect(api.addProjectStaffMember).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(api.listCompanyProjects).toHaveBeenCalledTimes(2)
    })

    await user.click(within(dialog).getByRole("button", { name: "关闭" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "普通人员维护" })).not.toBeInTheDocument()
    })
    await waitFor(() => {
      const row = memberCountRow(project)
      expect(row).not.toBeNull()
      expect(within(row as HTMLElement).getByRole("cell", { name: "4" })).toBeInTheDocument()
    })
  })

  it("移出普通人员后，列表第三次拉取，关闭重开的弹窗显示减少后的 memberCount", async () => {
    const { project, api } = staffCountFixture()
    const { user, dialog } = await openProjectStaff(api, project)

    // 在同一次渲染中先添加一人，保留初次查询与添加后的回读。
    await addStaffForMemberCount(user, dialog)
    await waitFor(() => {
      expect(api.addProjectStaffMember).toHaveBeenCalledTimes(1)
      expect(api.listCompanyProjects).toHaveBeenCalledTimes(2)
    })
    await user.click(within(dialog).getByRole("button", { name: "关闭" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "普通人员维护" })).not.toBeInTheDocument()
    })
    const row = await waitFor(() => {
      const currentRow = memberCountRow(project)
      expect(currentRow).not.toBeNull()
      expect(within(currentRow as HTMLElement).getByRole("cell", { name: "4" })).toBeInTheDocument()
      return currentRow as HTMLElement
    })
    await user.click(openActions(within(row)).getByRole("button", { name: "普通人员" }))
    const reopened = await screen.findByRole("dialog", { name: "普通人员维护" })
    await waitFor(() => {
      expect(within(reopened).getByText(STAFF_INSPECTOR.name)).toBeInTheDocument()
    })
    const inspector = within(reopened).getByText(STAFF_INSPECTOR.name).closest("li")!
    await user.click(openActions(within(inspector)).getByRole("button", { name: `移出 ${STAFF_INSPECTOR.name}` }))
    const confirm = screen.getByRole("dialog", { name: "从本项目移出人员？" })
    await user.click(within(confirm).getByRole("button", { name: "确认移出" }))
    await waitFor(() => {
      expect(api.removeProjectStaffMember).toHaveBeenCalledWith(project.id, STAFF_INSPECTOR.id)
    })
    await waitFor(() => {
      expect(api.listCompanyProjects).toHaveBeenCalledTimes(3)
    })

    await user.click(within(reopened).getByRole("button", { name: "关闭" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "普通人员维护" })).not.toBeInTheDocument()
    })
    await waitFor(() => {
      const row = memberCountRow(project)
      expect(row).not.toBeNull()
      expect(within(row as HTMLElement).getByRole("cell", { name: "3", hidden: true })).toBeInTheDocument()
    })
  })

  it("现任总监不出现在待添加人员下拉，也不会被当作普通人员提交", async () => {
    const chiefCandidate: ChiefCandidate = {
      id: "22222222-2222-4222-8222-222222222222",
      displayName: "测试-总监甲（演示）",
    }
    const api = createApi([PENDING_PROJECT], {
      candidates: [chiefCandidate, CANDIDATE_A],
      staff: { [PENDING_PROJECT.id]: [STAFF_PROF] },
    })
    const { user, dialog } = await openStaffDialog(api, PENDING_PROJECT)

    await user.click(within(dialog).getByRole("combobox", { name: "待添加人员" }))
    expect(await screen.findByRole("option", { name: CANDIDATE_A.displayName })).toBeInTheDocument()
    expect(
      screen.queryByRole("option", { name: chiefCandidate.displayName }),
    ).not.toBeInTheDocument()
    await user.keyboard("{Escape}")

    expect(api.addProjectStaffMember).not.toHaveBeenCalled()
  })

  it("名单较长时内容区可纵向滚动，添加人员与关闭区域仍可到达", async () => {
    const manyStaff: ProjectStaffMember[] = Array.from({ length: 30 }, (_, index) => ({
      id: `staff-long-${index}`,
      tenantMemberId: `member-long-${index}`,
      name: `测试-长名单${index}（演示）`,
      position: index % 2 === 0 ? "prof_supervisor" : "inspector",
      createdAt: "2026-01-04T00:00:00.000Z",
    }))
    const api = createApi([PENDING_PROJECT], {
      staff: { [PENDING_PROJECT.id]: manyStaff },
    })
    const { dialog } = await openStaffDialog(api, PENDING_PROJECT)

    const scroll = within(dialog).getByTestId("project-staff-scroll")
    expect(scroll).toHaveClass("max-h-[min(60vh,28rem)]")
    expect(scroll).toHaveClass("overflow-y-auto")
    expect(within(dialog).getByText("添加人员", { selector: "legend" })).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "添加人员" })).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "关闭" })).toBeInTheDocument()
  })

  it("新建项目保存前没有 projectId，不调用任何 staff 接口", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT], { candidates: [CANDIDATE_A] })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })

    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    await user.click(within(dialog).getByRole("button", { name: "添加人员" }))
    await user.click(within(dialog).getByRole("combobox", { name: "普通人员 1" }))
    await user.click(await screen.findByRole("option", { name: CANDIDATE_A.displayName }))
    await user.click(within(dialog).getByRole("combobox", { name: "岗位 1" }))
    await user.click(await screen.findByRole("option", { name: "安全监理工程师" }))

    fireEvent.change(within(dialog).getByLabelText(/项目名称/), {
      target: { value: "演示项目-新建普通人员（测试）" },
    })
    fireEvent.change(within(dialog).getByLabelText(/开始时间/), {
      target: { value: "2026-02-01" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    })
    expect(api.createCompanyProject).toHaveBeenCalledWith(expect.objectContaining({
      staff: [{ tenantMemberId: CANDIDATE_A.id, position: "safety_supervisor" }],
    }))
    expect(api.listProjectStaff).not.toHaveBeenCalled()
    expect(api.addProjectStaffMember).not.toHaveBeenCalled()
    expect(api.updateProjectStaffPosition).not.toHaveBeenCalled()
    expect(api.removeProjectStaffMember).not.toHaveBeenCalled()
  })
})

/** jsdom 没有实现 object URL，用例里用递增的假地址验证预览与释放。 */
function stubObjectUrls() {
  let sequence = 0
  const createObjectURL = vi.fn(() => `blob:测试电子章-${++sequence}`)
  const revokeObjectURL = vi.fn()
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL })
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL })
  return { createObjectURL, revokeObjectURL }
}

/** 手动控制何时完成的上传 Promise，用于验证上传期间的重复保存。 */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function fillRequiredProjectFields(dialog: HTMLElement, name: string): void {
  fireEvent.change(within(dialog).getByLabelText(/项目名称/), { target: { value: name } })
  fireEvent.change(within(dialog).getByLabelText(/开始时间/), { target: { value: "2026-02-01" } })
}

function chooseSealFile(dialog: HTMLElement, file: File): void {
  fireEvent.change(within(dialog).getByLabelText("选择电子章文件"), {
    target: { files: [file] },
  })
}

describe("公司项目管理页：使用费用", () => {
  const permissions = new Set([
    "company.project.view",
    "company.project.manage",
    "company.project.delete",
  ])

  it("新建按元录入：0.29 提交 29 分，1234.5 提交 123450 分", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })

    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const firstDialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(firstDialog, "演示项目-费用二十九（测试）")
    fireEvent.change(within(firstDialog).getByLabelText(/使用费用/), {
      target: { value: "0.29" },
    })
    await user.click(within(firstDialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    })
    expect(api.createCompanyProject).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ cost: 29 }),
    )

    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const secondDialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(secondDialog, "演示项目-费用千位（测试）")
    fireEvent.change(within(secondDialog).getByLabelText(/使用费用/), {
      target: { value: "1234.5" },
    })
    await user.click(within(secondDialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.createCompanyProject).toHaveBeenCalledTimes(2)
    })
    expect(api.createCompanyProject).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cost: 123450 }),
    )
  })

  it("新建不填费用：请求不带 cost", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "演示项目-费用留空（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    })
    const payload = vi.mocked(api.createCompanyProject).mock.calls[0]?.[0]
    expect(payload).not.toHaveProperty("cost")
  })

  it("超过 2 位小数、负数、非数字：行内报错且不提交", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "演示项目-费用非法（测试）")
    const costInput = within(dialog).getByLabelText(/使用费用/)

    const cases: ReadonlyArray<readonly [string, string]> = [
      ["1.234", "使用费用应为数字，最多 2 位小数"],
      ["-1", "使用费用不能为负数"],
      ["abc", "使用费用应为数字，最多 2 位小数"],
    ]
    for (const [value, message] of cases) {
      fireEvent.change(costInput, { target: { value } })
      await user.click(within(dialog).getByRole("button", { name: "保存" }))
      expect(await within(dialog).findByText(message)).toBeInTheDocument()
      expect(costInput).toHaveAttribute("aria-invalid", "true")
      expect(api.createCompanyProject).not.toHaveBeenCalled()
    }
  })

  it("编辑回显 123450 分为 1234.5；未改费用时 PATCH 不带 cost", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT], {
      costs: { [PENDING_PROJECT.id]: 123450 },
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    const row = screen.getByText(PENDING_PROJECT.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByLabelText(/使用费用/)).toHaveValue("1234.5")
    })

    fireEvent.change(within(dialog).getByLabelText(/项目名称/), {
      target: { value: "演示项目-只改名保留费用（测试）" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.updateCompanyProject).toHaveBeenCalledTimes(1)
    })
    const patch = vi.mocked(api.updateCompanyProject).mock.calls[0]?.[1]
    expect(patch).toEqual({ name: "演示项目-只改名保留费用（测试）" })
  })

  it("编辑改费用提交整数分；清空费用时 PATCH 显式传 null", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT], {
      costs: { [PENDING_PROJECT.id]: 29 },
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    const row = screen.getByText(PENDING_PROJECT.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByLabelText(/使用费用/)).toHaveValue("0.29")
    })
    fireEvent.change(within(dialog).getByLabelText(/使用费用/), {
      target: { value: "1234.5" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.updateCompanyProject).toHaveBeenCalledTimes(1)
    })
    expect(api.updateCompanyProject).toHaveBeenNthCalledWith(
      1,
      PENDING_PROJECT.id,
      { cost: 123450 },
    )

    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const reopened = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(reopened).getByLabelText(/使用费用/)).toHaveValue("0.29")
    })
    fireEvent.change(within(reopened).getByLabelText(/使用费用/), {
      target: { value: "" },
    })
    await user.click(within(reopened).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.updateCompanyProject).toHaveBeenCalledTimes(2)
    })
    expect(api.updateCompanyProject).toHaveBeenNthCalledWith(
      2,
      PENDING_PROJECT.id,
      { cost: null },
    )
  })
})

describe("公司项目管理页：单条操作确认与空态文案", () => {
  const permissions = new Set([
    "company.project.view",
    "company.project.manage",
    "company.project.delete",
  ])

  it("单条删除：取消不提交，确认后才调用并提示「删除成功」", async () => {
    const user = userEvent.setup()
    const api = createApi()
    const refreshProjects = vi.fn(async () => {})
    const workspace = { currentTenantId: "demo-tenant", projects: [], refreshProjects }
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} workspace={workspace} />)

    const row = (await screen.findByText(CLOSED_PROJECT.name)).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const deleteButton = () => openActions(within(row as HTMLElement)).getByRole("button", { name: "删除" })
    await user.click(deleteButton())

    const confirm = await screen.findByRole("dialog", {
      name: "确定要删除此项目吗？删除后不可恢复",
    })
    expect(within(confirm).getByText(`项目「${CLOSED_PROJECT.name}」将从列表中删除。`)).toBeInTheDocument()
    await user.click(within(confirm).getByRole("button", { name: "取消" }))
    expect(api.deleteCompanyProject).not.toHaveBeenCalled()
    expect(refreshProjects).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "确定要删除此项目吗？删除后不可恢复" }),
      ).not.toBeInTheDocument()
    })

    await user.click(deleteButton())
    const reopened = await screen.findByRole("dialog", {
      name: "确定要删除此项目吗？删除后不可恢复",
    })
    await user.click(within(reopened).getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(api.deleteCompanyProject).toHaveBeenCalledWith(CLOSED_PROJECT.id)
    })
    expect(await screen.findByText("删除成功")).toBeInTheDocument()
    expect(refreshProjects).toHaveBeenCalledTimes(1)
  })

  it("列表为空时标题为「暂无数据」，补充说明保留", async () => {
    render(<CompanyProjectsPage canCreate permissions={permissions} api={createApi([])} />)

    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(
      screen.getByText("当前筛选条件下没有项目，可调整筛选或新建项目。"),
    ).toBeInTheDocument()
  })
})

describe("公司项目管理页：项目电子章", () => {
  const permissions = new Set([
    "company.project.view",
    "company.project.manage",
    "company.project.delete",
  ])

  it("新建项目选章后确认：先创建项目，再用返回的项目 id 上传电子章", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    const file = new File(["测试-电子章（测试）"], "电子章（测试）.png", { type: "image/png" })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "演示项目-新建带章（测试）")
    chooseSealFile(dialog, file)
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledWith(PENDING_PROJECT.id, file)
    })
    expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.createCompanyProject).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(api.uploadCompanyProjectSeal).mock.invocationCallOrder[0] ?? 0,
    )
  })

  it("新建项目未选章：不发送任何电子章请求", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "演示项目-新建无章（测试）")
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    })
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()
    expect(api.getCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("打开新建弹窗会清空上一次选择的电子章", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const firstDialog = screen.getByRole("dialog", { name: "添加项目" })
    chooseSealFile(
      firstDialog,
      new File(["测试-第一次选择（测试）"], "第一次（测试）.png", { type: "image/png" }),
    )
    await waitFor(() => {
      expect(within(firstDialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    await user.click(within(firstDialog).getByRole("button", { name: "取消" }))
    const discard = await screen.findByRole("dialog", { name: "放弃未保存的修改？" })
    await user.click(within(discard).getByRole("button", { name: "放弃修改" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "添加项目" })).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const reopened = screen.getByRole("dialog", { name: "添加项目" })
    expect(within(reopened).queryByAltText("电子章预览")).not.toBeInTheDocument()
    fillRequiredProjectFields(reopened, "演示项目-重开无章（测试）")
    await user.click(within(reopened).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    })
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("项目已创建但电子章上传失败：保留项目并明确提示电子章未保存", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    vi.mocked(api.uploadCompanyProjectSeal).mockResolvedValueOnce({
      ok: false,
      error: { message: "存储不可用（测试）" },
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "演示项目-创建后上传失败（测试）")
    chooseSealFile(
      dialog,
      new File(["测试-上传失败（测试）"], "上传失败（测试）.png", { type: "image/png" }),
    )
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    expect(
      await screen.findByText(/项目已创建，电子章未保存：存储不可用（测试）/u),
    ).toBeInTheDocument()
    expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    expect(api.deleteCompanyProject).not.toHaveBeenCalled()
  })

  it("编辑已有电子章：回显、预览、再选一张即替换，只改章时不 PATCH 项目", async () => {
    stubObjectUrls()
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null)
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal], {
      sealBlob: new Blob(["测试-已有电子章（测试）"], { type: "image/png" }),
    })
    const firstFile = new File(["测试-替换一（测试）"], "替换一（测试）.png", { type: "image/png" })
    const secondFile = new File(["测试-替换二（测试）"], "替换二（测试）.png", { type: "image/png" })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    expect(api.getCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id)

    await user.click(openActions(within(dialog)).getByRole("button", { name: "预览电子章" }))
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining("blob:测试电子章"),
      "_blank",
      "noopener,noreferrer",
    )

    chooseSealFile(dialog, firstFile)
    chooseSealFile(dialog, secondFile)
    await waitFor(() => {
      expect(within(dialog).getByText(secondFile.name)).toBeInTheDocument()
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id, secondFile)
    })
    // 项目资料全未改动，只换章：不得发 PATCH，避免用弹窗旧值覆盖别人已保存的总监。
    expect(api.updateCompanyProject).not.toHaveBeenCalled()
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()
    openSpy.mockRestore()
  })

  it("编辑已有电子章：点删除后保存才发 DELETE，且不再上传", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    await user.click(openActions(within(dialog)).getByRole("button", { name: "删除电子章" }))
    expect(within(dialog).queryByAltText("电子章预览")).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.removeCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id)
    })
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("编辑已有电子章：先选替换再点删除，保存时只发 DELETE 不再上传", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    chooseSealFile(
      dialog,
      new File(["测试-先替换再删除（测试）"], "先替换再删除（测试）.png", { type: "image/png" }),
    )
    await waitFor(() => {
      expect(within(dialog).getByText("先替换再删除（测试）.png")).toBeInTheDocument()
    })
    await user.click(openActions(within(dialog)).getByRole("button", { name: "删除电子章" }))
    expect(within(dialog).queryByAltText("电子章预览")).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.removeCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id)
    })
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("只读权限看不到电子章写控件", async () => {
    const api = createApi([{ ...PENDING_PROJECT, hasSeal: true }])
    render(<CompanyProjectsPage canCreate={false} permissions={new Set(["company.project.view"])} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    expect(screen.queryByText("上传电子章")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
  })

  it("编辑其它字段不触发电子章读写请求，且 PATCH 只带改过的名称", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    const row = screen.getByText(PENDING_PROJECT.name).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    fireEvent.change(within(dialog).getByLabelText(/项目名称/), {
      target: { value: "演示项目-仅改名（测试）" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.updateCompanyProject).toHaveBeenCalledTimes(1)
    })
    expect(api.updateCompanyProject).toHaveBeenCalledWith(PENDING_PROJECT.id, {
      name: "演示项目-仅改名（测试）",
    })
    expect(api.getCompanyProjectSeal).not.toHaveBeenCalled()
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("编辑无总监项目只换章：不发 PATCH，避免用打开时的旧值清空别人已保存的总监", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithoutChief: CompanyProject = {
      ...PENDING_PROJECT,
      name: "演示项目-无总监（测试）",
      chiefSupervisor: null,
    }
    const api = createApi([projectWithoutChief])
    const file = new File(["测试-只换章（测试）"], "只换章（测试）.png", { type: "image/png" })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithoutChief.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithoutChief.name).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    chooseSealFile(dialog, file)
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledWith(projectWithoutChief.id, file)
    })
    // 甲没有动项目资料，不能把弹窗里的旧初值（总监为空）发给 PATCH。
    expect(api.updateCompanyProject).not.toHaveBeenCalled()
  })

  it("编辑时明确把总监改成暂不指定：PATCH 才带 chiefMemberId: null", async () => {
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    const row = screen.getByText(PENDING_PROJECT.name).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })

    await user.click(within(dialog).getByRole("combobox", { name: /负责人/ }))
    await user.click(await screen.findByRole("option", { name: "暂不指定" }))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.updateCompanyProject).toHaveBeenCalledWith(PENDING_PROJECT.id, {
        chiefMemberId: null,
      })
    })
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("选择 HTML 待上传文件：仍可保存上传，但不创建同源 blob，也不打开预览", async () => {
    const { createObjectURL } = stubObjectUrls()
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null)
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    const file = new File(["<script>alert('测试')</script>"], "页面（测试）.html", {
      type: "text/html",
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "演示项目-非位图章（测试）")
    chooseSealFile(dialog, file)

    expect(within(dialog).getByText(file.name)).toBeInTheDocument()
    expect(within(dialog).queryByAltText("电子章预览")).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole("button", { name: "预览电子章" }),
    ).not.toBeInTheDocument()
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledWith(PENDING_PROJECT.id, file)
    })
    openSpy.mockRestore()
  })

  it("已保存的非位图回显：不创建 blob 预览，也不 window.open 同源文档", async () => {
    const { createObjectURL } = stubObjectUrls()
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null)
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal], {
      sealBlob: new Blob(["测试-非位图内容（测试）"], { type: "application/octet-stream" }),
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(api.getCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id)
    })

    expect(within(dialog).queryByAltText("电子章预览")).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole("button", { name: "预览电子章" }),
    ).not.toBeInTheDocument()
    expect(within(dialog).getByText(/不是可内联预览的图片格式/u)).toBeInTheDocument()
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()
    openSpy.mockRestore()
  })

  it("只读成员可预览在册项目电子章，没有上传/编辑入口；无章行不显示预览入口", async () => {
    const { createObjectURL } = stubObjectUrls()
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null)
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const projectWithoutSeal: CompanyProject = {
      ...CLOSED_PROJECT,
      hasSeal: false,
      canDelete: false,
    }
    const api = createApi([projectWithSeal, projectWithoutSeal], {
      sealBlob: new Blob(["测试-只读预览（测试）"], { type: "image/png" }),
    })
    render(<CompanyProjectsPage canCreate={false} permissions={new Set(["company.project.view"])} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const sealRow = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    const noSealRow = screen.getByText(projectWithoutSeal.name).closest<HTMLElement>('[role="row"]')
    expect(sealRow).not.toBeNull()
    expect(noSealRow).not.toBeNull()

    expect(
      within(noSealRow as HTMLElement).queryByRole("button", { name: "预览电子章" }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "添加项目" })).not.toBeInTheDocument()

    await user.click(
      within(sealRow as HTMLElement).getByRole("button", { name: "预览电子章" }),
    )
    await waitFor(() => {
      expect(api.getCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id)
    })
    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(openSpy).toHaveBeenCalledWith(
        expect.stringContaining("blob:测试电子章"),
        "_blank",
        "noopener,noreferrer",
      )
    })
    openSpy.mockRestore()
  })

  it("已结束项目仍可预览已有电子章，但行内没有编辑入口", async () => {
    const { createObjectURL } = stubObjectUrls()
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null)
    const user = userEvent.setup()
    const closedWithSeal: CompanyProject = { ...CLOSED_PROJECT, hasSeal: true }
    const api = createApi([closedWithSeal], {
      sealBlob: new Blob(["测试-已结束项目章（测试）"], { type: "image/png" }),
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(closedWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(closedWithSeal.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const actions = openActions(within(row as HTMLElement))
    expect(actions.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    await user.click(actions.getByRole("button", { name: "预览电子章" }))
    await waitFor(() => {
      expect(api.getCompanyProjectSeal).toHaveBeenCalledWith(closedWithSeal.id)
    })
    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(openSpy).toHaveBeenCalledWith(
        expect.stringContaining("blob:测试电子章"),
        "_blank",
        "noopener,noreferrer",
      )
    })
    openSpy.mockRestore()
  })

  it("新建项目章上传未完成时连续触发表单保存：创建与上传各只调用一次", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    const upload = deferred<Awaited<ReturnType<CompanyProjectsApi["uploadCompanyProjectSeal"]>>>()
    vi.mocked(api.uploadCompanyProjectSeal).mockReturnValueOnce(upload.promise)
    const file = new File(["测试-上传中（测试）"], "上传中（测试）.png", { type: "image/png" })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "演示项目-上传中防重（测试）")
    chooseSealFile(dialog, file)

    const saveButton = within(dialog).getByRole("button", { name: "保存" })
    // 第一次进入保存后上传尚未结束，弹窗仍打开；同一帧再触发一次保存。
    await act(async () => {
      fireEvent.click(saveButton)
      fireEvent.click(saveButton)
    })

    await waitFor(() => {
      expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    })
    // 项目 + 电子章流程结束前，保存按钮保持 disabled。
    expect(saveButton).toBeDisabled()

    await act(async () => {
      upload.resolve({ ok: true, data: { id: PENDING_PROJECT.id, hasSeal: true } })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "添加项目" })).not.toBeInTheDocument()
    })
    expect(api.createCompanyProject).toHaveBeenCalledTimes(1)
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
  })

  it("编辑项目章上传未完成时连续触发表单保存：PATCH 与上传各只调用一次", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    const upload = deferred<Awaited<ReturnType<CompanyProjectsApi["uploadCompanyProjectSeal"]>>>()
    vi.mocked(api.uploadCompanyProjectSeal).mockReturnValueOnce(upload.promise)
    const file = new File(["测试-编辑上传中（测试）"], "编辑上传中（测试）.png", {
      type: "image/png",
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    fireEvent.change(within(dialog).getByLabelText(/项目名称/), {
      target: { value: "演示项目-编辑上传中防重（测试）" },
    })
    chooseSealFile(dialog, file)

    const saveButton = within(dialog).getByRole("button", { name: "保存" })
    await act(async () => {
      fireEvent.click(saveButton)
      fireEvent.click(saveButton)
    })

    await waitFor(() => {
      expect(api.updateCompanyProject).toHaveBeenCalledTimes(1)
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    })
    expect(api.updateCompanyProject).toHaveBeenCalledWith(projectWithSeal.id, {
      name: "演示项目-编辑上传中防重（测试）",
    })
    expect(saveButton).toBeDisabled()

    await act(async () => {
      upload.resolve({ ok: true, data: { id: projectWithSeal.id, hasSeal: true } })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑项目" })).not.toBeInTheDocument()
    })
    expect(api.updateCompanyProject).toHaveBeenCalledTimes(1)
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
  })

  it("编辑已有章替换上传未完成时按 Esc：不弹出放弃确认，上传完成前弹窗不关闭", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    const upload = deferred<Awaited<ReturnType<CompanyProjectsApi["uploadCompanyProjectSeal"]>>>()
    vi.mocked(api.uploadCompanyProjectSeal).mockReturnValueOnce(upload.promise)
    const file = new File(["测试-替换上传中（测试）"], "替换上传中（测试）.png", {
      type: "image/png",
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    chooseSealFile(dialog, file)

    const saveButton = within(dialog).getByRole("button", { name: "保存" })
    await user.click(saveButton)
    await waitFor(() => {
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    })
    // saving 已生效：保存按钮 disabled，此时按 Esc 与点取消都不得放弃关闭。
    expect(saveButton).toBeDisabled()
    const cancelButton = within(dialog).getByRole("button", { name: "取消" })
    cancelButton.focus()
    await user.keyboard("{Escape}")
    fireEvent.click(cancelButton)

    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument()
    expect(screen.getByRole("dialog", { name: "编辑项目" })).toBeInTheDocument()
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()

    await act(async () => {
      upload.resolve({ ok: true, data: { id: projectWithSeal.id, hasSeal: true } })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑项目" })).not.toBeInTheDocument()
    })
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id, file)
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
  })

  it("编辑已有章删除 DELETE 未完成时按 Esc：不弹出放弃确认，删除完成前弹窗不关闭", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    const remove = deferred<Awaited<ReturnType<CompanyProjectsApi["removeCompanyProjectSeal"]>>>()
    vi.mocked(api.removeCompanyProjectSeal).mockReturnValueOnce(remove.promise)
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    await user.click(openActions(within(dialog)).getByRole("button", { name: "删除电子章" }))

    const saveButton = within(dialog).getByRole("button", { name: "保存" })
    await user.click(saveButton)
    await waitFor(() => {
      expect(api.removeCompanyProjectSeal).toHaveBeenCalledTimes(1)
    })
    expect(saveButton).toBeDisabled()
    const cancelButton = within(dialog).getByRole("button", { name: "取消" })
    cancelButton.focus()
    await user.keyboard("{Escape}")
    fireEvent.click(cancelButton)

    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument()
    expect(screen.getByRole("dialog", { name: "编辑项目" })).toBeInTheDocument()
    expect(api.removeCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()

    await act(async () => {
      remove.resolve({ ok: true, data: { id: projectWithSeal.id, hasSeal: false } })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑项目" })).not.toBeInTheDocument()
    })
    expect(await screen.findByText("项目已更新，电子章已删除")).toBeInTheDocument()
    expect(api.removeCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("仅选择替换文件未保存时按 Esc 仍弹出放弃确认，确认后关闭且不发上传或删除", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    const file = new File(["测试-仅选择未保存（测试）"], "仅选择未保存（测试）.png", {
      type: "image/png",
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    chooseSealFile(dialog, file)

    within(dialog).getByLabelText(/项目名称/).focus()
    await user.keyboard("{Escape}")
    const discard = await screen.findByRole("dialog", { name: "放弃未保存的修改？" })
    expect(screen.getByText("编辑项目")).toBeInTheDocument()

    await user.click(within(discard).getByRole("button", { name: "放弃修改" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑项目" })).not.toBeInTheDocument()
    })
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("新建项目上传未完成时不能更换或删除电子章：仍只按点保存时的甲上传一次", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const api = createApi([PENDING_PROJECT])
    const upload = deferred<Awaited<ReturnType<CompanyProjectsApi["uploadCompanyProjectSeal"]>>>()
    vi.mocked(api.uploadCompanyProjectSeal).mockReturnValueOnce(upload.promise)
    const firstFile = new File(["（测试）章甲"], "（测试）章甲.png", { type: "image/png" })
    const secondFile = new File(["（测试）章乙"], "（测试）章乙.png", { type: "image/png" })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(PENDING_PROJECT.name)).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "添加项目" }))
    const dialog = screen.getByRole("dialog", { name: "添加项目" })
    fillRequiredProjectFields(dialog, "（测试）上传中键盘锁定")
    chooseSealFile(dialog, firstFile)
    await waitFor(() => {
      expect(within(dialog).getByText(firstFile.name)).toBeInTheDocument()
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    })
    // 保存期间项目字段与电子章控件必须真的禁用，而不只是 pointer-events-none。
    expect(within(dialog).getByLabelText(/项目名称/)).toBeDisabled()
    expect(within(dialog).getByLabelText("选择电子章文件")).toBeDisabled()
    expect(within(dialog).getByRole("button", { name: "上传电子章" })).toBeDisabled()
    const actions = openActions(within(dialog))
    const replaceButton = actions.getByRole("button", { name: "更换" })
    expect(replaceButton).toBeDisabled()
    expect(actions.getByRole("button", { name: "删除电子章" })).toBeDisabled()
    expect(actions.getByRole("button", { name: "预览电子章" })).toBeDisabled()

    // 即使文件选择结果在禁用后才到达，也不能把界面改成乙。
    chooseSealFile(dialog, secondFile)
    fireEvent.click(actions.getByRole("button", { name: "删除电子章" }))

    expect(within(dialog).getByText(firstFile.name)).toBeInTheDocument()
    expect(within(dialog).queryByText(secondFile.name)).not.toBeInTheDocument()
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledWith(PENDING_PROJECT.id, firstFile)
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()

    await act(async () => {
      upload.resolve({ ok: true, data: { id: PENDING_PROJECT.id, hasSeal: true } })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "添加项目" })).not.toBeInTheDocument()
    })
    expect(await screen.findByText("项目已创建，电子章已保存")).toBeInTheDocument()
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()
  })

  it("编辑替换上传未完成时不能改项目字段、换章或删除：仍只上传甲一次", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    const upload = deferred<Awaited<ReturnType<CompanyProjectsApi["uploadCompanyProjectSeal"]>>>()
    vi.mocked(api.uploadCompanyProjectSeal).mockReturnValueOnce(upload.promise)
    const firstFile = new File(["（测试）替换甲"], "（测试）替换甲.png", { type: "image/png" })
    const secondFile = new File(["（测试）替换乙"], "（测试）替换乙.png", {
      type: "image/png",
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    chooseSealFile(dialog, firstFile)
    const previewSrc = within(dialog).getByAltText("电子章预览").getAttribute("src")
    const nameInput = within(dialog).getByLabelText(/项目名称/)
    const actions = openActions(within(dialog))
    const removeButton = actions.getByRole("button", { name: "删除电子章" })
    const replaceButton = actions.getByRole("button", { name: "更换" })
    const fileInput = within(dialog).getByLabelText("选择电子章文件")
    expect(replaceButton).toBeEnabled()
    expect(removeButton).toBeEnabled()
    expect(fileInput).toBeEnabled()

    // 在禁用状态渲染前，同一批触发的修改也要被同步拦下。
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
      fireEvent.click(removeButton)
      fireEvent.change(nameInput, { target: { value: "（测试）保存中改名" } })
    })

    await waitFor(() => {
      expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    })
    expect(nameInput).toHaveValue(projectWithSeal.name)
    expect(nameInput).toBeDisabled()
    expect(within(dialog).getByLabelText(/开始时间/)).toBeDisabled()
    expect(within(dialog).getByLabelText("结束时间")).toBeDisabled()
    const chiefSelect = within(dialog).getByRole("combobox", { name: "负责人（总监）" })
    expect(chiefSelect).toBeDisabled()
    expect(chiefSelect).toHaveTextContent("测试-总监甲（演示）")
    expect(replaceButton).toBeDisabled()
    expect(removeButton).toBeDisabled()
    expect(fileInput).toBeDisabled()

    chooseSealFile(dialog, secondFile)

    expect(within(dialog).getByText(firstFile.name)).toBeInTheDocument()
    expect(within(dialog).queryByText(secondFile.name)).not.toBeInTheDocument()
    expect(within(dialog).getByAltText("电子章预览")).toHaveAttribute("src", previewSrc)
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id, firstFile)
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()

    await act(async () => {
      upload.resolve({ ok: true, data: { id: projectWithSeal.id, hasSeal: true } })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑项目" })).not.toBeInTheDocument()
    })
    expect(await screen.findByText("项目已更新，电子章已保存")).toBeInTheDocument()
    expect(api.uploadCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.removeCompanyProjectSeal).not.toHaveBeenCalled()
    expect(api.updateCompanyProject).not.toHaveBeenCalled()
  })

  it("删除进行中不能再选新文件：仍只按删除提交一次，不改为上传", async () => {
    stubObjectUrls()
    const user = userEvent.setup()
    const projectWithSeal: CompanyProject = { ...PENDING_PROJECT, hasSeal: true }
    const api = createApi([projectWithSeal])
    const remove = deferred<Awaited<ReturnType<CompanyProjectsApi["removeCompanyProjectSeal"]>>>()
    vi.mocked(api.removeCompanyProjectSeal).mockReturnValueOnce(remove.promise)
    const newFile = new File(["（测试）删除中新选"], "（测试）删除中新选.png", {
      type: "image/png",
    })
    render(<CompanyProjectsPage canCreate permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText(projectWithSeal.name)).toBeInTheDocument()
    })
    const row = screen.getByText(projectWithSeal.name).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    await user.click(openActions(within(row as HTMLElement)).getByRole("button", { name: "编辑" }))
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    await waitFor(() => {
      expect(within(dialog).getByAltText("电子章预览")).toBeInTheDocument()
    })
    await user.click(openActions(within(dialog)).getByRole("button", { name: "删除电子章" }))
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(api.removeCompanyProjectSeal).toHaveBeenCalledTimes(1)
    })
    const selectFileButton = within(dialog).getByRole("button", { name: "选择文件" })
    expect(selectFileButton).toBeDisabled()
    expect(within(dialog).getByRole("button", { name: "上传电子章" })).toBeDisabled()
    expect(within(dialog).getByLabelText("选择电子章文件")).toBeDisabled()

    chooseSealFile(dialog, newFile)

    expect(within(dialog).queryByText(newFile.name)).not.toBeInTheDocument()
    expect(within(dialog).queryByAltText("电子章预览")).not.toBeInTheDocument()
    expect(api.removeCompanyProjectSeal).toHaveBeenCalledWith(projectWithSeal.id)
    expect(api.removeCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()

    await act(async () => {
      remove.resolve({ ok: true, data: { id: projectWithSeal.id, hasSeal: false } })
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "编辑项目" })).not.toBeInTheDocument()
    })
    expect(await screen.findByText("项目已更新，电子章已删除")).toBeInTheDocument()
    expect(api.removeCompanyProjectSeal).toHaveBeenCalledTimes(1)
    expect(api.uploadCompanyProjectSeal).not.toHaveBeenCalled()
  })
})
