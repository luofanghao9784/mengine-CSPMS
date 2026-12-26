import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ApiResult } from "@/lib/api/client"
import type {
  CompanyOverview,
  CompanyOverviewProject,
  CompanyOverviewTrend,
} from "@/lib/api/company-overview"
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
  recordTotal: 1234,
  siteLocation: "演示建设地点-甲（测试）",
  constructionProgress: "53.70",
  investmentProgress: null,
  hazards: { total: 3, active: 2 },
  events: { handled: 5, pending: 1 },
  workers: {
    count: 12,
    trend: Array.from({ length: 12 }, (_, index) => index),
  },
  supervisionLog: 0,
  safetyLog: 0,
  contractAmount: null,
  supervisionFeeProgress: "1234567.5",
}

const PROJECT_B: CompanyOverviewProject = {
  ...PROJECT_A,
  id: "33333333-3333-4333-8333-333333333333",
  code: "DEMO-A-02",
  name: "演示项目-乙（测试）",
  status: "closing",
  startDate: "2026-05-01",
  daysSinceStart: 0,
  memberCount: 1,
  chiefSupervisor: null,
  positions: [{ position: "inspector", displayName: "测试-监理员甲（演示）" }],
  partyCount: 0,
  siteLocation: null,
  constructionProgress: "0.00",
  investmentProgress: "20.00",
  hazards: { total: 0, active: 0 },
  events: { handled: 0, pending: 0 },
  workers: { count: 0, trend: Array.from({ length: 12 }, () => 0) },
}

function trendPoints(): CompanyOverviewTrend["points"] {
  return Array.from({ length: 12 }, (_, index) => ({
    date: `2026-07-${String(index + 1).padStart(2, "0")}`,
    inProgress: index + 1,
    closing: index,
    total: index * 2 + 1,
  }))
}

const TREND: CompanyOverviewTrend = {
  points: trendPoints(),
  delta: { inProgress: 2, closing: -1, total: 1 },
}

function overviewData(projects: CompanyOverviewProject[] = [PROJECT_A, PROJECT_B]): CompanyOverview {
  return {
    tenant: { id: "44444444-4444-4444-8444-444444444444", name: "测试-监理公司甲（演示）" },
    counts: { inProgress: 1, closing: 1, total: 2 },
    trend: TREND,
    projects,
    total: projects.length,
    page: 1,
    pageSize: 6,
  }
}

function success(data: CompanyOverview): ApiResult<CompanyOverview> {
  return { ok: true, data }
}

type FeeProgressResult = { supervisionFeeProgress: string | null }

function feeProgressSuccess(value: string | null): ApiResult<FeeProgressResult> {
  return { ok: true, data: { supervisionFeeProgress: value } }
}

