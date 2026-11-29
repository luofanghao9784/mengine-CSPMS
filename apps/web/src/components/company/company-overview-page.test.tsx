import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import type { CompanyOverview, CompanyOverviewProject } from "@/lib/api/company-overview"
import { OVERVIEW_METRIC_KEYS } from "@/lib/api/company-overview"
import { ApiError } from "@/lib/api/errors"

import { CompanyOverviewPage, type CompanyOverviewPageApi } from "./company-overview-page"

const PROJECT_A: CompanyOverviewProject = {
  id: "11111111-1111-4111-8111-111111111111",
  code: "DEMO-A-01",
  name: "演示项目-甲（测试）",
  status: "in_progress",
  startDate: "2026-01-01",
  endDate: null,
  daysSinceStart: 12,
  memberCount: 3,
  chiefSupervisor: {
    memberId: "22222222-2222-4222-8222-222222222222",
    displayName: "测试-总监甲（演示）",
  },
  positions: [
    { position: "chief_supervisor", displayName: "测试-总监甲（演示）" },
    { position: "prof_supervisor", displayName: "测试-专监甲（演示）" },
  ],
  partyCount: 2,
  pendingMetrics: [...OVERVIEW_METRIC_KEYS],
  siteLocation: null,
  supervisionLog: null,
  safetyLog: null,
  hazardousWorks: null,
  eventHandling: null,
  investmentProgress: null,
  contractAmount: null,
  constructionProgress: null,
  feeProgress: null,
  workerCount: null,
}

const PROJECT_B: CompanyOverviewProject = {
  ...PROJECT_A,
  id: "33333333-3333-4333-8333-333333333333",
  code: "DEMO-A-02",
  name: "演示项目-乙（测试）",
  status: "negotiating",
  startDate: "2026-05-01",
  daysSinceStart: 0,
  memberCount: 1,
  chiefSupervisor: null,
  positions: [{ position: "inspector", displayName: "测试-监理员甲（演示）" }],
  partyCount: 0,
}

function overviewData(projects: CompanyOverviewProject[] = [PROJECT_A, PROJECT_B]): CompanyOverview {
  return {
    tenant: { id: "44444444-4444-4444-8444-444444444444", name: "测试-监理公司甲（演示）" },
    counts: { negotiating: 1, inProgress: 1, closing: 0, total: 2 },
    projects,
    total: projects.length,
    page: 1,
    pageSize: 10,
  }
}

function success(data: CompanyOverview): ApiResult<CompanyOverview> {
  return { ok: true, data }
}

function createApi(
  handler: (query: Parameters<CompanyOverviewPageApi["listCompanyOverview"]>[0]) => ApiResult<CompanyOverview>,
): CompanyOverviewPageApi {
  return { listCompanyOverview: vi.fn(async (query) => handler(query)) }
}

beforeEach(() => {
  window.history.pushState({}, "", "/company/overview")
})

