import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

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
        weather: "晴",
        windPower: 3,
        maximumTemperature: "25.0",
        minimumTemperature: "18.0",
      },
      today: {
        id: "w1",
        recordDate: "2026-03-01",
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
    getTodayWeather: vi.fn(async () => ({ ok: true as const, data: { filled: true, record: null } })),
    createWeather: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    updateWeather: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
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
  it("看板标题、卡片顺序与投资/日常文案；0 计数显示 0份/0次", async () => {
    const { api } = createApi()
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={ALL_PERMISSIONS} api={api} />)

    expect(await screen.findByRole("heading", { level: 2, name: "工程管理-数据看板" })).toBeInTheDocument()
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((item) => item.textContent),
    ).toEqual(["天气", "项目信息", "投资指标", "建设进度", "监理日常工作", "现场进度照片", "危大工程管理"])

    const weather = sectionOf("天气")
    expect(within(weather).getByText("2026-03-01")).toBeInTheDocument()
    expect(within(weather).getByText("25")).toBeInTheDocument()
    expect(within(weather).getByText("18")).toBeInTheDocument()
    expect(within(weather).getByText("3 级")).toBeInTheDocument()
    expect(within(weather).getByRole("button", { name: "修改" })).toBeInTheDocument()

    const investment = sectionOf("投资指标")
    expect(within(investment).getByText("20.00%")).toBeInTheDocument()
    expect(within(investment).getByText("200000.00")).toBeInTheDocument()
    expect(within(investment).getByText("150000.00")).toBeInTheDocument()
    expect(within(investment).getByText("130000.00")).toBeInTheDocument()
    expect(within(investment).getByText("54.04%")).toBeInTheDocument()

    const progress = sectionOf("建设进度")
    expect(within(progress).getByText("608/1125天")).toBeInTheDocument()
    expect(within(progress).getByText("54.04%")).toBeInTheDocument()

    const daily = sectionOf("监理日常工作")
    expect(within(daily).getAllByText("0份")).toHaveLength(2)
    expect(within(daily).getAllByText("0次")).toHaveLength(2)
    expect(within(daily).getAllByText("待接入")).toHaveLength(2)
    expect(within(daily).getByText("1/1份")).toBeInTheDocument()
    expect(within(daily).getByText("2/3份")).toBeInTheDocument()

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
        },
        weather: { latest: null, today: null, canModifyToday: false },
      }),
    )
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={READ_ONLY} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "工程管理-数据看板" })
    const investment = sectionOf("投资指标")
    const ratioRow = within(investment).getByText("投资完成比例").closest("div")
    expect(ratioRow).not.toBeNull()
    expect(within(ratioRow as HTMLElement).getByText("—")).toBeInTheDocument()
    expect(within(investment).queryByRole("button", { name: "修改" })).not.toBeInTheDocument()
    expect(within(sectionOf("天气")).queryByRole("button", { name: "修改" })).not.toBeInTheDocument()
    expect(within(sectionOf("现场进度照片")).queryByRole("button", { name: "上传" })).not.toBeInTheDocument()

    await userEvent.click(within(sectionOf("项目信息")).getByRole("button", { name: "更多" }))
    const dialog = await screen.findByRole("dialog", { name: "工程概况表" })
    expect(within(dialog).getByText("一般情况")).toBeInTheDocument()
    expect(within(dialog).getByText("分部项目工程情况")).toBeInTheDocument()
    expect(within(dialog).getByLabelText("工程名称")).toHaveValue("演示项目-甲（测试）")
    expect(within(dialog).getByLabelText("监理单位")).toHaveValue("测试-监理公司甲（演示）")
    expect(within(dialog).queryByRole("button", { name: "新增" })).not.toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: /导出/ })).toBeDisabled()
    expect(within(dialog).getByLabelText("建设单位")).toBeDisabled()
  })

  it("工程概况表可调整分部行顺序并保存顺序", async () => {
    const { api, saveProfile } = createApi()
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={ALL_PERMISSIONS} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "工程管理-数据看板" })
    await userEvent.click(within(sectionOf("项目信息")).getByRole("button", { name: "更多" }))
    const dialog = await screen.findByRole("dialog", { name: "工程概况表" })
    expect(within(dialog).getByRole("button", { name: /导出/ })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole("button", { name: "下移第 1 行" }))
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
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={ALL_PERMISSIONS} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "工程管理-数据看板" })
    await userEvent.click(within(sectionOf("天气")).getByRole("button", { name: "更多" }))
    const dialog = await screen.findByRole("dialog", { name: "天气记录" })
    expect(within(dialog).getByText("日期")).toBeInTheDocument()
    expect(within(dialog).getByText("天气")).toBeInTheDocument()
    expect(within(dialog).getByText("风力")).toBeInTheDocument()
    expect(within(dialog).getByText("最高温度")).toBeInTheDocument()
    expect(within(dialog).getByText("最低温度")).toBeInTheDocument()
    expect(await within(dialog).findByText("2026-03-01")).toBeInTheDocument()
    expect(listWeather).toHaveBeenCalledWith(PROJECT_ID, 1, 10)
  })

  it("形象进度比例最多两位小数，非法输入提示且不发请求", async () => {
    const { api, updateProgressRatio } = createApi()
    render(<ProjectHomePage projectId={PROJECT_ID} permissions={ALL_PERMISSIONS} api={api} />)

    await screen.findByRole("heading", { level: 2, name: "工程管理-数据看板" })
    await userEvent.click(within(sectionOf("投资指标")).getByRole("button", { name: "修改" }))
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
  })
})