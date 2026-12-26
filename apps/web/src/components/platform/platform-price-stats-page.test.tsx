import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import { clearToken, setToken } from "@/lib/api/token-store"
import type { PlatformPriceStats } from "@/lib/api/platform-home-stats"

import { PlatformPriceStatsPage, type PlatformPriceStatsApi } from "./platform-price-stats-page"

const PROJECT_A = {
  id: "演示-项目-甲",
  code: "演示-PRJ-01",
  name: "测试-项目甲（演示）",
  startDate: "2026-01-01",
  endDate: null,
  memberCount: 3,
  feePerDay: null,
  totalFee: null,
} as const

const PROJECT_B = {
  id: "演示-项目-乙",
  code: "演示-PRJ-02",
  name: "测试-项目乙（演示）",
  startDate: "2026-02-01",
  endDate: "2026-12-31",
  memberCount: 1,
  feePerDay: null,
  totalFee: null,
} as const

const STATS: PlatformPriceStats = {
  summary: {
    totalProjectCount: 12,
    totalUserCount: 14,
    totalCost: null,
    totalAllCost: null,
  },
  items: [PROJECT_A, PROJECT_B],
  total: 12,
  page: 1,
  pageSize: 50,
}

const PAGE_TWO: PlatformPriceStats = {
  ...STATS,
  items: [
    {
      ...PROJECT_A,
      id: "演示-项目-丙",
      code: "演示-PRJ-03",
      name: "测试-项目丙（演示）",
    },
  ],
  page: 2,
  pageSize: 10,
}

const EMPTY_STATS: PlatformPriceStats = {
  summary: {
    totalProjectCount: 0,
    totalUserCount: 0,
    totalCost: null,
    totalAllCost: null,
  },
  items: [],
  total: 0,
  page: 1,
  pageSize: 50,
}

function success(data: PlatformPriceStats): ApiResult<PlatformPriceStats> {
  return { ok: true, data }
}

function createApi(
  handler: (query: { page: number; pageSize: number }) => ApiResult<PlatformPriceStats>,
): PlatformPriceStatsApi & { getPlatformPriceStats: ReturnType<typeof vi.fn> } {
  return { getPlatformPriceStats: vi.fn(async (query) => handler(query)) }
}

beforeEach(() => {
  document.documentElement.classList.remove("dark")
})

afterEach(() => {
  clearToken()
  vi.restoreAllMocks()
})