function feeProgressError(message: string, status: number): ApiResult<FeeProgressResult> {
  return {
    ok: false,
    error: new ApiError(message, {
      code: status === 400 ? "INVALID_REQUEST" : "FORBIDDEN",
      status,
      requestId: `req-demo-${status}`,
    }),
  }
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
  it("显示未结束项目计数与项目卡片字段，不重复显示公司名", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)

    expect(screen.queryByText("正在读取公司信息…")).not.toBeInTheDocument()
    await screen.findByText("演示项目-甲（测试）")
    expect(screen.queryByText("测试-监理公司甲（演示）")).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "项目总览" })).toBeInTheDocument()
    expect(screen.getByRole("region", { name: "项目状态计数" })).toBeInTheDocument()
    const countCards = document.querySelectorAll('[data-slot="overview-count"]')
    expect(countCards).toHaveLength(3)
    expect(countCards[0]?.textContent).toContain("未结束项目合计")
    expect(countCards[0]?.textContent).toContain("2")
    expect(countCards[1]?.textContent).toContain("进行中")
    expect(countCards[1]?.textContent).toContain("1")
    expect(countCards[2]?.textContent).toContain("结束申请中")
    expect(countCards[2]?.textContent).toContain("1")

    const projectCards = document.querySelectorAll('[data-slot="overview-project"]')
    expect(projectCards).toHaveLength(2)
    const first = projectCards[0] as HTMLElement
    expect(within(first).getByText("演示项目-甲（测试）")).toBeInTheDocument()
    expect(within(first).queryByText("DEMO-A-01")).not.toBeInTheDocument()
    expect(within(first).getByText("进行中")).toBeInTheDocument()
    expect(within(first).getByText("2026-01-01 至 未定")).toBeInTheDocument()
    expect(within(first).getByText("已开工 12 天")).toBeInTheDocument()
    expect(within(first).getByText("3 人")).toBeInTheDocument()
    expect(within(first).getByText("2 家")).toBeInTheDocument()
    expect(within(first).getAllByText("测试-总监甲（演示）")).toHaveLength(1)
    expect(within(first).getByText("专业监理")).toBeInTheDocument()
    expect(within(first).getByText("测试-专监甲（演示）")).toBeInTheDocument()
    expect(within(first).queryByText("未指定")).not.toBeInTheDocument()
  })

  it("项目卡显示建设/投资圆环、建设地点与归档日志；null 显示未填，0 显示 0%", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

    const cards = document.querySelectorAll('[data-slot="overview-project"]')
    expect(cards).toHaveLength(2)
    const first = cards[0] as HTMLElement
    const second = cards[1] as HTMLElement

    const firstConstruction = within(first).getByText("建设进度").closest(
      '[data-slot="overview-progress"]',
    )
    expect(firstConstruction).toHaveAttribute("data-progress-kind", "construction")
    expect(firstConstruction).toHaveAttribute("data-has-value", "true")
    expect(firstConstruction).toHaveTextContent("54%")

    const firstInvestment = within(first).getByText("投资进度").closest(
      '[data-slot="overview-progress"]',
    )
    expect(firstInvestment).toHaveAttribute("data-has-value", "false")
    expect(within(firstInvestment as HTMLElement).getByText("未填")).toBeInTheDocument()
    expect(
      firstInvestment?.querySelector('[data-slot="overview-progress-value"]'),
    ).toBeNull()

    const secondConstruction = within(second).getByText("建设进度").closest(
      '[data-slot="overview-progress"]',
    )
    expect(secondConstruction).toHaveTextContent("0%")

    expect(within(first).getByText("演示建设地点-甲（测试）")).toBeInTheDocument()
    expect(second.querySelector('[data-metric="siteLocation"]')).toHaveTextContent("未填")
    expect(second.querySelector('[data-metric="contractAmount"]')).toHaveTextContent("未填")
    expect(first.querySelector('[data-metric="recordTotal"]')).toHaveTextContent("填写记录总条数1,234")

    const logs = first.querySelectorAll(
      '[data-metric="supervisionLog"], [data-metric="safetyLog"]',
    )
    expect(logs).toHaveLength(2)
    for (const log of logs) {
      expect(log.textContent).not.toContain("待接入")
      expect(log.textContent).toContain("0/12天")
    }

    const hazards = first.querySelector('[data-metric="hazards"]')
    expect(hazards?.textContent).toContain("3")
    expect(hazards?.textContent).toContain("项")
    expect(hazards?.textContent).toContain("2 在施")

    const events = first.querySelector('[data-metric="events"]')
    expect(events?.textContent).toContain("5")
    expect(events?.textContent).toContain("已处理")
    expect(events?.textContent).toContain("1 待办")

    const workers = first.querySelector('[data-metric="workers"]')
    expect(workers?.textContent).toContain("12")
    expect(workers?.textContent).toContain("近 12 周")
    expect(workers?.querySelector('[data-slot="overview-worker-sparkline"]')).not.toBeNull()

    expect(within(first).getByText("监理合同金额")).toBeInTheDocument()
    expect(within(first).getByText("监理费进度款")).toBeInTheDocument()

    const feeProgress = first.querySelector('[data-metric="feeProgress"]')
    expect(feeProgress?.textContent).toContain("¥1,234,567.50")
    expect(feeProgress?.textContent).toContain("¥")
    expect(feeProgress?.textContent).not.toContain("待接入")
    expect(feeProgress?.getAttribute("class")).toContain(
      "dark:hover:bg-accent",
    )

    // 0 也是有效值：不能被当成空值显示成「—」。
    const secondHazards = second.querySelector('[data-metric="hazards"]')
    expect(secondHazards?.textContent).toContain("0")
    expect(secondHazards?.textContent).toContain("项")
    expect(secondHazards?.textContent).toContain("无在施")
    const secondEvents = second.querySelector('[data-metric="events"]')
    expect(secondEvents?.textContent).toContain("0")
    expect(secondEvents?.textContent).toContain("已处理")
    expect(secondEvents?.textContent).not.toContain("待办")
    const secondWorkers = second.querySelector('[data-metric="workers"]')
    expect(secondWorkers?.textContent).toContain("0")
    expect(secondWorkers?.textContent).toContain("人")

    expect(document.querySelectorAll('[data-slot="overview-pending"]')).toHaveLength(0)
    expect(screen.queryByText(/项指标待接入/u)).not.toBeInTheDocument()
  })

  it("进度圈：百分比在圈正中放大显示，底轨与进度弧加粗，未填不是 0%", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

    const cards = document.querySelectorAll('[data-slot="overview-project"]')
    const first = cards[0] as HTMLElement
    const second = cards[1] as HTMLElement

    const construction = within(first).getByText("建设进度").closest(
      '[data-slot="overview-progress"]',
    )
    const ring = construction?.querySelector('[data-slot="overview-progress-ring"]')
    expect(ring).not.toBeNull()

    const track = construction?.querySelector('[data-slot="overview-progress-track"]')
    expect(track).not.toBeNull()
    expect(track).toHaveAttribute("stroke-width", "7")
    // 底轨比旧版 4px 更粗，且浅色/深色都用了更明显的颜色。
    expect(track?.getAttribute("class")).toContain("stroke-ink-200")
    expect(track?.getAttribute("class")).toContain("dark:stroke-white/[0.16]")

    const arc = construction?.querySelector('[data-slot="overview-progress-value"]')
    expect(arc).not.toBeNull()
    expect(arc).toHaveAttribute("stroke-width", "7")
    expect(arc?.getAttribute("stroke-dasharray")).toBeTruthy()
    expect(arc?.getAttribute("stroke-dashoffset")).toBeTruthy()

    const center = ring?.querySelector('[data-slot="overview-progress-center"]')
    expect(center).toHaveAttribute("data-has-value", "true")
    expect(center).toHaveTextContent("54%")
    expect(center?.querySelector("b")?.textContent).toBe("54")

    // 0 是有效值：圈正中显示 0%，不是「未填」。
    const secondConstruction = within(second).getByText("建设进度").closest(
      '[data-slot="overview-progress"]',
    )
    const secondCenter = secondConstruction?.querySelector(
      '[data-slot="overview-progress-center"]',
    )
    expect(secondCenter).toHaveAttribute("data-has-value", "true")
    expect(secondCenter).toHaveTextContent("0%")
    expect(secondCenter?.querySelector("b")?.textContent).toBe("0")
    expect(secondConstruction?.querySelector('[data-slot="overview-progress-value"]')).not.toBeNull()

    // 无数据：圈内显示「未填」占位，没有进度弧，也不冒充 0%。
    const investment = within(first).getByText("投资进度").closest(
      '[data-slot="overview-progress"]',
    )
    const investmentCenter = investment?.querySelector(
      '[data-slot="overview-progress-center"]',
    )
    expect(investment).toHaveAttribute("data-has-value", "false")
    expect(investmentCenter).toHaveAttribute("data-has-value", "false")
    expect(investmentCenter).toHaveTextContent("未填")
    expect(investmentCenter).not.toHaveTextContent("0%")
    expect(investment?.querySelector('[data-slot="overview-progress-value"]')).toBeNull()
  })

  it("无项目且未筛选时只显示空状态标题", async () => {
    render(
      <CompanyOverviewPage
        api={createApi(() =>
          success({
            ...overviewData([]),
            counts: { inProgress: 0, closing: 0, total: 0 },
            total: 0,
          }),
        )}
      />,
    )
    expect(await screen.findByText("暂无未结束的项目")).toBeInTheDocument()
    expect(
      screen.queryByText("当前筛选条件下没有可见的未结束项目，可调整筛选后重试。"),
    ).not.toBeInTheDocument()
  })
})

