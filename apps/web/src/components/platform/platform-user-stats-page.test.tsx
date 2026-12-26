import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import type { PlatformUserStats } from "@/lib/api/platform-home-stats"

import { PlatformUserStatsPage, type PlatformUserStatsApi } from "./platform-user-stats-page"

const TENANT_A = {
  tenantId: "演示-租户-甲",
  name: "测试-监理公司甲（演示）",
  userCount: 5,
  activeUserCount: 4,
}

const TENANT_B = {
  tenantId: "演示-租户-乙",
  name: "测试-监理公司乙（演示）",
  userCount: 2,
  activeUserCount: 2,
}

const STATS: PlatformUserStats = {
  accountCounts: {
    total: 6,
    supervisionCompany: 3,
    ownerUnit: 1,
    contractorUnit: 1,
    authorityUnit: 1,
  },
  usage: {
    totalUserCount: 14,
    activeUserCount: 12,
    byTenant: [TENANT_A, TENANT_B],
  },
  customerTop: [TENANT_A, TENANT_B],
}

const EMPTY_STATS: PlatformUserStats = {
  accountCounts: {
    total: 0,
    supervisionCompany: 0,
    ownerUnit: 0,
    contractorUnit: 0,
    authorityUnit: 0,
  },
  usage: { totalUserCount: 0, activeUserCount: 0, byTenant: [] },
  customerTop: [],
}

function success(data: PlatformUserStats): ApiResult<PlatformUserStats> {
  return { ok: true, data }
}

function createApi(
  handler: () => ApiResult<PlatformUserStats>,
): PlatformUserStatsApi & { getPlatformUserStats: ReturnType<typeof vi.fn> } {
  return { getPlatformUserStats: vi.fn(async () => handler()) }
}

beforeEach(() => {
  document.documentElement.classList.remove("dark")
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("平台用户信息统计页", () => {
  it("按规格 §6.1 展示公司账户、平台使用用户数与客户分布 TOP5", async () => {
    render(<PlatformUserStatsPage api={createApi(() => success(STATS))} />)

    expect(
      await screen.findByRole("heading", { level: 2, name: "用户信息统计" }),
    ).toBeInTheDocument()

    const accounts = document.querySelector('[data-slot="platform-user-accounts"]')
    expect(accounts).not.toBeNull()
    expect(within(accounts as HTMLElement).getByText("单位总数")).toBeInTheDocument()
    expect(within(accounts as HTMLElement).getByText("6")).toBeInTheDocument()
    for (const label of [
      "监理公司",
      "建设单位",
      "施工单位",
      "主管部门",
    ]) {
      expect(within(accounts as HTMLElement).getByText(label)).toBeInTheDocument()
    }

    const usage = document.querySelector('[data-slot="platform-user-usage"]')
    expect(usage).not.toBeNull()
    expect(within(usage as HTMLElement).getByText("14")).toBeInTheDocument()
    expect(within(usage as HTMLElement).getByText("12")).toBeInTheDocument()
    expect(
      within(usage as HTMLElement).getAllByText(/测试-监理公司[甲乙]（演示）/),
    ).toHaveLength(2)

    const customerTop = document.querySelector('[data-slot="platform-user-customer-top"]')
    expect(customerTop).not.toBeNull()
    expect(within(customerTop as HTMLElement).getAllByRole("listitem")).toHaveLength(2)
    expect(within(customerTop as HTMLElement).getByText("同一用户在不同公司分别计入成员数。")).toBeInTheDocument()
    expect(customerTop).not.toHaveTextContent("PC-19")
  })

  it("无数据时各统计块显示「暂无数据」空态并保留说明，不出现编造的 0 值卡片内容", async () => {
    render(<PlatformUserStatsPage api={createApi(() => success(EMPTY_STATS))} />)

    expect(await screen.findAllByText("暂无数据")).toHaveLength(3)

    const accounts = document.querySelector('[data-slot="platform-user-accounts"]') as HTMLElement
    expect(within(accounts).getByText("暂无数据")).toBeInTheDocument()
    expect(
      within(accounts).getByText("暂无已登记单位。"),
    ).toBeInTheDocument()

    const usage = document.querySelector('[data-slot="platform-user-usage"]') as HTMLElement
    expect(within(usage).getByText("暂无数据")).toBeInTheDocument()
    expect(within(usage).getByText("平台还没有任何用户账号。")).toBeInTheDocument()

    const customerTop = document.querySelector(
      '[data-slot="platform-user-customer-top"]',
    ) as HTMLElement
    expect(within(customerTop).getByText("暂无数据")).toBeInTheDocument()
    expect(
      within(customerTop).getByText("暂无监理公司。"),
    ).toBeInTheDocument()

    expect(screen.queryAllByText("单位总数")).toHaveLength(0)
  })

  it("加载失败显示错误态，点击重新加载后恢复", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(STATS))
    api.getPlatformUserStats
      .mockResolvedValueOnce({
        ok: false,
        error: new ApiError("统计服务暂不可用", {
          code: "DATABASE_UNAVAILABLE",
          status: 503,
          requestId: "req-test-1",
        }),
      })
      .mockResolvedValueOnce(success(STATS))

    render(<PlatformUserStatsPage api={api} />)

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("统计加载失败")
    expect(alert).toHaveTextContent("统计服务暂不可用")

    await user.click(within(alert).getByRole("button", { name: "重新加载" }))

    await waitFor(() => {
      expect(document.querySelector('[data-slot="platform-user-accounts"]')).not.toBeNull()
    })
    expect(api.getPlatformUserStats).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })
})