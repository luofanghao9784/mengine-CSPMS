import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { ProjectWeatherProvider } from "./project-weather"
import { ProjectHomePage } from "./project-home-page"
import type {
  ProjectHomeApi,
  ProjectHomeData,
  ProjectProfile,
  ProjectProfilePayload,
  WeatherList,
} from "./types"

const PROJECT_ID = "demo-pid-001"
const ALL_PERMISSIONS = new Set(["project.home.view", "project.record.create", "project.record.update_any"])
const READ_ONLY = new Set(["project.home.view"])

function makeProfile(overrides: Partial<ProjectProfile> = {}): ProjectProfile {
  return {
    projectName: "演示项目-甲（测试）",
    supervisionUnit: "测试-监理公司甲（演示）",
    constructionUnit: "演示-建设单位（测试）",
    agentConstructionUnit: null,
    constructionPurpose: 2,
    designUnit: null,
    constructionSite: "演示-建设地点（测试）",
    surveyUnit: null,
    generalConstructionUnit: "10000",
    auditUnit: null,
    totalInvestmentScale: "2000000.00",
    testingUnit: null,
    buildingInstallationInvestment: "1000000.00",
    buildingUnit: "演示-施工单位（测试）",
    provisionalSum: null,
    startTime: "2026-01-01",
    endTime: "2026-12-31",
    structuralType: null,
    basicType: null,
    numberOfLayers: "3",
    buildingHeight: null,
    floorArea: null,
    undergroundArea: null,
    civilAirDefenseLevel: null,
    seismicFortificationCategory: null,
    subpartProjects: [
      {
        subpartProjectName: "土石方工程",
        quantityOfWork: "1000",
        budgetAmount: null,
        plannedStartTime: null,
        plannedCompletionTime: null,
        actualStartTime: null,
        actualCompletionTime: null,
        settlementAmount: null,
        remark: null,
      },
      {
        subpartProjectName: "主体工程",
        quantityOfWork: "2000",
        budgetAmount: null,
        plannedStartTime: null,
        plannedCompletionTime: null,
        actualStartTime: null,
        actualCompletionTime: null,
        settlementAmount: null,
        remark: null,
      },
    ],
    physicalProgressRatio: "54.04",
    updatedAt: null,
    updatedByUserName: null,
    ...overrides,
  }
}

function makeHome(overrides: Partial<ProjectHomeData> = {}): ProjectHomeData {
  return {
    project: {
      id: PROJECT_ID,
      name: "演示项目-甲（测试）",
      status: "in_progress",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    },
    companyName: "测试-监理公司甲（演示）",
    profile: makeProfile(),
    chief: { displayName: "测试-总监（演示）", phone: "199****0001" },
    weather: {
      latest: {
        id: "w1",
        recordDate: "2026-03-01",
        attributions: ["测试-天气数据来源"],
        weather: "晴",
        windPower: 3,
        maximumTemperature: "25.0",
        minimumTemperature: "18.0",
      },
      today: {
        id: "w1",
        recordDate: "2026-03-01",
        attributions: ["测试-天气数据来源"],
        weather: "晴",
        windPower: 3,
        maximumTemperature: "25.0",
        minimumTemperature: "18.0",
      },
      canModifyToday: true,
    },
    investment: {
      buildingInvestment: "1000000.00",
      completedValue: "200000.00",
      ratio: "20.00",
      payableAmount: "150000.00",
      actualPaidAmount: "130000.00",
      paymentGap: "20000.00",
      paidRatio: "86.67",
    },
    constructionProgress: { constructedDays: 608, totalDays: 1125, ratio: "54.04" },
    dailyWork: {
      title: "监理日常工作",
      items: [
        { key: "log", label: "监理日志", pending: true, value: "待接入" },
        { key: "safetyLog", label: "安全日志", pending: true, value: "待接入" },
        { key: "weekly", label: "周报", pending: false, value: "0份" },
        { key: "monthly", label: "月报", pending: false, value: "0份" },
        { key: "qualityNotice", label: "质量监理通知单", pending: false, value: "1/1份" },
        { key: "safetyNotice", label: "安全监理通知单", pending: false, value: "2/3份" },
        { key: "specialCheck", label: "专项检查", pending: false, value: "0次" },
        { key: "externalCheck", label: "外部检查", pending: false, value: "0次" },
      ],
    },
    photos: [],
    hazards: {
      title: "危大工程管理",
      columns: ["序号", "危大工程名称", "部位", "状态"],
      danger: [
        { id: "h1", category: 0, categoryName: "基坑工程", part: "演示-部位甲（测试）", status: 1 },
      ],
      superDanger: [],
    },
    ...overrides,
  }
}