describe("平台价格统计页", () => {
  it("明细优先展示收费状态与金额，点击项目可查看工期、员工数及参考日单价", async () => {
    const user = userEvent.setup()
    const detail = {
      status: "in_progress", canSettle: false, cost: null, approvedCost: null,
      collectedFee: null, fees: [], events: [],
    }
    setToken("test-platform-price-detail", false)
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ...PROJECT_A, ...detail, feePerDay: "200.00" }))
      .mockResolvedValueOnce(Response.json({ ...PROJECT_B, ...detail }))
    render(<PlatformPriceStatsPage api={createApi(() => success(STATS))} />)

    expect(await screen.findByRole("heading", { level: 2, name: "价格统计" })).toBeInTheDocument()

    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent)
    expect(headers).toEqual([
      "项目名称",
      "收费状态",
      "平台核准价",
      "累计实收",
      "未收金额",
      "操作",
    ])

    expect(within(screen.getByRole("region", { name: "项目总数" })).getByText("12")).toBeInTheDocument()
    expect(
      within(screen.getByRole("region", { name: "未收金额" })).getByText("—"),
    ).toBeInTheDocument()
    expect(screen.getAllByText("未定价")).toHaveLength(2)
    expect(within(screen.getByRole("region", { name: "核准价合计" })).getByText("—")).toBeInTheDocument()
    expect(within(screen.getByRole("region", { name: "累计实收" })).getByText("—")).toBeInTheDocument()

    const rows = screen.getAllByRole("row")
    expect(rows).toHaveLength(3)
    expect(within(rows[1] as HTMLElement).getByText("测试-项目甲（演示）")).toBeInTheDocument()
    await user.click(screen.getByText(PROJECT_A.name))
    await user.click(await screen.findByText("项目资料"))
    const first = within(screen.getByRole("dialog"))
    expect(first.getAllByText("未登记")).toHaveLength(2)
    expect(first.getByText("2026-01-01")).toBeVisible()
    expect(first.getByText("3")).toBeVisible()
    expect(first.getByText("¥200.00")).toBeVisible()
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    await user.click(screen.getByText(PROJECT_B.name))
    await user.click(await screen.findByText("项目资料"))
    const second = within(screen.getByRole("dialog"))
    expect(second.getByText("2026-02-01")).toBeVisible()
    expect(second.getByText("2026-12-31")).toBeVisible()
    expect(second.getByText("1")).toBeVisible()
  })

  it("未登记金额留空，实收为零时保留金额并区分未收与逾期", async () => {
    const api = createApi(() => success({
      ...STATS,
      items: [
        { ...PROJECT_A, tenantName: "测试-监理甲", status: "in_progress", priceReviewRequired: true },
        { ...PROJECT_B, status: "in_progress", approvedCost: "100.00", totalFee: "0.00",
          remaining: "100.00", overdueAmount: "15.50" },
      ],
    }))
    render(<PlatformPriceStatsPage api={api} />)
    const rows = await screen.findAllByRole("row")
    const pending = within(rows[1] as HTMLElement).getAllByRole("cell")
    const overdue = within(rows[2] as HTMLElement).getAllByRole("cell")
    expect(pending[0]?.textContent).toBe(PROJECT_A.name)
    expect(pending.slice(1, 5).map((cell) => cell.textContent)).toEqual(["待核价", "—", "—", "—"])
    expect(overdue.slice(1, 4).map((cell) => cell.textContent)).toEqual(["已逾期", "¥100.00", "¥0.00"])
    expect(overdue[4]?.textContent).toBe("¥100.00")
    expect(within(overdue[4] as HTMLElement).getByText("¥100.00")).toHaveAttribute("title", "逾期 ¥15.50")
  })

  it("无项目时显示「暂无数据」空态并保留说明，汇总为 0 而不是假数字", async () => {
    render(<PlatformPriceStatsPage api={createApi(() => success(EMPTY_STATS))} />)

    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(
      screen.getByText("平台上还没有项目，新增项目后再查看价目统计。"),
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole("region", { name: "项目总数" })).getByText("0"),
    ).toBeInTheDocument()
    expect(screen.queryByRole("row")).not.toBeInTheDocument()
  })

  it("默认每页 50 条，选择条数后按新条数翻页，再次切换时回到第一页", async () => {
    const user = userEvent.setup()
    const api = createApi((query) => success(query.page === 2 ? PAGE_TWO : { ...STATS, pageSize: query.pageSize }))

    render(<PlatformPriceStatsPage api={api} />)
    expect(await screen.findByText("测试-项目甲（演示）")).toBeInTheDocument()

    expect(api.getPlatformPriceStats).toHaveBeenLastCalledWith({ page: 1, pageSize: 50 })
    await user.click(screen.getByLabelText("每页条数"))
    await user.click(await screen.findByRole("option", { name: "每页 10 条" }))
    expect(api.getPlatformPriceStats).toHaveBeenLastCalledWith({ page: 1, pageSize: 10 })
    await user.click(await screen.findByRole("button", { name: "下一页" }))

    await waitFor(() => {
      expect(api.getPlatformPriceStats).toHaveBeenLastCalledWith({ page: 2, pageSize: 10 })
    })
    expect(await screen.findByText("测试-项目丙（演示）")).toBeInTheDocument()
    expect(screen.getByText("第 11–12 条，共 12 条")).toBeInTheDocument()

    await user.click(screen.getByLabelText("每页条数"))
    await user.click(await screen.findByRole("option", { name: "每页 50 条" }))
    expect(await screen.findByText(PROJECT_A.name)).toBeInTheDocument()
    expect(api.getPlatformPriceStats).toHaveBeenLastCalledWith({ page: 1, pageSize: 50 })
  })

  it("加载失败显示错误态，点击重试后恢复", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(STATS))
    api.getPlatformPriceStats
      .mockResolvedValueOnce({
        ok: false,
        error: new ApiError("统计服务暂不可用", {
          code: "DATABASE_UNAVAILABLE",
          status: 503,
          requestId: "req-test-2",
        }),
      })
      .mockResolvedValueOnce(success(STATS))

    render(<PlatformPriceStatsPage api={api} />)

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("统计加载失败")
    expect(alert).toHaveTextContent("统计服务暂不可用")

    await user.click(within(alert).getByRole("button", { name: "重试" }))

    expect(await screen.findByText("测试-项目甲（演示）")).toBeInTheDocument()
    expect(api.getPlatformPriceStats).toHaveBeenCalledTimes(2)
  })
})