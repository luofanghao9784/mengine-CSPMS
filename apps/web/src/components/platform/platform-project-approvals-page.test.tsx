import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import { ApiError, NetworkError } from "@/lib/api/errors"

import {
  PLATFORM_STATUS_LABELS,
  PlatformProjectQueuePage,
  PlatformProjectsPage,
  type PlatformProjectDetail,
  type PlatformProjectList,
  type PlatformProjectRow,
  type PlatformProjectsApi,
} from "./platform-project-approvals-page"

const PENDING_ROW: PlatformProjectRow = {
  id: "11111111-1111-4111-8111-111111111111",
  tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  tenantName: "测试-甲公司（演示）",
  code: "测试-PRJ-F89-A",
  name: "测试-待审批项目（演示）",
  status: "pending_approval",
  startDate: "2026-09-01",
  endDate: null,
  createdAt: "2026-09-01T08:00:00.000Z",
  cost: null,
  applyCost: "80.00",
  applyRemark: "测试-申请说明（演示）",
  contactName: "测试-联系人甲（演示）",
  contactPhone: "199****0001",
}

const NEGOTIATING_ROW: PlatformProjectRow = {
  ...PENDING_ROW,
  id: "22222222-2222-4222-8222-222222222222",
  code: "测试-PRJ-F89-B",
  name: "测试-商议中项目（演示）",
  status: "negotiating",
  cost: "100.00",
  applyCost: "80.00",
}

const CLOSING_ROW: PlatformProjectRow = {
  ...PENDING_ROW,
  id: "33333333-3333-4333-8333-333333333333",
  code: "测试-PRJ-F89-C",
  name: "测试-结束申请项目（演示）",
  status: "closing",
}

const CLOSED_ROW: PlatformProjectRow = {
  ...PENDING_ROW,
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
        fromStatus: "pending_approval",
        toStatus: row.status,
        actorName: "测试-平台管理员（演示）",
        actorScope: "platform",
        reason: "平台审批：同意新增项目申请",
        at: "2026-09-02T08:00:00.000Z",
      },
    ],
  }
}

function createApi(
  rowsByQueue: Partial<Record<"new" | "price" | "close", PlatformProjectRow[]>> = {},
  allRows: PlatformProjectRow[] = [PENDING_ROW, NEGOTIATING_ROW, CLOSING_ROW, CLOSED_ROW],
): {
  api: PlatformProjectsApi
  decide: ReturnType<typeof vi.fn>
  listQueue: ReturnType<typeof vi.fn>
  listProjects: ReturnType<typeof vi.fn>
  getProject: ReturnType<typeof vi.fn>
} {
  const decide = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      project: { id: PENDING_ROW.id, status: "in_progress" },
      event: {
        id: "evt-new",
        fromStatus: "pending_approval",
        toStatus: "in_progress",
        actorUserId: "user-platform",
        actorScope: "platform",
        reason: "平台审批：同意新增项目申请",
        at: "2026-09-03T08:00:00.000Z",
      },
    },
  })
  const listQueue = vi.fn(async ({ queue }: { queue: "new" | "price" | "close" }) =>
    listResult(rowsByQueue[queue] ?? []),
  )
  const listProjects = vi.fn(async () => listResult(allRows))
  const getProject = vi.fn(async (projectId: string) => {
    const row = allRows.find((item) => item.id === projectId) ?? PENDING_ROW
    return { ok: true, data: detailOf(row) } as ApiResult<PlatformProjectDetail>
  })
  return {
    api: { decide, listQueue, listProjects, getProject },
    decide,
    listQueue,
    listProjects,
    getProject,
  }
}