describe("公司首页项目总览：内容展示", () => {
  it("显示公司名、三态计数与项目卡片字段", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)

    expect(await screen.findByText("测试-监理公司甲（演示）")).toBeInTheDocument()
    const countCards = document.querySelectorAll('[data-slot="overview-count"]')
    expect(countCards).toHaveLength(4)
    expect(countCards[0]?.textContent).toContain("三态项目合计")
    expect(countCards[0]?.textContent).toContain("2")
    expect(countCards[1]?.textContent).toContain("商议中")
    expect(countCards[1]?.textContent).toContain("1")
    expect(countCards[2]?.textContent).toContain("进行中")
    expect(countCards[2]?.textContent).toContain("1")
    expect(countCards[3]?.textContent).toContain("结束申请中")
    expect(countCards[3]?.textContent).toContain("0")

    const projectCards = document.querySelectorAll('[data-slot="overview-project"]')
    expect(projectCards).toHaveLength(2)
    const first = projectCards[0] as HTMLElement
    expect(within(first).getByText("演示项目-甲（测试）")).toBeInTheDocument()
    expect(within(first).getByText("DEMO-A-01")).toBeInTheDocument()
    expect(within(first).getByText("进行中")).toBeInTheDocument()
    expect(within(first).getByText("已开工 12 天")).toBeInTheDocument()
    expect(within(first).getByText("3 人")).toBeInTheDocument()
    expect(within(first).getByText("2 家")).toBeInTheDocument()
    expect(within(first).getAllByText("测试-总监甲（演示）")).toHaveLength(2)
    expect(within(first).getByText("专业监理")).toBeInTheDocument()
    expect(within(first).getByText("测试-专监甲（演示）")).toBeInTheDocument()
    expect(within(first).queryByText("未指定")).not.toBeInTheDocument()
  })

  it("待接入指标只显示「待接入」，不渲染任何数字", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData([PROJECT_A])))} />)
    await screen.findByText("演示项目-甲（测试）")

    const metrics = document.querySelectorAll('[data-slot="pending-metric"]')
    expect(metrics).toHaveLength(10)
    for (const metric of metrics) {
      expect(metric.textContent).toContain("待接入")
      expect(metric.textContent).not.toMatch(/\d/u)
      expect(metric.getAttribute("title")).toMatch(/^待.+模块接入$/u)
    }
    const labels = [...metrics].map((metric) => metric.textContent ?? "")
    expect(labels).toEqual(
      expect.arrayContaining([
        expect.stringContaining("建设地点"),
        expect.stringContaining("监理日志"),
        expect.stringContaining("施工人数"),
        expect.stringContaining("监理合同金额"),
      ]),
    )
  })

  it("无项目时显示空状态，筛选后为空也有用例", async () => {
    render(
      <CompanyOverviewPage
        api={createApi(() =>
          success({
            ...overviewData([]),
            counts: { negotiating: 0, inProgress: 0, closing: 0, total: 0 },
            total: 0,
          }),
        )}
      />,
    )
    expect(await screen.findByText("暂无项目")).toBeInTheDocument()
    expect(
      screen.getByText("当前筛选条件下没有可见的三态项目，可调整筛选后重试。"),
    ).toBeInTheDocument()
  })
})

describe("公司首页项目总览：筛选与导航", () => {
  it("名称搜索与状态筛选都会带给接口，并回到第一页", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    fireEvent.change(screen.getByLabelText("项目名称"), { target: { value: " 演示项目 " } })
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "演示项目", page: 1 }),
      )
    })

    const trigger = screen.getByRole("combobox", { name: "项目状态" })
    trigger.focus()
    await user.keyboard("{Enter}")
    await user.keyboard("{ArrowDown}")
    await user.keyboard("{Enter}")
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "negotiating", page: 1 }),
      )
    })
  })

  it("点击项目名用应用内跳转进入 /projects/:pid/home", async () => {
    const user = userEvent.setup()
    render(<CompanyOverviewPage api={createApi(() => success(overviewData([PROJECT_A])))} />)
    const link = await screen.findByRole("link", { name: "演示项目-甲（测试）" })
    expect(link).toHaveAttribute("href", `/projects/${PROJECT_A.id}/home`)
    await user.click(link)
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PROJECT_A.id}/home`)
    })
  })
})

describe("公司首页项目总览：错误与重试", () => {
  it("接口失败显示错误状态，重试成功后恢复卡片", async () => {
    const user = userEvent.setup()
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: new ApiError("服务暂时不可用", {
          code: "DATABASE_UNAVAILABLE",
          status: 503,
          requestId: "req-demo",
        }),
      })
      .mockResolvedValueOnce(success(overviewData([PROJECT_A])))
    render(<CompanyOverviewPage api={{ listCompanyOverview: list }} />)

    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText("项目总览加载失败")).toBeInTheDocument()
    expect(within(alert).getByText("服务暂时不可用")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "重试" }))
    expect(await screen.findByText("演示项目-甲（测试）")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })
})