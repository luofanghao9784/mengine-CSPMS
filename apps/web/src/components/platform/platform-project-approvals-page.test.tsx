import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import { ApiError, NetworkError } from "@/lib/api/errors"

import {
  PLATFORM_STATUS_LABELS,
  PlatformProjectsPage,
  type PlatformProjectDetail,
  type PlatformProjectList,
  type PlatformProjectRow,
  type PlatformProjectsApi,
} from "./platform-project-approvals-page"

const ACTIVE_ROW: PlatformProjectRow = {
  id: "11111111-1111-4111-8111-111111111111",
  tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  tenantName: "测试-甲公司（演示）",
  code: "测试-PRJ-F89-A",
  name: "测试-项目甲（演示）",
  status: "in_progress",
  startDate: "2026-09-01",
  endDate: null,
  createdAt: "2026-09-01T08:00:00.000Z",
  cost: null,
  applyCost: "80.00",
  applyRemark: "测试-申请说明（演示）",
  contactName: "测试-联系人甲（演示）",
  contactPhone: "199****0001",
}

const PRICED_ROW: PlatformProjectRow = {
  ...ACTIVE_ROW,
  id: "22222222-2222-4222-8222-222222222222",
  code: "测试-PRJ-F89-B",
  name: "测试-项目乙（演示）",
  status: "in_progress",
  cost: "100.00",
  applyCost: "80.00",
}

const CLOSING_ROW: PlatformProjectRow = {
  ...ACTIVE_ROW,
  id: "33333333-3333-4333-8333-333333333333",
  code: "测试-PRJ-F89-C",
  name: "测试-结束申请项目（演示）",
  status: "closing",
}

const CLOSED_ROW: PlatformProjectRow = {
  ...ACTIVE_ROW,
  id: "44444444-4444-4444-8444-444444444444",
  code: "测试-PRJ-F89-D",
  name: "测试-已结束项目（演示）",
  status: "closed",
}

function listResult(items: PlatformProjectRow[]): ApiResult<PlatformProjectList> {
  return { ok: true, data: { items, total: items.length, page: 1, pageSize: 10 } }
}

function detailOf(row: PlatformProjectRow): PlatformProjectDetail {
  return {
    ...row,
    events: [
      {
        id: "evt-1",
        fromStatus: row.status === "in_progress" ? "closed" : row.status === "closed" ? "closing" : "in_progress",
        toStatus: row.status,
        actorName: "测试-公司管理员（演示）",
        actorScope: "tenant",
        reason: "测试-状态变更（演示）",
        at: "2026-09-02T08:00:00.000Z",
      },
    ],
  }
}

function createApi(
  allRows: PlatformProjectRow[] = [ACTIVE_ROW, PRICED_ROW, CLOSING_ROW, CLOSED_ROW],
): {
  api: PlatformProjectsApi
  listProjects: ReturnType<typeof vi.fn>
  getProject: ReturnType<typeof vi.fn>
} {
  const listProjects = vi.fn(async () => listResult(allRows))
  const getProject = vi.fn(async (projectId: string) => {
    const row = allRows.find((item) => item.id === projectId) ?? ACTIVE_ROW
    return { ok: true, data: detailOf(row) } as ApiResult<PlatformProjectDetail>
  })
  return {
    api: { listProjects, getProject },
    listProjects,
    getProject,
  }
}