describe("平台项目审批队列", () => {
  it("新增项目申请：列与立达一致，审核弹窗展示费用/项目信息，同意走审批接口", async () => {
    const user = userEvent.setup()
    const { api, decide } = createApi({ new: [PENDING_ROW] })
    render(<PlatformProjectQueuePage queue="new" api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-待审批项目（演示）")).toBeInTheDocument()
    })

    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent)
    expect(headers).toEqual(["项目名称", "申请公司", "联系人", "联系方式", "收费", "操作"])

    const row = screen.getByText("测试-待审批项目（演示）").closest("tr") as HTMLElement
    expect(within(row).getByText("测试-甲公司（演示）")).toBeInTheDocument()
    expect(within(row).getByText("测试-联系人甲（演示）")).toBeInTheDocument()
    expect(within(row).getByText("199****0001")).toBeInTheDocument()
    expect(within(row).getByText("80.00")).toBeInTheDocument()

    await user.click(within(row).getByRole("button", { name: "审核" }))
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(await screen.findByText("测试-申请说明（演示）")).toBeInTheDocument()
    expect(screen.getByText("申请费用")).toBeInTheDocument()
    expect(screen.getByText("当前费用")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "同意" }))
    await waitFor(() => {
      expect(decide).toHaveBeenCalledWith(PENDING_ROW.id, { queue: "new", action: "approve" })
    })
    expect(await screen.findByRole("status")).toHaveTextContent("已同意")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("新增项目申请：商议转「商议中」", async () => {
    const user = userEvent.setup()
    const { api, decide } = createApi({ new: [PENDING_ROW] })
    render(<PlatformProjectQueuePage queue="new" api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-待审批项目（演示）")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "审核" }))
    await screen.findByRole("dialog")
    await user.click(screen.getByRole("button", { name: "商议" }))
    await waitFor(() => {
      expect(decide).toHaveBeenCalledWith(PENDING_ROW.id, { queue: "new", action: "negotiate" })
    })
  })

  it("价格商议申请：商议按钮按 PC-7 保持占位并禁用", async () => {
    const user = userEvent.setup()
    const { api } = createApi({ price: [NEGOTIATING_ROW] })
    render(<PlatformProjectQueuePage queue="price" api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-商议中项目（演示）")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "审核" }))
    await screen.findByRole("dialog")

    const placeholder = screen.getByRole("button", { name: "商议（待核）" })
    expect(placeholder).toBeDisabled()
    expect(screen.getByText(/PC-7/u)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "同意" })).toBeEnabled()
  })

  it("项目结束申请：只有同意/取消，没有商议", async () => {
    const user = userEvent.setup()
    const { api, decide } = createApi({ close: [CLOSING_ROW] })
    render(<PlatformProjectQueuePage queue="close" api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-结束申请项目（演示）")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "审核" }))
    await screen.findByRole("dialog")
    expect(screen.queryByRole("button", { name: "商议" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "同意" }))
    await waitFor(() => {
      expect(decide).toHaveBeenCalledWith(CLOSING_ROW.id, { queue: "close", action: "approve" })
    })
  })

  it("审批失败时在弹窗内显示后端错误，不显示成功提示", async () => {
    const user = userEvent.setup()
    const { api } = createApi({ new: [PENDING_ROW] })
    const failing: PlatformProjectsApi = {
      ...api,
      decide: vi.fn().mockResolvedValue({
        ok: false,
        error: new ApiError("项目当前状态已变化，请刷新后重试", {
          code: "TRANSITION_NOT_ALLOWED",
          status: 409,
          requestId: "测试-请求编号",
        }),
      }),
    }
    render(<PlatformProjectQueuePage queue="new" api={failing} />)

    await waitFor(() => {
      expect(screen.getByText("测试-待审批项目（演示）")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "审核" }))
    await screen.findByRole("dialog")
    await user.click(screen.getByRole("button", { name: "同意" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("项目当前状态已变化")
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("提交失败且服务端未返回说明时显示「提交失败」", async () => {
    const user = userEvent.setup()
    const { api } = createApi({ new: [PENDING_ROW] })
    const failing: PlatformProjectsApi = {
      ...api,
      decide: vi.fn().mockResolvedValue({
        ok: false,
        error: new NetworkError("", "offline"),
      }),
    }
    render(<PlatformProjectQueuePage queue="new" api={failing} />)

    await waitFor(() => {
      expect(screen.getByText("测试-待审批项目（演示）")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "审核" }))
    await screen.findByRole("dialog")
    await user.click(screen.getByRole("button", { name: "同意" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("提交失败")
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("详情加载失败且服务端未返回说明时显示「获取详情失败」", async () => {
    const user = userEvent.setup()
    const { api } = createApi({ new: [PENDING_ROW] })
    const failing: PlatformProjectsApi = {
      ...api,
      getProject: vi.fn().mockResolvedValue({
        ok: false,
        error: new NetworkError("", "offline"),
      }),
    }
    render(<PlatformProjectQueuePage queue="new" api={failing} />)

    await waitFor(() => {
      expect(screen.getByText("测试-待审批项目（演示）")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "审核" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("获取详情失败")
  })

  it("申请列表加载失败时标题为「加载失败」，后端说明照常显示并可重试", async () => {
    const user = userEvent.setup()
    const listQueue = vi.fn().mockResolvedValue({
      ok: false,
      error: new ApiError("平台申请列表暂不可用", {
        code: "DATABASE_UNAVAILABLE",
        status: 503,
        requestId: "测试-请求编号",
      }),
    })
    const api: PlatformProjectsApi = {
      listQueue,
      listProjects: vi.fn(),
      getProject: vi.fn(),
      decide: vi.fn(),
    }
    render(<PlatformProjectQueuePage queue="new" api={api} />)

    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText("加载失败")).toBeInTheDocument()
    expect(alert).toHaveTextContent("平台申请列表暂不可用")
    await user.click(within(alert).getByRole("button", { name: "重试" }))
    await waitFor(() => expect(listQueue).toHaveBeenCalledTimes(2))
  })

  it("申请列表为空时显示「暂无数据」并保留场景说明", async () => {
    const { api } = createApi()
    render(<PlatformProjectQueuePage queue="new" api={api} />)

    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(screen.getByText("当前没有新增项目申请。")).toBeInTheDocument()
  })
})

describe("全系统项目管理", () => {
  it("五态筛选：下拉包含立达文案「结束申请」，查询把状态传给接口", async () => {
    const user = userEvent.setup()
    const { api, listProjects } = createApi()
    render(<PlatformProjectsPage api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-待审批项目（演示）")).toBeInTheDocument()
    })
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent)
    expect(headers).toEqual(["项目名称", "申请公司", "创建时间", "状态", "操作"])
    expect(screen.getByText(PLATFORM_STATUS_LABELS.closing)).toBeInTheDocument()
    expect(screen.queryByText("结束申请中")).not.toBeInTheDocument()

    const trigger = screen.getByRole("combobox", { name: "项目状态" })
    await user.click(trigger)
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

  it("审核打开只读详情：只有关闭按钮，没有同意/商议", async () => {
    const user = userEvent.setup()
    const { api } = createApi()
    render(<PlatformProjectsPage api={api} />)

    await waitFor(() => {
      expect(screen.getByText("测试-已结束项目（演示）")).toBeInTheDocument()
    })
    const row = screen.getByText("测试-已结束项目（演示）").closest("tr") as HTMLElement
    await user.click(within(row).getByRole("button", { name: "审核" }))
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
    const row = screen.getByText("测试-已结束项目（演示）").closest("tr") as HTMLElement
    await user.click(within(row).getByRole("button", { name: "审核" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("获取详情失败")
  })

  it("项目列表为空时显示「暂无数据」并保留筛选说明", async () => {
    const { api } = createApi({}, [])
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
      listQueue: vi.fn(),
      listProjects,
      getProject: vi.fn(),
      decide: vi.fn(),
    }
    render(<PlatformProjectsPage api={api} />)

    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText("加载失败")).toBeInTheDocument()
    expect(alert).toHaveTextContent("平台项目列表暂不可用")
    await user.click(screen.getByRole("button", { name: "重试" }))
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(2))
  })
})