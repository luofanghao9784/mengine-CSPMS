import type { Tone } from "@/lib/status-tones"

export const CONSTRUCTION_PURPOSE_OPTIONS = [
  { value: 0, label: "工业" },
  { value: 1, label: "住宅" },
  { value: 2, label: "公建" },
  { value: 3, label: "市政" },
] as const

export const SUBPART_PROJECT_NAME_OPTIONS = [
  "土石方工程",
  "桩基（独基）工程",
  "基础工程（含地梁、承台、底板及地下室）",
  "主体工程",
  "钢结构工程",
  "二次结构",
  "室外装修（含屋面防水、外墙装饰）",
  "室内装饰工程",
  "消防工程",
  "给排水工程",
  "暖通工程",
  "电气工程",
  "外电工程",
  "智能化工程",
  "室外工程",
  "暂列金额项",
  "其他",
] as const

/** 工程概况表字段顺序与标签，逐字照立达 profile_fields_in_order。 */
export const PROFILE_FIELD_ORDER = [
  ["projectName", "工程名称"],
  ["constructionUnit", "建设单位"],
  ["agentConstructionUnit", "代建单位"],
  ["constructionPurpose", "建设用途"],
  ["designUnit", "设计单位"],
  ["constructionSite", "建设地点"],
  ["surveyUnit", "勘察单位"],
  ["generalConstructionUnit", "总建筑面积"],
  ["auditUnit", "审计单位"],
  ["totalInvestmentScale", "总投资（元）"],
  ["testingUnit", "检测单位"],
  ["buildingInstallationInvestment", "建安投资（元）"],
  ["buildingUnit", "施工单位"],
  ["provisionalSum", "监理合同金额（元）"],
  ["supervisionUnit", "监理单位"],
  ["startTime", "计划开工日期"],
  ["endTime", "计划竣工日期"],
  ["structuralType", "结构类型"],
  ["basicType", "基础类型"],
  ["numberOfLayers", "层数"],
  ["buildingHeight", "建筑高度"],
  ["floorArea", "地上面积"],
  ["undergroundArea", "地下面积"],
  ["civilAirDefenseLevel", "人防等级"],
  ["seismicFortificationCategory", "抗震等级"],
] as const

export const SUBPART_COLUMN_ORDER = [
  ["subpartProjectName", "工程名称"],
  ["quantityOfWork", "工程量"],
  ["budgetAmount", "预算金额"],
  ["plannedStartTime", "计划开工时间"],
  ["plannedCompletionTime", "计划完工时间"],
  ["actualStartTime", "实际开工时间"],
  ["actualCompletionTime", "实际完工时间"],
  ["settlementAmount", "结算金额"],
  ["remark", "备注"],
] as const

/** 首页项目信息字段顺序，逐字照立达 dashboard_cards.project_info.fields。 */
export const PROJECT_INFO_FIELD_ORDER = [
  ["projectName", "项目名称"],
  ["constructionUnit", "建设单位"],
  ["constructionPurpose", "建设用途"],
  ["constructionSite", "建设地点"],
  ["generalConstructionUnit", "总建筑面积"],
  ["totalInvestmentScale", "总投资（元）"],
  ["agentConstructionUnit", "代建单位"],
  ["designUnit", "设计单位"],
  ["surveyUnit", "勘察单位"],
  ["auditUnit", "审计单位"],
  ["testingUnit", "检测单位"],
  ["buildingUnit", "施工单位"],
  ["supervisionUnit", "监理单位"],
  ["supervisionInstitution", "监理机构-------监理单位"],
  ["chiefName", "项目负责人"],
  ["chiefPhone", "负责人联系方式"],
] as const

/** 投资指标字段顺序，逐字照立达 dashboard_cards.investment.fields。 */
export const INVESTMENT_FIELD_ORDER = [
  ["buildingInvestment", "建安投资（元）"],
  ["completedValue", "累计完成产值金额（元）"],
  ["investmentRatio", "投资完成比例"],
  ["payableAmount", "按合同累计应付金额（元）"],
  ["actualPaidAmount", "实际支付金额（元）"],
] as const



export const HAZARD_STATUS_META: Readonly<
  Record<0 | 1 | 2, { readonly label: string; readonly tone: Tone }>
> = {
  0: { label: "未进行", tone: "gray" },
  1: { label: "进行中", tone: "sky" },
  2: { label: "已完成", tone: "emerald" },
}

export interface SubpartProject {
  readonly subpartProjectName: string
  readonly quantityOfWork: string | null
  readonly budgetAmount: string | null
  readonly plannedStartTime: string | null
  readonly plannedCompletionTime: string | null
  readonly actualStartTime: string | null
  readonly actualCompletionTime: string | null
  readonly settlementAmount: string | null
  readonly remark: string | null
}

export interface ProjectProfile {
  readonly projectName: string
  readonly supervisionUnit: string
  readonly constructionUnit: string | null
  readonly agentConstructionUnit: string | null
  readonly constructionPurpose: number | null
  readonly designUnit: string | null
  readonly constructionSite: string | null
  readonly surveyUnit: string | null
  readonly generalConstructionUnit: string | null
  readonly auditUnit: string | null
  readonly totalInvestmentScale: string | null
  readonly testingUnit: string | null
  readonly buildingInstallationInvestment: string | null
  readonly buildingUnit: string | null
  readonly provisionalSum: string | null
  readonly startTime: string | null
  readonly endTime: string | null
  readonly structuralType: string | null
  readonly basicType: string | null
  readonly numberOfLayers: string | null
  readonly buildingHeight: string | null
  readonly floorArea: string | null
  readonly undergroundArea: string | null
  readonly civilAirDefenseLevel: string | null
  readonly seismicFortificationCategory: string | null
  readonly subpartProjects: readonly SubpartProject[]
  readonly physicalProgressRatio: string | null
  readonly updatedAt?: string | null
  readonly updatedByUserName?: string | null
}

