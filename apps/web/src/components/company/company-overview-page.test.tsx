import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import type { CompanyOverview, CompanyOverviewProject } from "@/lib/api/company-overview"
import { OVERVIEW_METRIC_KEYS } from "@/lib/api/company-overview"
import { ApiError } from "@/lib/api/errors"
import { stubCanvas2d, stubMatchMedia } from "@/test/motion-env"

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
  window.localStorage.clear()
  document.documentElement.classList.remove("dark")
  stubMatchMedia(false)
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("公司首页项目总览：内容展示", () => {
  it("显示公司名、三态计数与项目卡片字段", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)

    expect(await screen.findByText("测试-监理公司甲（演示）")).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "项目总览" })).toBeInTheDocument()
    expect(screen.getByRole("region", { name: "项目状态计数" })).toBeInTheDocument()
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
    expect(within(first).getByText("2026-01-01 至 未定")).toBeInTheDocument()
    expect(within(first).getByText("已开工 12 天")).toBeInTheDocument()
    expect(within(first).getByText("3 人")).toBeInTheDocument()
    expect(within(first).getByText("2 家")).toBeInTheDocument()
    expect(within(first).getAllByText("测试-总监甲（演示）")).toHaveLength(2)
    expect(within(first).getByText("专业监理")).toBeInTheDocument()
    expect(within(first).getByText("测试-专监甲（演示）")).toBeInTheDocument()
    expect(within(first).queryByText("未指定")).not.toBeInTheDocument()
  })

  it("待接入改成一块占位：只出现一次「待接入」，列出全部指标名且不渲染任何数字", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData([PROJECT_A])))} />)
    await screen.findByText("演示项目-甲（测试）")

    const placeholders = document.querySelectorAll('[data-slot="overview-pending"]')
    expect(placeholders).toHaveLength(1)
    const pending = placeholders[0] as HTMLElement
    expect(within(pending).getByText("10 项指标待接入")).toBeInTheDocument()
    expect(within(pending).getByText("对应模块产生数据后自动汇总")).toBeInTheDocument()

    const metrics = pending.querySelectorAll('[data-slot="pending-metric"]')
    expect(metrics).toHaveLength(10)
    for (const metric of metrics) {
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
    // 占位里只有标题这一次「待接入」，不再逐行重复。
    expect((pending.textContent ?? "").match(/待接入/gu)).toHaveLength(1)
    expect(pending.querySelectorAll('[data-slot="overview-metric-value"]')).toHaveLength(0)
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

describe("公司首页项目总览：装饰层不拦截指针", () => {
  it("正向（回归）：点阵包裹层、光晕与渐变线全部 pointer-events-none 且 aria-hidden", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("测试-监理公司甲（演示）")

    const decorative = Array.from(
      document.querySelectorAll(
        '[data-slot="overview-hero-backdrop"], [data-slot="overview-backdrop"], ' +
          '[data-slot="overview-hero-dotgrid-mask"], [data-slot="overview-backdrop-dotgrid-mask"]',
      ),
    )
    expect(decorative).toHaveLength(4)
    for (const layer of decorative) {
      expect(layer).toHaveClass("pointer-events-none")
      expect(layer).toHaveAttribute("aria-hidden", "true")
    }

    const decorations = document.querySelectorAll(
      '[data-slot="overview-hero-backdrop"] > span, [data-slot="overview-backdrop"] > span',
    )
    expect(decorations).toHaveLength(5)
    for (const decoration of decorations) {
      expect(decoration).toHaveClass("pointer-events-none")
      expect(decoration).toHaveAttribute("aria-hidden", "true")
    }
  })
})

describe("公司首页项目总览：统计与进度", () => {
  it("比例条按状态数 / 三态合计计算，total 为 0 时为 0", async () => {
    render(
      <CompanyOverviewPage
        api={createApi(() =>
          success({
            ...overviewData(),
            counts: { negotiating: 0, inProgress: 2, closing: 1, total: 4 },
          }),
        )}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    const width = (key: string) =>
      (document.querySelector(
        `[data-slot="overview-ratio-fill"][data-count-key="${key}"]`,
      ) as HTMLElement | null)?.style.width

    expect(width("total")).toBe("100%")
    expect(width("inProgress")).toBe("50%")
    expect(width("closing")).toBe("25%")
    expect(width("negotiating")).toBe("0%")
  })

  it("有结束日期时显示周期进度条，没有结束日期时不显示", async () => {
    const withEnd: CompanyOverviewProject = {
      ...PROJECT_A,
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      daysSinceStart: 15,
    }
    render(
      <CompanyOverviewPage
        api={createApi(() => success(overviewData([withEnd, PROJECT_B])))}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    const cards = document.querySelectorAll('[data-slot="overview-project"]')
    const firstFill = cards[0]?.querySelector<HTMLElement>('[data-slot="overview-period-fill"]')
    expect(firstFill?.style.width).toBe("50%")
    expect(
      (cards[1] as HTMLElement).querySelector('[data-slot="overview-period-fill"]'),
    ).toBeNull()
  })

  it("减少动态效果：计数直接是终值，入场、比例条与骨架不播放动画", async () => {
    stubMatchMedia(true)
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

    const values = document.querySelectorAll('[data-slot="overview-count-value"]')
    expect(values).toHaveLength(4)
    expect(values[0]?.firstElementChild?.textContent).toBe("2")
    expect(values[1]?.firstElementChild?.textContent).toBe("1")
    expect(values[3]?.firstElementChild?.textContent).toBe("0")
    expect(document.querySelector(".overview-enter")).toBeNull()
    expect(document.querySelector(".overview-grow")).toBeNull()
    expect(document.querySelector(".overview-shimmer")).toBeNull()
  })
})

describe("公司首页项目总览：筛选与导航", () => {
  it("名称搜索与状态筛选都会带给接口，并回到第一页", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    const nameInput = screen.getByLabelText("项目名称")
    await user.clear(nameInput)
    await user.type(nameInput, "  演示项目 ")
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

  it("无权限 403：显示错误态，不渲染项目卡与公司名", async () => {
    render(
      <CompanyOverviewPage
        api={createApi(() => ({
          ok: false,
          error: new ApiError("没有访问权限", {
            code: "FORBIDDEN",
            status: 403,
            requestId: "req-demo-403",
          }),
        }))}
      />,
    )

    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText("项目总览加载失败")).toBeInTheDocument()
    expect(within(alert).getByText("没有访问权限")).toBeInTheDocument()
    expect(screen.queryByText("测试-监理公司甲（演示）")).not.toBeInTheDocument()
    expect(document.querySelectorAll('[data-slot="overview-project"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-slot="overview-count"]')).toHaveLength(0)
  })
})