describe("公司首页项目总览：监理费进度款", () => {
  const MANAGE = new Set(["company.project.manage"])
  const READONLY = new Set(["company.project.view"])

  function feeMetric(container: ParentNode = document): HTMLElement {
    const metric = container.querySelector('[data-metric="feeProgress"]')
    expect(metric).not.toBeNull()
    return metric as HTMLElement
  }

  it("显示人民币符号、千分位和两位小数，不再出现该指标的「待接入」", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData([PROJECT_A])))} />)
    await screen.findByText("演示项目-甲（测试）")

    const metric = feeMetric()
    expect(within(metric).getByText("¥1,234,567.50")).toBeInTheDocument()
    expect(metric.textContent).toContain("¥")
    expect(metric.textContent).not.toContain("待接入")
    expect(metric.getAttribute("class")).toContain(
      "dark:hover:bg-accent",
    )
  })

  it("未填（null）显示未填，1234.50 显示 ¥1,234.50", async () => {
    const { unmount } = render(
      <CompanyOverviewPage
        api={createApi(() =>
          success(overviewData([{ ...PROJECT_A, supervisionFeeProgress: null }])),
        )}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")
    expect(within(feeMetric()).getByText("未填")).toBeInTheDocument()
    expect(feeMetric().textContent).not.toContain("待接入")
    unmount()

    render(
      <CompanyOverviewPage
        api={createApi(() =>
          success(overviewData([{ ...PROJECT_A, supervisionFeeProgress: "1234.50" }])),
        )}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")
    expect(within(feeMetric()).getByText("¥1,234.50")).toBeInTheDocument()
  })

  it("管理员点击修改后回车保存，PATCH 十进制字符串并立即回显", async () => {
    const user = userEvent.setup()
    const update = vi.fn(async () => feeProgressSuccess("7654321.50"))
    render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() => success(overviewData([PROJECT_A]))),
          updateSupervisionFeeProgress: update,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    const metric = feeMetric()
    expect(within(metric).getByText("点击修改")).toBeInTheDocument()
    await user.click(within(metric).getByText("点击修改"))

    const input = within(metric).getByRole("textbox", { name: "监理费进度款" })
    expect(input).toHaveValue("1234567.5")
    await user.clear(input)
    await user.type(input, "7654321.5{Enter}")

    await waitFor(() => {
      expect(update).toHaveBeenCalledWith(PROJECT_A.id, {
        supervisionFeeProgress: "7654321.5",
      })
    })
    await waitFor(() => {
      expect(within(metric).getByText("¥7,654,321.50")).toBeInTheDocument()
    })
    expect(within(metric).queryByRole("textbox")).not.toBeInTheDocument()
    // 回车保存后输入框卸载会触发 blur，不能因此再发一次 PATCH。
    expect(update).toHaveBeenCalledTimes(1)
  })

  it("值没变时不发请求（含显示 0 时再保存 0）", async () => {
    const user = userEvent.setup()
    const update = vi.fn(async () => feeProgressSuccess("0.00"))
    const { unmount } = render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() => success(overviewData([PROJECT_A]))),
          updateSupervisionFeeProgress: update,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    const metric = feeMetric()
    await user.click(within(metric).getByText("点击修改"))
    await user.keyboard("{Enter}")
    expect(update).not.toHaveBeenCalled()
    expect(within(metric).queryByRole("textbox")).not.toBeInTheDocument()
    unmount()

    render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() =>
            success(overviewData([{ ...PROJECT_A, supervisionFeeProgress: "0.00" }])),
          ),
          updateSupervisionFeeProgress: update,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")
    await user.click(within(feeMetric()).getByText("点击修改"))
    const input = within(feeMetric()).getByRole("textbox", { name: "监理费进度款" })
    expect(input).toHaveValue("0")
    await user.type(input, "0{Enter}")
    expect(update).not.toHaveBeenCalled()
  })

  it("空输入按 0 处理：当前非 0 时提交 0.00，当前已是 0 时不请求", async () => {
    const user = userEvent.setup()
    const update = vi.fn(async () => feeProgressSuccess("0.00"))
    const { unmount } = render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() => success(overviewData([PROJECT_A]))),
          updateSupervisionFeeProgress: update,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    await user.click(within(feeMetric()).getByText("点击修改"))
    const input = within(feeMetric()).getByRole("textbox", { name: "监理费进度款" })
    await user.clear(input)
    await user.keyboard("{Enter}")
    await waitFor(() => {
      expect(update).toHaveBeenCalledWith(PROJECT_A.id, { supervisionFeeProgress: "0.00" })
    })
    await waitFor(() => {
      expect(within(feeMetric()).getByText("¥0.00")).toBeInTheDocument()
    })
    expect(within(feeMetric()).queryByRole("textbox")).not.toBeInTheDocument()
    // 空输入提交 0.00 同样会关闭输入框并触发 blur，也只应请求一次。
    expect(update).toHaveBeenCalledTimes(1)
    unmount()

    const zeroUpdate = vi.fn(async () => feeProgressSuccess("0.00"))
    render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() =>
            success(overviewData([{ ...PROJECT_A, supervisionFeeProgress: "0.00" }])),
          ),
          updateSupervisionFeeProgress: zeroUpdate,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")
    await user.click(within(feeMetric()).getByText("点击修改"))
    const zeroInput = within(feeMetric()).getByRole("textbox", { name: "监理费进度款" })
    await user.clear(zeroInput)
    await user.keyboard("{Enter}")
    expect(zeroUpdate).not.toHaveBeenCalled()
  })

  it("非法输入给行内提示且不请求；Esc 取消并清掉错误", async () => {
    const user = userEvent.setup()
    const update = vi.fn(async () => feeProgressSuccess("1"))
    render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() => success(overviewData([PROJECT_A]))),
          updateSupervisionFeeProgress: update,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    for (const invalid of ["1.234", "-1", "abc", ".5", "5.", "1e3", "   ", "1000000000000"]) {
      await user.click(within(feeMetric()).getByText("点击修改"))
      const input = within(feeMetric()).getByRole("textbox", { name: "监理费进度款" })
      await user.clear(input)
      await user.type(input, invalid)
      await user.keyboard("{Enter}")
      const alert = within(feeMetric()).getByRole("alert")
      expect(alert.textContent).toMatch(/请输入有效金额|金额不能超过/u)
      expect(update).not.toHaveBeenCalled()
      await user.keyboard("{Escape}")
      expect(within(feeMetric()).queryByRole("alert")).not.toBeInTheDocument()
      expect(within(feeMetric()).getByText("¥1,234,567.50")).toBeInTheDocument()
    }
  })

  it("保存失败回滚显示并给出错误提示（403 / 400）", async () => {
    const user = userEvent.setup()
    for (const status of [403, 400]) {
      const update = vi.fn(async () => feeProgressError("保存失败（测试）", status))
      const { unmount } = render(
        <CompanyOverviewPage
          permissions={MANAGE}
          api={{
            ...createApi(() => success(overviewData([PROJECT_A]))),
            updateSupervisionFeeProgress: update,
          }}
        />,
      )
      await screen.findByText("演示项目-甲（测试）")

      await user.click(within(feeMetric()).getByText("点击修改"))
      const input = within(feeMetric()).getByRole("textbox", { name: "监理费进度款" })
      await user.clear(input)
      await user.type(input, "99{Enter}")
      await waitFor(() => {
        expect(within(feeMetric()).getByRole("alert")).toHaveTextContent("保存失败（测试）")
      })
      expect(within(feeMetric()).getByText("¥1,234,567.50")).toBeInTheDocument()
      expect(update).toHaveBeenCalledTimes(1)
      unmount()
    }
  })

  it("保存中忽略再次提交", async () => {
    const user = userEvent.setup()
    let resolveUpdate: ((result: ApiResult<FeeProgressResult>) => void) | undefined
    const pending = new Promise<ApiResult<FeeProgressResult>>((resolve) => {
      resolveUpdate = resolve
    })
    const update = vi.fn(() => pending)
    render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() => success(overviewData([PROJECT_A]))),
          updateSupervisionFeeProgress: update,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    await user.click(within(feeMetric()).getByText("点击修改"))
    const input = within(feeMetric()).getByRole("textbox", { name: "监理费进度款" })
    await user.clear(input)
    await user.type(input, "5")
    fireEvent.keyDown(input, { key: "Enter" })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(update).toHaveBeenCalledTimes(1)
    expect(input).toBeDisabled()

    await act(async () => {
      resolveUpdate?.(feeProgressSuccess("5.00"))
      await pending
    })
    await waitFor(() => {
      expect(within(feeMetric()).getByText("¥5.00")).toBeInTheDocument()
    })
  })

  it("回车保存期间随后失焦也只请求一次", async () => {
    const user = userEvent.setup()
    let resolveUpdate: ((result: ApiResult<FeeProgressResult>) => void) | undefined
    const pending = new Promise<ApiResult<FeeProgressResult>>((resolve) => {
      resolveUpdate = resolve
    })
    const update = vi.fn(() => pending)
    render(
      <CompanyOverviewPage
        permissions={MANAGE}
        api={{
          ...createApi(() => success(overviewData([PROJECT_A]))),
          updateSupervisionFeeProgress: update,
        }}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")

    await user.click(within(feeMetric()).getByText("点击修改"))
    const input = within(feeMetric()).getByRole("textbox", { name: "监理费进度款" })
    await user.clear(input)
    await user.type(input, "5")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(update).toHaveBeenCalledTimes(1)

    // 请求未完成时的失焦不能绕开防重入再发一次。
    fireEvent.blur(input)
    expect(update).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveUpdate?.(feeProgressSuccess("5.00"))
      await pending
    })
    await waitFor(() => {
      expect(within(feeMetric()).getByText("¥5.00")).toBeInTheDocument()
    })
    expect(update).toHaveBeenCalledTimes(1)
  })

  it("非管理员（普通/只读权限集）没有「点击修改」，点击不会进入输入态", async () => {
    const user = userEvent.setup()
    for (const permissions of [new Set<string>(), READONLY]) {
      const { unmount } = render(
        <CompanyOverviewPage
          permissions={permissions}
          api={createApi(() => success(overviewData([PROJECT_A])))}
        />,
      )
      await screen.findByText("演示项目-甲（测试）")

      const metric = feeMetric()
      expect(within(metric).queryByText("点击修改")).not.toBeInTheDocument()
      expect(metric.getAttribute("class")).not.toContain("cursor-pointer")
      await user.click(metric)
      expect(within(metric).queryByRole("textbox")).not.toBeInTheDocument()
      expect(within(metric).getByText("¥1,234,567.50")).toBeInTheDocument()
      unmount()
    }
  })
})