interface ApiHarness {
  readonly api: ProjectHomeApi
  readonly getHome: ReturnType<typeof vi.fn>
  readonly saveProfile: ReturnType<typeof vi.fn>
  readonly updateProgressRatio: ReturnType<typeof vi.fn>
  readonly listWeather: ReturnType<typeof vi.fn>
}

function createApi(home: ProjectHomeData = makeHome()): ApiHarness {
  const getHome = vi.fn(async () => ({ ok: true as const, data: home }))
  const saveProfile = vi.fn(
    async (_projectId: string, payload: ProjectProfilePayload) => ({
      ok: true as const,
      data: makeProfile({ subpartProjects: payload.subpartProjects }),
    }),
  )
  const updateProgressRatio = vi.fn(async (_projectId: string, ratio: string | null) => ({
    ok: true as const,
    data: { physicalProgressRatio: ratio },
  }))
  const listWeather = vi.fn(
    async (): Promise<{ ok: true; data: WeatherList }> => ({
      ok: true,
      data: {
        items: home.weather.latest === null ? [] : [home.weather.latest],
        total: home.weather.latest === null ? 0 : 1,
        page: 1,
        pageSize: 10,
      },
    }),
  )
  const api: ProjectHomeApi = {
    getHome,
    getProfile: vi.fn(async () => ({ ok: true as const, data: home.profile })),
    saveProfile,
    updateProgressRatio,
    listWeather,
    getTodayWeather: vi.fn(async () => ({
      ok: true as const, data: { date: "2026-03-01", needsLocation: false, filled: !!home.weather.today, record: home.weather.today },
    })),
    refreshWeather: vi.fn(async () => ({ ok: true as const, data: {
      record: { id: "w1", recordDate: "2026-03-01", weather: "多云", windPower: 2, maximumTemperature: "24.0", minimumTemperature: "13.0" },
    } })),
    uploadPhoto: vi.fn(async () => ({ ok: true as const, data: null })),
    loadPhoto: vi.fn(async () => null),
  }
  return { api, getHome, saveProfile, updateProgressRatio, listWeather }
}

function sectionOf(title: string): HTMLElement {
  const heading = screen.getByRole("heading", { level: 3, name: title })
  const section = heading.closest("section")
  if (section === null) throw new Error(`找不到卡片：${title}`)
  return section
}

