import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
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
  pageSize: 10,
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
  pageSize: 10,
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
  vi.restoreAllMocks()
})

describe("平台价格统计页", () => {
  it("按规格 §6.2 的顺序展示列名、汇总数与待核收费字段", async () => {
    render(<PlatformPriceStatsPage api={createApi(() => success(STATS))} />)

    expect(await screen.findByRole("heading", { level: 2, name: "价格统计" })).toBeInTheDocument()

    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent)
    expect(headers).toEqual([
      "项目编号",
      "项目名称",
      "收费（元/日）",
      "开始时间",
      "结束时间",
      "员工数",
      "总计收费",
    ])

    expect(within(screen.getByRole("region", { name: "项目总数" })).getByText("12")).toBeInTheDocument()
    expect(
      within(screen.getByRole("region", { name: "平台使用用户数" })).getByText("14"),
    ).toBeInTheDocument()
    expect(screen.getAllByText("待核")).toHaveLength(6)

    const rows = screen.getAllByRole("row")
    expect(rows).toHaveLength(3)
    expect(within(rows[1] as HTMLElement).getByText("演示-PRJ-01")).toBeInTheDocument()
    expect(within(rows[1] as HTMLElement).getByText("2026-01-01")).toBeInTheDocument()
    expect(within(rows[2] as HTMLElement).getByText("2026-12-31")).toBeInTheDocument()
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

  it("分页切换时按页码请求并替换列表", async () => {
    const user = userEvent.setup()
    const api = createApi((query) => success(query.page === 2 ? PAGE_TWO : STATS))

    render(<PlatformPriceStatsPage api={api} />)
    expect(await screen.findByText("演示-PRJ-01")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "下一页" }))

    await waitFor(() => {
      expect(api.getPlatformPriceStats).toHaveBeenLastCalledWith({ page: 2, pageSize: 10 })
    })
    expect(await screen.findByText("演示-PRJ-03")).toBeInTheDocument()
    expect(screen.getByText("第 11–12 条，共 12 条")).toBeInTheDocument()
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

    expect(await screen.findByText("演示-PRJ-01")).toBeInTheDocument()
    expect(api.getPlatformPriceStats).toHaveBeenCalledTimes(2)
  })
})