describe("公司首页项目总览：切换公司（租户）", () => {
  const MANAGE = new Set(["company.project.manage"])
  const READONLY = new Set(["company.project.view"])

  it("租户 ID 变化后重新取数，上一家的项目与编辑入口不再显示", async () => {
    let tenantId = "tenant-a"
    const list = vi.fn(async () =>
      tenantId === "tenant-a"
        ? success(overviewData([PROJECT_A]))
        : success({
            ...overviewData([{ ...PROJECT_B, supervisionFeeProgress: "7654321.5" }]),
            tenant: { id: "tenant-b", name: "测试-监理公司乙（演示）" },
          }),
    )
    const api = { listCompanyOverview: list }
    const { rerender } = render(
      <CompanyOverviewPage api={api} permissions={MANAGE} tenantId="tenant-a" />,
    )

    expect(await screen.findByText("演示项目-甲（测试）")).toBeInTheDocument()
    expect(screen.getByText("¥1,234,567.50")).toBeInTheDocument()
    expect(screen.getByText("点击修改")).toBeInTheDocument()

    tenantId = "tenant-b"
    rerender(<CompanyOverviewPage api={api} permissions={READONLY} tenantId="tenant-b" />)

    expect(await screen.findByText("演示项目-乙（测试）")).toBeInTheDocument()
    expect(screen.queryByText("测试-监理公司乙（演示）")).not.toBeInTheDocument()
    expect(screen.queryByText("演示项目-甲（测试）")).not.toBeInTheDocument()
    expect(screen.getByText("¥7,654,321.50")).toBeInTheDocument()
    expect(screen.queryByText("点击修改")).not.toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)
  })
})