describe("平台项目收费", () => {
  it.each([ACTIVE_ROW, PRICED_ROW, CLOSING_ROW])("项目状态 $status 只读详情没有审批或议价操作", async (row) => {
    const user = userEvent.setup()
    const { api, getProject } = createApi([{ ...row, tenantActive: true }])
    render(<PlatformProjectsPage api={api} />)
    await user.click(await screen.findByRole("button", { name: "查看详情" }))
    expect(getProject).toHaveBeenCalledWith(row.id)
    const dialog = await screen.findByRole("dialog")
    expect(await within(dialog).findByText(row.name)).toBeInTheDocument()
    for (const action of ["审核", "同意", "同意办结", "驳回", "商议", "发送报价"]) {
      expect(screen.queryByRole("button", { name: action })).not.toBeInTheDocument()
    }
  })

  it("正常项目可登记收费，暂停公司可结算，已终止的公司仅可查看", async () => {
    const { api } = createApi([
      { ...ACTIVE_ROW, tenantActive: true },
      { ...PRICED_ROW, tenantActive: true },
      { ...CLOSING_ROW, tenantActive: true },
      { ...CLOSED_ROW, tenantActive: true },
      { ...CLOSING_ROW, id: "test-active", status: "in_progress", tenantActive: true },
      { ...CLOSED_ROW, id: "test-disabled", tenantActive: false, canSettle: false },
      { ...CLOSED_ROW, id: "test-paused", tenantActive: false, canSettle: true },
    ])
    render(<PlatformProjectsPage api={api} />)
    expect(await screen.findAllByRole("button", { name: "查看详情" })).toHaveLength(7)
    expect(screen.getAllByRole("button", { name: "办理结算" })).toHaveLength(1)
    expect(screen.getAllByRole("button", { name: "收费登记" })).toHaveLength(5)
    expect(screen.queryByRole("button", { name: "审核" })).not.toBeInTheDocument()
  })

  it("三态筛选：下拉包含立达文案「结束申请」，查询把状态传给接口", async () => {
    const user = userEvent.setup()
    const { api, listProjects } = createApi()
    render(<PlatformProjectsPage api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-项目甲（演示）")).toBeInTheDocument()
    })
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent)
    expect(headers).toEqual(["项目名称", "状态", "所属公司", "平台核准价（元）", "累计实收（元）", "操作"])
    expect(screen.getByText(PLATFORM_STATUS_LABELS.closing)).toBeInTheDocument()
    expect(screen.queryByText("结束申请中")).not.toBeInTheDocument()

    const trigger = screen.getByRole("combobox", { name: "项目状态" })
    await user.click(trigger)
    expect((await screen.findAllByRole("option")).map((item) => item.textContent)).toEqual([
      "全部", "进行中", "结束申请", "已结束",
    ])
    await user.click(await screen.findByRole("option", { name: "结束申请" }))
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(listProjects).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "closing", page: 1 }),
      )
    })

    await user.click(screen.getByRole("button", { name: "重置" }))
    await waitFor(() => {
      expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ status: undefined }))
    })
  })

  it("查看详情打开只读弹窗：只有关闭按钮，没有同意/商议", async () => {
    const user = userEvent.setup()
    const { api } = createApi()
    render(<PlatformProjectsPage api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-已结束项目（演示）")).toBeInTheDocument()
    })
    const row = screen.getByText("测试-已结束项目（演示）").closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(within(row).getByRole("button", { name: "查看详情" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("只读详情，不提供修改。")).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "关闭" })).toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "同意" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "商议" })).not.toBeInTheDocument()
  })

  it("项目详情加载失败且服务端未返回说明时显示「获取详情失败」", async () => {
    const user = userEvent.setup()
    const { api } = createApi()
    const failing: PlatformProjectsApi = {
      ...api,
      getProject: vi.fn().mockResolvedValue({
        ok: false,
        error: new NetworkError("", "offline"),
      }),
    }
    render(<PlatformProjectsPage api={failing} />)

    await waitFor(() => {
      expect(screen.getByText("测试-已结束项目（演示）")).toBeInTheDocument()
    })
    const row = screen.getByText("测试-已结束项目（演示）").closest<HTMLElement>('[role="row"]') as HTMLElement
    await user.click(within(row).getByRole("button", { name: "查看详情" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("获取详情失败")
  })

  it("项目列表为空时显示「暂无数据」并保留筛选说明", async () => {
    const { api } = createApi([])
    render(<PlatformProjectsPage api={api} />)

    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(screen.getByText("当前筛选条件下没有项目。")).toBeInTheDocument()
  })

  it("列表加载失败显示错误态与重试", async () => {
    const user = userEvent.setup()
    const listProjects = vi
      .fn()
      .mockResolvedValue({
        ok: false,
        error: new ApiError("平台项目列表暂不可用", {
          code: "DATABASE_UNAVAILABLE",
          status: 503,
          requestId: "测试-请求编号",
        }),
      })
    const api: PlatformProjectsApi = {
      listProjects,
      getProject: vi.fn(),
    }
    render(<PlatformProjectsPage api={api} />)

    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText("加载失败")).toBeInTheDocument()
    expect(alert).toHaveTextContent("平台项目列表暂不可用")
    await user.click(screen.getByRole("button", { name: "重试" }))
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(2))
  })
})