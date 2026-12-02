import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import type {
  BatchCloseResult,
  BatchDeleteResult,
  ChiefCandidate,
  CompanyProject,
  CompanyProjectList,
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
  canClose: false,
  canDelete: true,
}

function listResult(items: CompanyProject[]): ApiResult<CompanyProjectList> {
  return {
    ok: true,
    data: { items, total: items.length, page: 1, pageSize: 10 },
  }
}

function createApi(items: CompanyProject[] = [PENDING_PROJECT, CLOSED_PROJECT]): CompanyProjectsApi {
  const mutatedProject = {
    id: PENDING_PROJECT.id,
    code: PENDING_PROJECT.code,
    name: PENDING_PROJECT.name,
    status: PENDING_PROJECT.status,
    startDate: PENDING_PROJECT.startDate,
    endDate: PENDING_PROJECT.endDate,
  }
  return {
    listCompanyProjects: vi.fn(
      async (): Promise<ApiResult<CompanyProjectList>> => listResult(items),
    ),
    listChiefCandidates: vi.fn(
      async (): Promise<ApiResult<{ members: ChiefCandidate[] }>> => ({
        ok: true,
        data: { members: [] },
      }),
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
  }
}

describe("公司项目管理页：双向权限", () => {
  it("有 manage/delete 权限：显示新建、编辑、状态操作；删除只出现在已结束行", async () => {
    const api = createApi()
    render(
      <CompanyProjectsPage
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
    const inProgressRow = screen.getByText("演示项目-进行中（测试）").closest("tr")
    const closedRow = screen.getByText("演示项目-已结束（测试）").closest("tr")
    expect(inProgressRow).not.toBeNull()
    expect(closedRow).not.toBeNull()

    // 施工人数按接口返回值展示，不再固定为 0。
    expect(within(inProgressRow as HTMLElement).getByRole("cell", { name: "4" })).toBeInTheDocument()
    expect(within(closedRow as HTMLElement).getByRole("cell", { name: "0" })).toBeInTheDocument()

    expect(within(inProgressRow as HTMLElement).getByRole("button", { name: "编辑" })).toBeInTheDocument()
    expect(within(inProgressRow as HTMLElement).getByRole("button", { name: "申请结束" })).toBeInTheDocument()
    expect(within(inProgressRow as HTMLElement).queryByRole("button", { name: "删除" })).not.toBeInTheDocument()

    expect(within(closedRow as HTMLElement).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(within(closedRow as HTMLElement).getByRole("button", { name: "重新启动" })).toBeInTheDocument()
    expect(within(closedRow as HTMLElement).getByRole("button", { name: "删除" })).toBeInTheDocument()
  })

  it("无 manage/delete 权限：不显示新建、编辑、状态操作与删除，但列表仍可见", async () => {
    const api = createApi([
      { ...PENDING_PROJECT, canClose: false, canDelete: false },
      { ...CLOSED_PROJECT, canClose: false, canDelete: false },
    ])
    render(<CompanyProjectsPage permissions={new Set(["company.project.view"])} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    expect(screen.queryByRole("button", { name: "添加项目" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "申请结束" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "重新启动" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument()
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
    render(<CompanyProjectsPage permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${PENDING_PROJECT.id}` }))
    await user.click(screen.getByRole("checkbox", { name: `选择 ${CLOSED_PROJECT.id}` }))
    await user.click(screen.getByRole("button", { name: "结束项目" }))

    const dialog = screen.getByRole("dialog", { name: "结束所选项目？" })
    expect(within(dialog).getByText(/将结束 1 个项目，跳过 1 个不可结束项目/u)).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "确认结束" }))

    await waitFor(() => {
      expect(api.batchCloseCompanyProjects).toHaveBeenCalledWith([PENDING_PROJECT.id])
    })
    expect(api.batchCloseCompanyProjects).toHaveBeenCalledTimes(1)
  })

  it("可结束数为 0 时不发请求，并给出明确提示", async () => {
    const user = userEvent.setup()
    const api = createApi()
    render(<CompanyProjectsPage permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-已结束（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${CLOSED_PROJECT.id}` }))
    await user.click(screen.getByRole("button", { name: "结束项目" }))
    const dialog = screen.getByRole("dialog", { name: "结束所选项目？" })
    expect(within(dialog).getByText(/将结束 0 个项目，跳过 1 个不可结束项目/u)).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "确认结束" }))

    expect(
      await screen.findByText("所选项目中没有可结束的项目（仅进行中项目可结束），未提交请求。"),
    ).toBeInTheDocument()
    expect(api.batchCloseCompanyProjects).not.toHaveBeenCalled()
  })

  it("勾选混合状态时，批量删除只提交 canDelete 为 true 的 id", async () => {
    const user = userEvent.setup()
    const api = createApi()
    render(<CompanyProjectsPage permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-已结束（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${PENDING_PROJECT.id}` }))
    await user.click(screen.getByRole("checkbox", { name: `选择 ${CLOSED_PROJECT.id}` }))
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
    render(<CompanyProjectsPage permissions={permissions} api={api} />)

    await waitFor(() => {
      expect(screen.getByText("演示项目-进行中（测试）")).toBeInTheDocument()
    })

    await user.click(screen.getByRole("checkbox", { name: `选择 ${PENDING_PROJECT.id}` }))
    await user.click(screen.getByRole("button", { name: "删除项目" }))
    const dialog = screen.getByRole("dialog", { name: "删除所选项目？" })
    expect(within(dialog).getByText(/将删除 0 个项目，跳过 1 个不可删除项目/u)).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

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