describe("公司首页项目总览：装饰层不拦截指针", () => {
  it("正向（回归）：点阵包裹层、光晕与渐变线全部 pointer-events-none 且 aria-hidden", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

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

describe("公司首页项目总览：浅色氛围层", () => {
  it("浅色层 aria-hidden 且不拦截指针，点阵遮罩与两团光晕和深色层同位置同尺寸", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

    const light = document.querySelector('[data-slot="overview-backdrop-light"]')
    expect(light).not.toBeNull()
    expect(light).toHaveAttribute("aria-hidden", "true")
    expect(light).toHaveClass("pointer-events-none", "dark:hidden")

    const mask = light?.querySelector('[data-slot="overview-backdrop-light-dotgrid-mask"]')
    expect(mask).toHaveAttribute("aria-hidden", "true")
    expect(mask).toHaveClass("pointer-events-none")
    expect(mask?.className).toContain(
      "[mask-image:radial-gradient(ellipse_80%_70%_at_40%_30%,black,transparent)]",
    )
    expect(light?.querySelector("canvas")).not.toBeNull()

    const glows = light?.querySelectorAll('[data-slot="overview-backdrop-light-glow"]') ?? []
    expect(glows).toHaveLength(2)
    const left = glows[0] as HTMLElement
    const right = glows[1] as HTMLElement
    expect(left).toHaveClass("-bottom-48", "-left-24", "size-[560px]", "blur-[120px]")
    expect(right).toHaveClass("-top-52", "-right-28", "size-[480px]", "blur-[120px]")
    expect(right).toHaveClass("overview-ambience-breathe")
    expect(left).not.toHaveClass("overview-ambience-breathe")
    for (const glow of glows) {
      expect(glow).toHaveClass("pointer-events-none")
      expect(glow).toHaveAttribute("aria-hidden", "true")
    }

    // 深色层原样保留：仍是 hidden dark:block + 两个光晕；本版让深色光晕也参与呼吸。
    const dark = document.querySelector('[data-slot="overview-backdrop"]')
    expect(dark).toHaveClass("hidden", "dark:block")
    expect(dark?.querySelectorAll(":scope > span")).toHaveLength(2)
    const darkGlows = dark?.querySelectorAll('[data-slot="overview-backdrop-glow"]') ?? []
    expect(darkGlows).toHaveLength(2)
    for (const glow of darkGlows) {
      expect(glow).toHaveClass("overview-ambience-breathe")
    }
  })

  it("减少动态效果：浅色与深色光晕都不挂呼吸动画类", async () => {
    stubMatchMedia(true)
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

    const right = document.querySelector(
      '[data-slot="overview-backdrop-light-glow"][data-glow="right"]',
    )
    expect(right).not.toBeNull()
    expect(right).not.toHaveClass("overview-ambience-breathe")

    const darkGlows = document.querySelectorAll('[data-slot="overview-backdrop-glow"]')
    expect(darkGlows).toHaveLength(2)
    for (const glow of darkGlows) {
      expect(glow).not.toHaveClass("overview-ambience-breathe")
    }
  })
})

describe("公司首页项目总览：统计与进度", () => {
  it("统计卡显示「近 3 月」增量与纯 SVG 趋势线；没有 trend 时不画线", async () => {
    const { unmount } = render(
      <CompanyOverviewPage api={createApi(() => success(overviewData()))} />,
    )
    await screen.findByText("演示项目-甲（测试）")

    const statCards = document.querySelectorAll('[data-slot="overview-count"]')
    expect(statCards).toHaveLength(3)
    expect(statCards[0]?.textContent).toContain("近 3 月")
    expect(statCards[0]?.textContent).toContain("+1")
    expect(statCards[1]?.textContent).toContain("+2")
    expect(statCards[2]?.textContent).toContain("−1")
    expect(document.querySelectorAll('[data-slot="overview-sparkline"]')).toHaveLength(3)
    for (const line of document.querySelectorAll('[data-slot="overview-sparkline-line"]')) {
      expect(line.getAttribute("d")).toMatch(/^M/u)
    }
    unmount()

    render(
      <CompanyOverviewPage
        api={createApi(() => success({ ...overviewData(), trend: undefined }))}
      />,
    )
    await screen.findByText("演示项目-甲（测试）")
    expect(document.querySelectorAll('[data-slot="overview-sparkline"]')).toHaveLength(0)
    expect(screen.queryByText(/近 3 月/u)).not.toBeInTheDocument()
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
    // 无结束日期：底轨仍在，只是不画填充。
    expect(
      (cards[1] as HTMLElement).querySelector('[data-slot="overview-period-track"]'),
    ).not.toBeNull()
    expect(
      (cards[1] as HTMLElement).querySelector('[data-slot="overview-period-fill"]'),
    ).toBeNull()
  })

  it("减少动态效果：计数直接是终值，入场、比例条与骨架不播放动画", async () => {
    stubMatchMedia(true)
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

    const values = document.querySelectorAll('[data-slot="overview-count-value"]')
    expect(values).toHaveLength(3)
    expect(values[0]?.firstElementChild?.textContent).toBe("2")
    expect(values[1]?.firstElementChild?.textContent).toBe("1")
    expect(values[2]?.firstElementChild?.textContent).toBe("1")
    expect(document.querySelector(".overview-enter")).toBeNull()
    expect(document.querySelector(".overview-grow")).toBeNull()
    expect(document.querySelector(".overview-shimmer")).toBeNull()
  })
})

describe("公司首页项目总览：筛选与导航", () => {
  it("状态分段按钮与下拉联动、清除筛选，并显示接口返回的总数与本页数", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    expect(screen.getByText("共 2 个项目 · 本页 2 个")).toBeInTheDocument()
    const clear = screen.getByRole("button", { name: "重置" })
    expect(clear).toBeEnabled()

    // 无筛选时「重置」仍可点，但只是空操作：不重新请求、不改状态。
    const callsBefore = (api.listCompanyOverview as ReturnType<typeof vi.fn>).mock.calls.length
    await user.click(clear)
    expect((api.listCompanyOverview as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      callsBefore,
    )

    const inProgress = screen.getByRole("button", { name: "进行中" })
    expect(inProgress).toHaveAttribute("aria-pressed", "false")
    await user.click(inProgress)
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "in_progress", page: 1 }),
      )
    })
    expect(inProgress).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByText("筛选出 2 个项目")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "清除筛选" }))
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: undefined, q: undefined, page: 1 }),
      )
    })
    expect(screen.getByRole("button", { name: "重置" })).toBeEnabled()
  })

  it("点击头图「进行中」统计卡：按 in_progress 请求，分段与下拉同步，卡片选中", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    const counts = screen.getByRole("region", { name: "项目状态计数" })
    const inProgressCard = within(counts).getByRole("button", { name: /进行中/u })
    const totalCard = within(counts).getByRole("button", { name: /未结束项目合计/u })
    expect(inProgressCard.tagName).toBe("BUTTON")
    expect(inProgressCard).toHaveAttribute("aria-pressed", "false")
    expect(totalCard).toHaveAttribute("aria-pressed", "true")

    await user.click(inProgressCard)
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "in_progress", page: 1 }),
      )
    })

    // 请求期间统计卡会切到骨架再重建，断言必须重新取当前节点。
    const countsAfter = screen.getByRole("region", { name: "项目状态计数" })
    expect(within(countsAfter).getByRole("button", { name: /进行中/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(within(countsAfter).getByRole("button", { name: /未结束项目合计/u })).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    const segments = screen.getByRole("group", { name: "项目状态快捷筛选" })
    expect(within(segments).getByRole("button", { name: "进行中" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(screen.getByRole("combobox", { name: "项目状态" })).toHaveTextContent("进行中")
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("status")).toBe("in_progress")
    })
  })

  it("点击「未结束项目合计」恢复全部：不再按单一状态请求，URL 去掉 status", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    const counts = screen.getByRole("region", { name: "项目状态计数" })
    const closingCard = within(counts).getByRole("button", { name: /结束申请中/u })

    await user.click(closingCard)
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "closing", page: 1 }),
      )
    })
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("status")).toBe("closing")
    })

    const countsAfterClosing = screen.getByRole("region", { name: "项目状态计数" })
    const totalCard = within(countsAfterClosing).getByRole("button", { name: /未结束项目合计/u })
    await user.click(totalCard)
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: undefined, page: 1 }),
      )
    })

    const countsAfterAll = screen.getByRole("region", { name: "项目状态计数" })
    expect(within(countsAfterAll).getByRole("button", { name: /未结束项目合计/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(within(countsAfterAll).getByRole("button", { name: /结束申请中/u })).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    const segments = screen.getByRole("group", { name: "项目状态快捷筛选" })
    expect(within(segments).getByRole("button", { name: "全部" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(screen.getByRole("combobox", { name: "项目状态" })).toHaveTextContent("全部状态")
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).has("status")).toBe(false)
    })
  })

  it("改分段按钮或状态下拉时，头图统计卡高亮同步变化", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    const segments = screen.getByRole("group", { name: "项目状态快捷筛选" })

    await user.click(within(segments).getByRole("button", { name: "进行中" }))
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "in_progress", page: 1 }),
      )
    })
    const countsAfterSegment = screen.getByRole("region", { name: "项目状态计数" })
    expect(
      within(countsAfterSegment).getByRole("button", { name: /进行中/u }),
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      within(countsAfterSegment).getByRole("button", { name: /未结束项目合计/u }),
    ).toHaveAttribute("aria-pressed", "false")
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("status")).toBe("in_progress")
    })

    const trigger = screen.getByRole("combobox", { name: "项目状态" })
    trigger.focus()
    await user.keyboard("{Enter}")
    await user.keyboard("{ArrowDown}")
    await user.keyboard("{Enter}")
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "closing", page: 1 }),
      )
    })
    const countsAfterSelect = screen.getByRole("region", { name: "项目状态计数" })
    expect(
      within(countsAfterSelect).getByRole("button", { name: /结束申请中/u }),
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      within(countsAfterSelect).getByRole("button", { name: /进行中/u }),
    ).toHaveAttribute("aria-pressed", "false")
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("status")).toBe("closing")
    })
  })

  it("统计卡可用键盘 Enter/Space 激活，并带 aria-pressed 选中语义", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    const counts = screen.getByRole("region", { name: "项目状态计数" })
    const cards = within(counts).getAllByRole("button")
    expect(cards).toHaveLength(3)
    for (const card of cards) {
      expect(card.tagName).toBe("BUTTON")
      expect(card).toHaveAttribute("aria-pressed")
    }

    const inProgressCard = within(counts).getByRole("button", { name: /进行中/u })
    inProgressCard.focus()
    expect(inProgressCard).toHaveFocus()
    await user.keyboard("{Enter}")
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "in_progress", page: 1 }),
      )
    })
    const countsAfterEnter = screen.getByRole("region", { name: "项目状态计数" })
    expect(within(countsAfterEnter).getByRole("button", { name: /进行中/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    )

    const totalCard = within(countsAfterEnter).getByRole("button", { name: /未结束项目合计/u })
    totalCard.focus()
    expect(totalCard).toHaveFocus()
    await user.keyboard(" ")
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: undefined, page: 1 }),
      )
    })
    const countsAfterSpace = screen.getByRole("region", { name: "项目状态计数" })
    expect(within(countsAfterSpace).getByRole("button", { name: /未结束项目合计/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })

  it("从 URL 的 status 参数初始化筛选并高亮对应统计卡", async () => {
    window.history.pushState({}, "", "/company/overview?status=in_progress")
    const api = createApi(() => success(overviewData()))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenCalledWith(
        expect.objectContaining({ status: "in_progress", page: 1 }),
      )
    })
    const counts = screen.getByRole("region", { name: "项目状态计数" })
    expect(within(counts).getByRole("button", { name: /进行中/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    const segments = screen.getByRole("group", { name: "项目状态快捷筛选" })
    expect(within(segments).getByRole("button", { name: "进行中" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })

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
        expect.objectContaining({ status: "in_progress", page: 1 }),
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

describe("公司首页项目总览：分页与版式", () => {
  it("每页 6 个：请求带 pageSize=6，分页器显示页码并可切换", async () => {
    const user = userEvent.setup()
    const api = createApi(() => success({ ...overviewData(), total: 13 }))
    render(<CompanyOverviewPage api={api} />)
    await screen.findByText("演示项目-甲（测试）")

    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 6 }))
    })

    const pager = document.querySelector('[data-slot="overview-pager"]')
    expect(pager).not.toBeNull()
    const pageButtons = Array.from(pager?.querySelectorAll('button[aria-label^="第 "]') ?? [])
    expect(pageButtons.map((button) => button.textContent)).toEqual(["1", "2", "3"])
    expect(pageButtons[0]).toHaveAttribute("aria-current", "page")

    await user.click(pageButtons[1] as HTMLButtonElement)
    await waitFor(() => {
      expect(api.listCompanyOverview).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, pageSize: 6 }),
      )
    })
  })

  it("统计卡趋势线是带渐变填充的面积图 + 1.6px 折线", async () => {
    render(<CompanyOverviewPage api={createApi(() => success(overviewData()))} />)
    await screen.findByText("演示项目-甲（测试）")

    const areas = document.querySelectorAll('[data-slot="overview-sparkline-area"]')
    expect(areas).toHaveLength(3)
    for (const area of areas) {
      const fill = area.getAttribute("fill") ?? ""
      expect(fill).toMatch(/^url\(#overview-area-gradient-/u)
    }
    expect(areas[0]?.closest("svg")?.querySelectorAll("stop")).toHaveLength(2)
    expect(document.querySelectorAll('[data-slot="overview-sparkline-line"]')).toHaveLength(3)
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