export type ProjectProfilePayload = Omit<
  ProjectProfile,
  "projectName" | "supervisionUnit" | "physicalProgressRatio" | "updatedAt" | "updatedByUserName"
>

export interface WeatherRecord {
  readonly attributions?: readonly string[]
  readonly id: string
  readonly recordDate: string
  readonly weather: string
  readonly windPower: number
  readonly maximumTemperature: string
  readonly minimumTemperature: string
}

export interface WeatherRefresh {
  readonly date: string
  readonly manual: boolean
  readonly location?: { latitude: number; longitude: number }
}

export interface WeatherList {
  readonly items: readonly WeatherRecord[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface WeatherToday {
  readonly date: string
  readonly needsLocation: boolean
  readonly filled: boolean
  readonly record: WeatherRecord | null
}

export interface ProjectHomeProject {
  readonly id: string
  readonly name: string
  readonly status: string
  readonly startDate: string
  readonly endDate: string | null
}

export interface ProjectHomeChief {
  readonly displayName: string
  readonly phone: string
}

export interface InvestmentSummary {
  readonly buildingInvestment: string | null
  readonly completedValue: string
  readonly ratio: string | null
  readonly payableAmount: string
  readonly actualPaidAmount: string
  readonly paymentGap: string
  readonly paidRatio: string | null
}

export interface ConstructionProgressSummary {
  readonly constructedDays: number
  readonly totalDays: number | null
  readonly ratio: string | null
}

export interface DailyWorkItem {
  readonly notice?: { pending: number; approved: number }
  readonly key: string
  readonly label: string
  readonly pending: boolean
  readonly value: string
}

export interface ProjectHomePhoto {
  readonly id: string
  readonly fileName: string
  readonly originalName: string
  readonly extension: string
  readonly uploadedAt: string
}

export interface ProjectHomeHazard {
  readonly id: string
  readonly category: number
  readonly categoryName: string
  readonly part: string
  readonly status: number
}

interface RecordDay {
  day: string
  groups: Record<string, number>
  approved: number
  submitted: number
  returned: number
  passed: number
  failed: number
  parts: number
  people: number | null
  managers: number | null
  machines: number | null
}

export interface RecordAnalysisData {
  today: string
  days: RecordDay[]
}

export interface RecordOverview {
  readonly total: number
  readonly byDate: Readonly<Record<string, number>>
  readonly byStatus: Readonly<Partial<Record<"submitted" | "approved" | "returned", number>>>
}

export interface ProjectHomeData {
  readonly teamSummary?: import("../project-team/team-api").TeamSummary
  readonly teamMember?: boolean
  readonly rectificationCounts?: {
    readonly open: number
    readonly overdue: number
    readonly dispatch: number
    readonly waiting: number
    readonly review: number
  }
  readonly rectifications?: readonly import("../events/types").ContractorNotice[]
  readonly project: ProjectHomeProject
  readonly companyName: string
  readonly profile: ProjectProfile
  readonly chief: ProjectHomeChief | null
  readonly weather: {
    readonly latest: WeatherRecord | null
    readonly today: WeatherRecord | null
    readonly canModifyToday: boolean
  }
  readonly investment: InvestmentSummary
  readonly constructionProgress: ConstructionProgressSummary
  readonly dailyWork: {
    readonly title: string
    readonly items: readonly DailyWorkItem[]
  }
  readonly receivedFiles?: readonly {
    id: string
    fileName: string
    extension: string
    uploadedAt: string
  }[]
  readonly photos: readonly ProjectHomePhoto[]
  readonly hazards: {
    readonly title: string
    readonly columns: readonly string[]
    readonly danger: readonly ProjectHomeHazard[]
    readonly superDanger: readonly ProjectHomeHazard[]
  }
}

export type ProjectHomeResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface ProjectHomeApi {
  getRecordAnalysis?(
    projectId: string,
    signal: AbortSignal,
  ): Promise<ProjectHomeResult<RecordAnalysisData>>
  getHome(projectId: string, signal?: AbortSignal): Promise<ProjectHomeResult<ProjectHomeData>>
  getProfile(projectId: string): Promise<ProjectHomeResult<ProjectProfile>>
  saveProfile(
    projectId: string,
    payload: ProjectProfilePayload,
  ): Promise<ProjectHomeResult<ProjectProfile>>
  updateProgressRatio(
    projectId: string,
    ratio: string | null,
  ): Promise<ProjectHomeResult<{ physicalProgressRatio: string | null }>>
  listWeather(
    projectId: string,
    page: number,
    pageSize: number,
  ): Promise<ProjectHomeResult<WeatherList>>
  getTodayWeather(projectId: string, signal?: AbortSignal): Promise<ProjectHomeResult<WeatherToday>>
  refreshWeather(
    projectId: string,
    input: WeatherRefresh,
    signal?: AbortSignal,
  ): Promise<ProjectHomeResult<{ record: WeatherRecord | null; message?: string }>>
  uploadPhoto(projectId: string, file: File): Promise<ProjectHomeResult<null>>
  loadPhoto(projectId: string, fileId: string): Promise<string | null>
}