describe("ProjectHomePage", () => {
  it("项目名称、看板分区顺序、金额格式和零值单位", async () => {
    const { api } = createApi()
    render(
      <ProjectWeatherProvider projectId={PROJECT_ID} enabled api={api}>
        <ProjectHomePage projectId={PROJECT_ID} permissions={ALL_PERMISSIONS} api={api} />
      </ProjectWeatherProvider>,
    )

    expect(await screen.findByRole("heading", { level: 2, name: "演示项目-甲（测试）" })).toBeInTheDocument()
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((item) => item.textContent),
    ).toEqual(["工程进度对比", "天气", "危大工程管理", "现场进度照片", "投资支付分析", "监理日常工作", "项目信息"])

    const weather = sectionOf("天气")
    expect(within(weather).queryByText("和风天气")).not.toBeInTheDocument()
    expect(within(weather).queryByRole("link")).not.toBeInTheDocument()
    expect(within(weather).getByText("2026-03-01")).toBeInTheDocument()
    expect(within(weather).getByText("25")).toBeInTheDocument()
    expect(within(weather).getByText("18")).toBeInTheDocument()
    expect(within(weather).getByText("3 级")).toBeInTheDocument()
    expect(api.refreshWeather).not.toHaveBeenCalled()
    await userEvent.click(within(weather).getByRole("button", { name: "更新天气" }))
    expect(api.refreshWeather).toHaveBeenCalledWith(PROJECT_ID, { date: "2026-03-01", manual: true }, expect.any(AbortSignal))
    expect(await within(weather).findByText("多云")).toBeInTheDocument()
    expect(within(weather).getByText("24")).toBeInTheDocument()
    expect(within(weather).getByText("13")).toBeInTheDocument()
    expect(within(weather).getByText("2 级")).toBeInTheDocument()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    expect(screen.queryByRole("tablist", { name: "首页分析" })).not.toBeInTheDocument()
    const investment = sectionOf("投资支付分析")
    for (const [label, value] of [
      ["累计完成产值", "¥200,000.00"], ["按合同累计应付", "¥150,000.00"],
      ["累计实际支付", "¥130,000.00"], ["支付差额（应付 − 实付）", "¥20,000.00"],
    ] as const) {
      const row = within(investment).getByText(label).parentElement as HTMLElement
      expect(within(row).getByText(value)).toBeInTheDocument()
    }

    const progress = sectionOf("工程进度对比")
    expect(within(progress).getByText("608 / 1,125 天")).toBeInTheDocument()
    expect(within(progress).getByText("517 天")).toBeInTheDocument()
    for (const [label, value] of [
      ["投资完成比例", "20.00%"], ["形象进度完成比例", "54.04%"],
      ["工期消耗", "54.04%"], ["应付款支付比例", "86.67%"],
    ] as const) {
      const row = within(progress).getByText(label).parentElement as HTMLElement
      expect(within(row).getByText(value)).toBeInTheDocument()
    }

    const daily = sectionOf("监理日常工作")
    expect(within(daily).getAllByText("0 份")).toHaveLength(2)
    expect(within(daily).getAllByText("0 次")).toHaveLength(2)
    expect(within(daily).getAllByText("待接入")).toHaveLength(2)
    expect(within(daily).getByText("1/1 份")).toBeInTheDocument()
    expect(within(daily).getByText("2/3 份")).toBeInTheDocument()

    const hazards = sectionOf("危大工程管理")
    expect(within(hazards).getByRole("heading", { level: 4, name: "危大工程" })).toBeInTheDocument()
    expect(within(hazards).getByRole("heading", { level: 4, name: "超危大工程" })).toBeInTheDocument()
    expect(within(hazards).getByText("基坑工程")).toBeInTheDocument()
    expect(within(hazards).getByText("进行中")).toBeInTheDocument()
  })

  it("建安投资为空时投资完成比例显示 —；无写权限不显示编辑入口", async () => {
    const { api } = createApi(
      makeHome({
        investment: {
          buildingInvestment: null,
          completedValue: "0.00",
          ratio: null,
          payableAmount: "0.00",
          actualPaidAmount: "0.00",
          paymentGap: "0.00",
          paidRatio: null,
        },
        weather: { latest: null, today: null, canModifyToday: false },
      }),
    )
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={READ_ONLY} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "演示项目-甲（测试）" })
    const progress = sectionOf("工程进度对比")
    const ratioRow = within(progress).getByText("投资完成比例").closest("div")
    expect(ratioRow).not.toBeNull()
    expect(within(ratioRow as HTMLElement).getByText("—")).toBeInTheDocument()
    expect(within(progress).getByText("应付款支付比例").parentElement).toHaveTextContent(/^应付款支付比例—$/)
    expect(within(progress).queryByRole("button", { name: "修改进度" })).not.toBeInTheDocument()
    expect(within(sectionOf("天气")).queryByRole("button", { name: "修改" })).not.toBeInTheDocument()
    expect(within(sectionOf("天气")).queryByRole("button", { name: "更新天气" })).not.toBeInTheDocument()
    expect(within(sectionOf("现场进度照片")).queryByRole("button", { name: "上传" })).not.toBeInTheDocument()

    await userEvent.click(within(sectionOf("项目信息")).getByRole("button", { name: "项目信息更多" }))
    await userEvent.click(within(screen.getByRole("dialog", { name: "项目信息更多" })).getByRole("button", { name: "工程概况" }))
    const dialog = await screen.findByRole("dialog", { name: "工程概况表" })
    expect(within(dialog).getByText("一般情况")).toBeInTheDocument()
    expect(within(dialog).getByText("分部项目工程情况")).toBeInTheDocument()
    expect(within(dialog).getByLabelText("工程名称")).toHaveValue("演示项目-甲（测试）")
    expect(within(dialog).getByLabelText("监理单位")).toHaveValue("测试-监理公司甲（演示）")
    expect(within(dialog).queryByRole("button", { name: "新增" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: /导出/ })).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText("建设单位")).toBeDisabled()
  })

  it("工程概况表可调整分部行顺序并保存顺序", async () => {
    const { api, saveProfile } = createApi()
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={ALL_PERMISSIONS} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "演示项目-甲（测试）" })
    await userEvent.click(within(sectionOf("项目信息")).getByRole("button", { name: "项目信息更多" }))
    await userEvent.click(within(screen.getByRole("dialog", { name: "项目信息更多" })).getByRole("button", { name: "工程概况" }))
    const dialog = await screen.findByRole("dialog", { name: "工程概况表" })
    expect(within(dialog).queryByRole("button", { name: /导出/ })).not.toBeInTheDocument()
    const firstRow = within(dialog).getByText("土石方工程", { selector: "span.font-medium" }).parentElement!
    await userEvent.click(openActions(within(firstRow)).getByRole("button", { name: "下移第 1 行" }))
    await userEvent.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(saveProfile).toHaveBeenCalledTimes(1)
    })
    const payload = saveProfile.mock.calls[0]?.[1] as ProjectProfilePayload
    expect(payload.subpartProjects.map((row) => row.subpartProjectName)).toEqual([
      "主体工程",
      "土石方工程",
    ])
  })

  it("天气更多打开历史，字段为日期、天气、风力、最高温度、最低温度", async () => {
    const { api, listWeather } = createApi()
    const permissions = new Set([...ALL_PERMISSIONS, "project.archive.upload", "project.archive.view", "project.record.view"])
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={permissions} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "演示项目-甲（测试）" })
    await userEvent.click(within(sectionOf("天气")).getByRole("button", { name: "天气更多" }))
    await userEvent.click(screen.getByRole("button", { name: "天气历史" }))
    const dialog = await screen.findByRole("dialog", { name: "天气记录" })
    expect(within(dialog).getByText("日期")).toBeInTheDocument()
    expect(within(dialog).getByText("天气")).toBeInTheDocument()
    expect(within(dialog).getByText("风力")).toBeInTheDocument()
    expect(within(dialog).getByText("最高温度")).toBeInTheDocument()
    expect(within(dialog).getByText("最低温度")).toBeInTheDocument()
    expect(await within(dialog).findByText("2026-03-01")).toBeInTheDocument()
    expect(listWeather).toHaveBeenCalledWith(PROJECT_ID, 1, 10)
  })

  it("日志、检查和通知单入口只向有对应权限的账号显示，待审批数与台账数分开", async () => {
    const { api } = createApi(makeHome({
      dailyWork: {
        title: "监理日常工作",
        items: [
          { key: "log", label: "监理日志", value: "2/3天", pending: false },
          { key: "specialCheck", label: "专项检查", value: "3次", pending: false },
          { key: "qualityNotice", label: "质量监理通知单", value: "1/3份", pending: false,
            notice: { pending: 1, approved: 2 } },
        ],
      },
    }))
    const allowed = new Set([...READ_ONLY, "project.archive.view", "project.record.view", "project.ledger.view"])
    const { rerender } = render(<ProjectHomePage projectId={PROJECT_ID} permissions={allowed} api={api} />)
    await screen.findByRole("heading", { name: "监理日常工作" })
    const work = within(sectionOf("监理日常工作"))
    const originalPath = window.location.href
    try {
      for (const [name, path] of [
        ["查看监理日志", "archive?folder=f88"],
        ["查看专项检查", "records?group=check&subType=special&view=reported"],
        ["查看质量监理通知单台账", "ledger?code=quality_notice"],
      ] as const) {
        fireEvent.click(work.getByRole("button", { name }))
        expect(window.location.pathname + window.location.search).toBe(`/projects/${PROJECT_ID}/${path}`)
      }
    } finally {
      window.history.replaceState({}, "", originalPath)
    }
    expect(work.getByText("已通过 2 份")).toBeInTheDocument()
    expect(work.getByText("待审批 1 份")).toBeInTheDocument()
    rerender(<ProjectHomePage projectId={PROJECT_ID} permissions={READ_ONLY} api={api} />)
    expect(work.queryAllByRole("button")).toHaveLength(0)
    expect(work.queryAllByRole("link")).toHaveLength(0)
    expect(work.queryByText("待审批 1 份")).not.toBeInTheDocument()
    expect(work.getByText("1/3 份")).toBeInTheDocument()
  })

  it("形象进度比例最多两位小数，非法输入提示且不发请求", async () => {
    const { api, updateProgressRatio } = createApi(makeHome({
      profile: makeProfile({ physicalProgressRatio: "10.00" }),
    }))
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={ALL_PERMISSIONS} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "演示项目-甲（测试）" })
    await userEvent.click(within(sectionOf("工程进度对比")).getByRole("button", { name: "修改进度" }))
    const dialog = await screen.findByRole("dialog", { name: "修改形象进度完成比例" })
    const input = within(dialog).getByLabelText("形象进度完成比例（%）")
    fireEvent.change(input, { target: { value: "54.045" } })
    await userEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(within(dialog).getByText("请输入 0～100，最多两位小数")).toBeInTheDocument()
    expect(updateProgressRatio).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: "54.04" } })
    await userEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(updateProgressRatio).toHaveBeenCalledWith(PROJECT_ID, "54.04")
    })
    await waitFor(() => {
      expect(within(sectionOf("工程进度对比")).getByText("形象进度完成比例").parentElement).toHaveTextContent(/^形象进度完成比例54\.04%$/)
      expect(within(sectionOf("工程进度对比")).getByRole("progressbar", { name: "形象进度完成比例" }))
        .toHaveAttribute("aria-valuenow", "54.04")
    })
  })
})