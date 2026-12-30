import { ActionMenu } from "@/components/business/action-menu"
import {
  Button, Grid, IconButton, IconChevronRight, KeyValue, List, ListHead, ListRow, Page,
  Loader, Panel, Progress, Stack, formatMoney, formatNumber,
} from "@lanyun/ui"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  CalendarCheck,
  CalendarDays,
  CalendarRange,
  ClipboardCheck,
  Cloud,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  History,
  Info,
  ListChecks,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  type LucideIcon,
} from "lucide-react"

import { COMPANY_PROJECT_STATUS_LABELS, type CompanyProjectStatus } from "@/lib/api/company-projects"
import { archiveDisplayName, defaultArchiveApi } from "@/components/archive/archive-api"
import { canPreviewFile, ArchivePreview } from "@/components/archive/archive-preview"
import { formatLocalDateTime } from "@/lib/local-date-time"
import { apiRequest } from "@/lib/api/client"
import { EmptyState } from "@/components/business/empty-state"
import { StatusTag } from "@/components/business/status-tag"
import { navigateTo } from "@/components/shell/shell-state"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

import { ContractorInbox } from "@/components/events/rectification"
import { ProjectTaskSummary, useHasProjectTasks, useProjectEventCounts, useProjectTaskRefresh, useProjectTaskVersion } from "./project-tasks"
import { EventAnalysis, RecordAnalysis, useHomeRecords } from "./project-home-analytics"
import type { AnalysisProps } from "./project-analysis"
import type { RecordChart } from "./project-record-analysis"
import { InvestmentPanel, ProgressPanel } from "./project-progress-analysis"
import { PhotoCarousel } from "./photo-carousel"
import { ProfileDialog } from "./profile-dialog"
import { defaultProjectHomeApi } from "./project-home-api"
import {
  CONSTRUCTION_PURPOSE_OPTIONS,
  HAZARD_STATUS_META,
  PROJECT_INFO_FIELD_ORDER,
  type DailyWorkItem,
  type ProjectHomeApi,
  type ProjectHomeData,
  type ProjectHomeHazard,
  type RecordAnalysisData,
  type ProjectHomeResult,
} from "./types"
import { useProjectWeather } from "./project-weather"
import { WeatherHistoryDialog, formatTemperature } from "./weather-dialog"
import "./project-home.css"

const ProjectAnalysis = lazy(() => import("./project-analysis"))
const ProjectRecordAnalysis = lazy(() => import("./project-record-analysis"))

type HomeAnalysisProps = AnalysisProps | {
  group: "records"
  chart: RecordChart
  records: RecordAnalysisData
  width: number
  version: number
}

const analysisTitles = {
  acceptance: "质量验收分析",
  resources: "施工资源投入分析",
  composition: "监理工作构成",
  expiry: "人员证书及设备年检到期预警",
  staff: "人员履职",
}

// 卡片进入视口、加载组件、首次取数时共用同一布局。
function AnalysisLoading(props: HomeAnalysisProps) {
  if (props.group !== "quality") {
    const title = analysisTitles[props.group === "records" ? props.chart : props.group]
    return (
      <Panel title={title} className="home-analysis-loading h-full min-h-40">
        <Loader />
      </Panel>
    )
  }
  const columns = props.width >= 1056 ? 3 : props.width >= 680 ? 2 : 1
  return (
    <Stack gap="md">
      {props.permissions.has("project.event.view") && (
        <Grid columns={columns} gap="md">
          <Panel title="质量安全风险趋势"
            className={columns === 3 ? "home-analysis-loading home-risk-loading col-span-2" : "home-analysis-loading home-risk-loading"}>
            <Loader />
          </Panel>
          <Panel title="整改时效分析" className="home-analysis-loading home-timeliness-loading">
            <Loader />
          </Panel>
        </Grid>
      )}
      {props.permissions.has("project.hazard.view") && (
        <Panel title="危大工程管控完成情况" className="home-analysis-loading">
          <Loader />
        </Panel>
      )}
    </Stack>
  )
}

// 离屏后保留卡片及筛选状态，等卡片接近可视区域再加载或刷新最新版本。
function HomeAnalysisCard(props: HomeAnalysisProps) {
  const container = useRef<HTMLDivElement>(null)
  const [version, setVersion] = useState<number>()
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setVersion(props.version)
      return
    }
    const target = container.current
    if (!target) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setVersion(props.version)
    }, { rootMargin: "120px 0px" })
    observer.observe(target)
    return () => observer.disconnect()
  }, [props.version])
  const loading = <AnalysisLoading {...props} />
  return (
    <div ref={container} className="min-w-0 flex-1">
      {version === undefined ? loading : (
        <Suspense fallback={loading}>
          {props.group === "records"
            ? <ProjectRecordAnalysis chart={props.chart} data={props.records} width={props.width} />
            : <ProjectAnalysis {...props} version={version} loading={loading} />}
        </Suspense>
      )}
    </div>
  )
}

export interface ProjectHomePageProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: ProjectHomeApi
}

function display(value: string | null | undefined): string {
  return value === null || value === undefined || value.length === 0 ? "—" : value
}

function purposeLabel(value: number | null): string | null {
  return CONSTRUCTION_PURPOSE_OPTIONS.find((option) => option.value === value)?.label ?? null
}

const workIcons: Record<string, LucideIcon> = {
  log: FileText,
  safetyLog: ShieldCheck,
  weekly: CalendarCheck,
  monthly: CalendarDays,
  periodic: CalendarRange,
  qualityNotice: FileText,
  safetyNotice: ShieldCheck,
  specialCheck: Search,
  externalCheck: ClipboardCheck,
}

// 日志返回「已归档份数/已施工天数」，零工期和待接入时不推算比例。
function logProgress(item: DailyWorkItem) {
  if (item.pending || (item.key !== "log" && item.key !== "safetyLog")) return null
  const counts = /^(\d+)\/(\d+)天$/u.exec(item.value)
  if (!counts || Number(counts[2]) === 0) return null
  return Math.min(100, Number(counts[1]) / Number(counts[2]) * 100)
}

function hazardRows(items: readonly ProjectHomeHazard[]) {
  return items.map((item, index) => {
    const meta = HAZARD_STATUS_META[item.status as 0 | 1 | 2]
    return (
      <ListRow key={item.id}>
        <div role="cell" className="whitespace-normal break-all font-medium">{item.categoryName}</div>
        <div role="cell" className="whitespace-normal break-all">{item.part}</div>
        <div role="cell">
          <StatusTag status={meta?.label ?? "待接入"} tone={meta?.tone} />
        </div>
        <div role="cell" className="ly-num ly-r text-muted-foreground">{index + 1}</div>
      </ListRow>
    )
  })
}

function RatioDialog({
  open,
  initial,
  onOpenChange,
  onSave,
}: {
  readonly open: boolean
  readonly initial: string | null
  readonly onOpenChange: (open: boolean) => void
  readonly onSave: (ratio: string | null) => Promise<ProjectHomeResult<{ physicalProgressRatio: string | null }>>
}) {
  const [value, setValue] = useState(initial ?? "")
  const [error, setError] = useState<string | undefined>()
  const { requestClose, discardDialog } = useFormDismiss({
    open,
    dirty: value !== (initial ?? ""),
    onClose: () => onOpenChange(false),
  })


  useEffect(() => {
    if (open) {
      setValue(initial ?? "")
      setError(undefined)
    }
  }, [initial, open])

  const submit = async () => {
    const text = value.trim()
    if (text.length > 0 && !/^\d{1,3}(?:\.\d{1,2})?$/u.test(text)) {
      setError("请输入 0～100，最多两位小数")
      return
    }
    const numeric = text.length === 0 ? null : Number(text)
    if (numeric !== null && (!Number.isFinite(numeric) || numeric < 0 || numeric > 100)) {
      setError("请输入 0～100，最多两位小数")
      return
    }
    const ratio = numeric === null ? null : numeric.toFixed(2) // lanyun-ui-check-ignore 接口进度值保留两位小数，不是界面数字
    const result = await onSave(ratio)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) requestClose() }}>
      <DialogContent kind="form">
        <DialogHeader>
          <DialogTitle>修改形象进度完成比例</DialogTitle>
          <DialogDescription>填写 0～100，最多两位小数；清空表示未填写。</DialogDescription>
        </DialogHeader>
        <div className="cspms-form-section space-y-1">
          <Label htmlFor="physical-progress-ratio">形象进度完成比例（%）</Label>
          <Input
            id="physical-progress-ratio"
            value={value}
            inputMode="decimal"
            onChange={(event) => {
              setValue(event.target.value)
              setError(undefined)
            }}
          />
          {error === undefined ? null : (
            <p role="alert" className="ly-footnote text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" type="button" onClick={requestClose}>
            取消
          </Button>
          <Button variant="primary" type="button" onClick={() => void submit()}>
            保存
          </Button>
        </DialogFooter>
        {discardDialog}
      </DialogContent>
    </Dialog>
  )
}

export function ProjectHomePage({
  projectId,
  permissions,
  api = defaultProjectHomeApi,
}: ProjectHomePageProps) {
  const [loadedAt, setLoadedAt] = useState("")
  const [home, setHome] = useState<ProjectHomeData | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState<string | undefined>()
  const [reloadKey, setReloadKey] = useState(0)

  const pageBody = useRef<HTMLDivElement>(null)
  const [pageWidth, setPageWidth] = useState(0)
  const columns = pageWidth >= 1056 ? 3 : pageWidth >= 680 ? 2 : 1
  useLayoutEffect(() => {
    const body = pageBody.current
    if (!body || typeof ResizeObserver === "undefined") return
    setPageWidth(body.clientWidth)
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPageWidth(entry.contentRect.width)
    })
    observer.observe(body)
    return () => observer.disconnect()
  }, [state])

  const [expanded, setExpanded] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [exportingWeather, setExportingWeather] = useState(false)
  const [receivedError, setReceivedError] = useState("")
  const [weatherFile, setWeatherFile] = useState<{ id: string; originalName: string }>()
  const [exportError, setExportError] = useState("")
  const [weatherHistoryOpen, setWeatherHistoryOpen] = useState(false)
  const liveWeather = useProjectWeather()
  const refreshTasks = useProjectTaskRefresh()
  const taskEvents = useProjectEventCounts()
  const hasTasks = useHasProjectTasks()
  const taskVersion = useProjectTaskVersion()
  const showRecords = permissions.has("project.record.view")
  const recordOverview = showRecords ? api.getRecordAnalysis : undefined
  const records = useHomeRecords(projectId, recordOverview, taskVersion ?? reloadKey)
  const refreshHome = () => {
    setReloadKey((key) => key + 1)
    refreshTasks?.()
  }
  const [ratioOpen, setRatioOpen] = useState(false)

  const canEditProject = home?.project.status === "in_progress" || home?.project.status === "closing"
  const canUpdateAny = canEditProject && permissions.has("project.record.update_any")
  const canCreateRecord = canEditProject && permissions.has("project.record.create")
  const canUploadPhoto = canEditProject && permissions.has("project.archive.upload")

  useEffect(() => {
    const controller = new AbortController()
    setState("loading")
    void (async () => {
      const result = await api.getHome(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setHome({
          ...result.data,
          receivedFiles: result.data.receivedFiles?.map(file => ({ ...file, fileName: archiveDisplayName(file.fileName) })),
        })
        setLoadedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }))
        setError(undefined)
        setState("ready")
      } else {
        setError(result.error.message)
        setState("error")
      }
    })()
    return () => controller.abort()
  }, [api, projectId, reloadKey])

  const projectInfo = useMemo(() => {
    if (home === null) return []
    const profile = home.profile
    const values: Record<string, string | null> = {
      constructionUnit: profile.constructionUnit,
      constructionPurpose: purposeLabel(profile.constructionPurpose),
      constructionSite: profile.constructionSite,
      generalConstructionUnit: profile.generalConstructionUnit,
      totalInvestmentScale: formatMoney(profile.totalInvestmentScale),
      agentConstructionUnit: profile.agentConstructionUnit,
      designUnit: profile.designUnit,
      surveyUnit: profile.surveyUnit,
      auditUnit: profile.auditUnit,
      testingUnit: profile.testingUnit,
      buildingUnit: profile.buildingUnit,
      supervisionUnit: home.companyName,
      supervisionInstitution: home.companyName,
      chiefName: home.chief?.displayName ?? null,
      chiefPhone: home.chief?.phone ?? null,
    }
    return PROJECT_INFO_FIELD_ORDER.filter(([key]) => key !== "projectName").map(([key, label]) => ({
      key,
      label: key === "supervisionInstitution" ? "监理机构" : label.replace("（元）", ""),
      value: display(values[key]),
    }))
  }, [home])

  if (state === "loading" && home?.project.id !== projectId) {
    return (
      <Page bg="paper" width="full" scene="architecture">
        <div className="grid min-h-52 place-items-center">
          <Loader label="正在加载项目首页" />
        </div>
      </Page>
    )
  }

  if (state === "error" || home === null) {
    return (
      <Page bg="paper" width="full">
        <EmptyState
          title="项目首页加载失败"
          description={error ?? "请稍后重试。"}
          actionLabel="重试"
          onAction={() => setReloadKey((key) => key + 1)}
        />
      </Page>
    )
  }

  // 下载时再加载归档模块，首页展示收件时间不依赖整套归档界面。
  const downloadFile = async (fileId: string, name: string, received = false) => {
    try {
      const [result, { saveBlob }] = await Promise.all([
        defaultArchiveApi.download(projectId, fileId, received),
        import("@/components/archive/archive-page"),
      ])
      if (!result.ok) return result.error.message
      saveBlob(result.blob, name)
      return ""
    } catch {
      return "文件下载失败，请稍后重试。"
    }
  }

  const exportWeather = async () => {
    if (exportingWeather) return
    setExportingWeather(true)
    setExportError("")
    try {
      const result = await apiRequest<{ id: string; originalName: string }>(
        `/projects/${encodeURIComponent(projectId)}/weather/export`,
        { method: "POST" },
      )
      if (!result.ok) {
        setExportError(result.error.message)
        return
      }
      const originalName = archiveDisplayName(result.data.originalName)
      setWeatherFile({ ...result.data, originalName })
      const error = await downloadFile(result.data.id, originalName)
      if (error) setExportError("已归档，请到天气情况台账重新下载。")
    } finally {
      setExportingWeather(false)
    }
  }

  const workLinks: Record<string, string> = {}
  if (permissions.has("project.archive.view")) {
    workLinks.log = "archive?folder=f88"
    workLinks.safetyLog = "archive?folder=f89"
  }
  if (permissions.has("project.record.view")) {
    workLinks.weekly = "records/weekly?view=reported"
    workLinks.monthly = "records/monthly?view=reported"
    workLinks.periodic = "records/periodic?view=reported"
    workLinks.specialCheck = "records?group=check&subType=special&view=reported"
    workLinks.externalCheck = "records?group=check&subType=external&view=reported"
  }
  if (permissions.has("project.ledger.view")) {
    workLinks.qualityNotice = "ledger?code=quality_notice"
    workLinks.safetyNotice = "ledger?code=safety_notice"
  }
  const weather = liveWeather?.record ?? home.weather.latest
  const isToday = liveWeather?.date ? liveWeather.date === weather?.recordDate : !!home.weather.today
  const showEvents = permissions.has("project.event.view")
  const eventCounts = showEvents ? taskEvents ?? home.rectificationCounts : undefined
  const showHazards = permissions.has("project.hazard.view")
  const hazardCount = home.hazards.danger.length + home.hazards.superDanger.length
  const status = COMPANY_PROJECT_STATUS_LABELS[home.project.status as CompanyProjectStatus]
  const projectPath = `/projects/${encodeURIComponent(projectId)}`
  const keyFields = ["constructionUnit", "constructionPurpose", "constructionSite", "buildingUnit", "chiefName", "chiefPhone"]
  const info = expanded ? projectInfo : projectInfo.filter((field) => keyFields.includes(field.key))

  const weatherHistory = (
    <Button variant="outline" size="sm" icon={<History aria-hidden />} onClick={() => setWeatherHistoryOpen(true)}>
      天气历史
    </Button>
  )
  const weatherExport = canUploadPhoto && permissions.has("project.archive.view") && permissions.has("project.record.view") && (
    <Button variant="outline" size="sm" loading={exportingWeather} icon={<Download aria-hidden />}
      disabled={exportingWeather || weather === null} onClick={() => void exportWeather()}>
      导出天气
    </Button>
  )
  const expandInfo = (
    <Button variant="plain" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起" : "展开全部"}
      {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
    </Button>
  )
  const openProfile = (
    <Button variant="plain" size="sm" onClick={() => setProfileOpen(true)}>
      工程概况 <IconChevronRight />
    </Button>
  )

  // 待办和天气同行。没有待办时，把天气放到未闭环事件上方，不预留空位。
  const halfWidth = columns === 1 ? pageWidth : (pageWidth - 12) / 2
  const thirdWidth = (pageWidth - 24) / 3
  const overviewColumns = Math.min(columns, 1 + Number(!!eventCounts) + Number(!!recordOverview))
  const fullRecordRow = overviewColumns === 2 && !!eventCounts && !!recordOverview
  const overviewWidth = overviewColumns === 3 ? thirdWidth : overviewColumns === 2 ? halfWidth : pageWidth
  const recordWidth = fullRecordRow ? pageWidth : overviewWidth
  const weatherWidth = hasTasks
    ? (columns === 3 ? thirdWidth : halfWidth)
    : (eventCounts ? overviewWidth : pageWidth)
  const inlineWeatherActions = weatherWidth >= 430
  const weatherPanel = (
    <Panel
      title="天气"
      action={
        <>
          {canCreateRecord && liveWeather && (
            <Button size="sm" icon={<RefreshCw aria-hidden />} variant="outline" type="button" disabled={liveWeather.busy}
              loading={liveWeather.busy} onClick={liveWeather.refresh}>
              更新天气
            </Button>
          )}
          {inlineWeatherActions ? (
            <>{weatherHistory}{weatherExport}</>
          ) : (
            <ActionMenu label="天气更多">{weatherHistory}{weatherExport}</ActionMenu>
          )}
        </>
      }
    >
      {weather === null ? (
        <span role="status" className="ly-footnote text-muted-foreground">暂无天气记录</span>
      ) : (
        <Stack gap="sm">
          <Stack direction="row" gap="md" wrap>
            <Stack direction="row" gap="sm" className="ly-headline">
              <Cloud aria-hidden size={20} />
              <span>{weather.weather}</span>
            </Stack>
            <span className="ly-headline ly-num">
              <span>{formatTemperature(weather.minimumTemperature)}</span> 至 <span>{formatTemperature(weather.maximumTemperature)}</span> ℃
            </span>
            <span className="ly-body">风力 <span>{weather.windPower} 级</span></span>
          </Stack>
          <span className="ly-footnote text-muted-foreground">
            {isToday ? "今日" : "最近"} · <span>{weather.recordDate}</span>
          </span>
        </Stack>
      )}
      {liveWeather?.error && <p role="alert" className="ly-footnote text-destructive">{liveWeather.error}</p>}
      {weatherFile && permissions.has("project.archive.view") && permissions.has("project.record.view") && (
        <ArchivePreview projectId={projectId} buttonLabel="预览已导出的天气台账"
          file={{ id: weatherFile.id, fileName: weatherFile.originalName.replace(/\.xlsx$/iu, ""), extension: "xlsx" }} />
      )}
      {exportError && <p role="alert" className="ly-body text-destructive">{exportError}</p>}
    </Panel>
  )

  const photoPanel = (
    <PhotoCarousel
      projectId={projectId}
      photos={home.photos}
      canUpload={canUploadPhoto}
      onCapture={canCreateRecord && permissions.has("project.record.view")
        ? () => navigateTo(`${projectPath}/records?camera=1`)
        : undefined}
      api={api}
      onUploaded={() => setReloadKey((key) => key + 1)}
    />
  )
  const hasFieldData = records.data?.days.some((day) => day.passed + day.failed > 0 || day.parts > 0)
  const fieldWidth = columns === 3 && records.data ? thirdWidth : halfWidth
  const investmentPanel = <InvestmentPanel investment={home.investment} width={fieldWidth} />
  const dailyAction = showRecords && (
    <Button variant="primary" size="sm" icon={<ListChecks aria-hidden />}
      onClick={() => navigateTo(`${projectPath}/records`)}>每日记录</Button>
  )
  const progressPanel = <ProgressPanel home={home} onEdit={canUpdateAny ? () => setRatioOpen(true) : undefined} />
  const showExpiry = permissions.has("project.ledger.view")
  const pairHazards = showExpiry && pageWidth >= 900
  const hazardWidth = pairHazards ? halfWidth : pageWidth
  const recordChart = (chart: RecordChart) => records.data && (
    <HomeAnalysisCard key={`${projectId}-${chart}`} group="records" records={records.data}
      chart={chart} width={fieldWidth} version={taskVersion ?? reloadKey} />
  )
  const analysis = (group: AnalysisProps["group"], width = pageWidth) => (
    <HomeAnalysisCard key={`${projectId}-${group}-${showEvents}-${showHazards}`}
      group={group} projectId={projectId} permissions={permissions}
      width={width} version={taskVersion ?? reloadKey} />
  )

  const fullWorkRow = records.data && columns === 2 && !hasFieldData
  const dailyPanel = (
    <Panel className={fullWorkRow ? "home-daily col-span-full" : "home-daily flex-1"}
      title="监理日常工作" flush={pageWidth < 320} action={
      <Stack direction="row" gap="sm" className="relative">
        <details className="home-daily-help">
          <summary aria-label="统计说明"><Info size={17} aria-hidden /></summary>
          <p>日志按归档份数与施工天数对照，通知单显示已完成数和总数。报表与检查不含暂存。</p>
        </details>
        {!recordOverview && dailyAction}
      </Stack>
    }>
      <List label="监理日常工作" columns="minmax(120px, 1fr) minmax(0, max-content)">
        {home.dailyWork.items.map((item) => {
          const Icon = workIcons[item.key] ?? FileText
          const ratio = logProgress(item)
          const href = workLinks[item.key]
          const view = href && (item.notice || !item.pending)
            ? () => navigateTo(`${projectPath}/${href}`)
            : undefined
          return (
            <ListRow key={item.key} onClick={view} tabIndex={view ? -1 : undefined}>
              <Stack role="cell" gap="xs">
                <Stack direction="row" gap="sm">
                  <Icon aria-hidden size={16} strokeWidth={1.6} className="hidden shrink-0 sm:block" />
                  <span>{item.label}</span>
                </Stack>
                {ratio !== null && (
                  <div className="home-log-progress">
                    <Progress ariaLabel={item.label} value={ratio} />
                  </div>
                )}
                {item.notice && permissions.has("project.ledger.view") && (
                  <Stack direction="row" gap="sm" wrap className="ly-footnote text-muted-foreground">
                    <span>已通过 {item.notice.approved} 份</span>
                    {item.notice.pending > 0 && <span>待审批 {item.notice.pending} 份</span>}
                  </Stack>
                )}
              </Stack>
              <Stack role="cell" direction="row" gap="xs" className="ly-r">
                <span className={item.pending ? "text-muted-foreground" : "ly-num"}>
                  {item.value.replace(/(\d)(份|次|天)/gu, "$1 $2")}
                </span>
                {view && (
                  <IconButton
                    size="sm"
                    label={`查看${item.label}${item.notice ? "台账" : ""}`}
                    onClick={view}
                  >
                    <IconChevronRight />
                  </IconButton>
                )}
              </Stack>
            </ListRow>
          )
        })}
      </List>
    </Panel>
  )

  // 空的验收、投入卡片共用一列。缩放时只改变列数，保留照片位置和统计周期。
  const fieldColumns = records.data ? columns : Math.min(2, columns)
  const workBelowPhotos = hasFieldData && home.photos.length === 0
  const fieldPanels = (
    <Grid columns={fieldColumns} gap="md">
      <Stack gap="md">
        {photoPanel}
        {workBelowPhotos ? dailyPanel : investmentPanel}
      </Stack>
      {records.data && (
        <Stack gap="md">
          {recordChart("acceptance")}
          {hasFieldData && (workBelowPhotos ? investmentPanel : dailyPanel)}
          {!hasFieldData && recordChart("resources")}
          {!hasFieldData && recordChart("composition")}
        </Stack>
      )}
      {hasFieldData ? (
        <Grid columns={columns === 2 ? 2 : 1} gap="md" className={columns === 2 ? "col-span-full" : undefined}>
          {recordChart("resources")}
          {recordChart("composition")}
        </Grid>
      ) : dailyPanel}
    </Grid>
  )

  return (
    <Page bg="paper" width="full" layout="flow" scene="architecture">
      <div ref={pageBody} className="project-home">
        {home.teamSummary && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card px-4 py-2 ly-body">
            <span className="inline-flex items-center gap-2 font-medium"><Users size={16} />项目团队</span>
            <span>在册监理 {home.teamSummary.memberCount} 人</span>
            {home.teamSummary.requiredCount === 0 ? (
              <span className="text-muted-foreground">待设置分工</span>
            ) : (
              <Button variant="plain" onClick={() => navigateTo(`/projects/${projectId}/team?filter=vacant`)}>
                待分配 {home.teamSummary.vacantCount} 项
              </Button>
            )}
            <div className="ml-auto flex items-center gap-2">
              {home.teamMember && <Button variant="plain" onClick={() => navigateTo(`/projects/${projectId}/team?filter=mine`)}>我的分工</Button>}
              <Button variant="secondary" onClick={() => navigateTo(`/projects/${projectId}/team`)}>查看团队</Button>
            </div>
          </div>
        )}
        {hasTasks && (
          <Grid columns={columns} gap="md">
            <div className={columns === 3 ? "col-span-2 min-w-0" : "min-w-0"}>
              <ProjectTaskSummary columns={columns === 3 ? 2 : 1} />
            </div>
            {columns > 1 && weatherPanel}
          </Grid>
        )}
        {!!home.receivedFiles?.length && (
          <Panel title="本单位收到的资料">
            <ul className="max-h-72 divide-y overflow-y-auto">
              {home.receivedFiles.map((file) => (
                <li key={file.id} className="flex flex-wrap items-center gap-x-3 py-2">
                  <span className="line-clamp-2 min-w-40 flex-1 break-all" title={`${file.fileName}.${file.extension}`}>{file.fileName}.{file.extension}</span>
                  <span className="ly-footnote text-muted-foreground">{formatLocalDateTime(file.uploadedAt)}</span>
                  <ActionMenu keepMounted>
                    {canPreviewFile(file.extension) && <ArchivePreview projectId={projectId} file={file} received />}
                    <Button size="sm" variant="outline" icon={<Download aria-hidden />} aria-label={`下载 ${file.fileName}`} onClick={async () => {
                      setReceivedError("")
                      const error = await downloadFile(file.id, `${file.fileName}.${file.extension}`, true)
                      if (error) setReceivedError(error)
                    }}>下载</Button>
                  </ActionMenu>
                </li>
              ))}
            </ul>
            {receivedError && <p role="alert" className="text-destructive">{receivedError}</p>}
          </Panel>
        )}

        {!!home.rectifications?.length && (
          <ContractorInbox notices={home.rectifications} projectId={projectId} canReply={canEditProject}
            onSaved={refreshHome} />
        )}

        {!hasTasks && !eventCounts && columns > 1 && weatherPanel}
        <Grid columns={overviewColumns} gap="md">
          {eventCounts && (
            <Stack gap="md">
              {!hasTasks && columns > 1 && weatherPanel}
              <EventAnalysis counts={eventCounts} projectPath={projectPath} compact={overviewWidth < 320} />
            </Stack>
          )}
          {progressPanel}
          {recordOverview && (
            <div className={fullRecordRow ? "col-span-full min-w-0" : "min-w-0"}>
              <RecordAnalysis key={projectId} data={records.data} retry={records.retry}
                width={recordWidth} action={dailyAction} />
            </div>
          )}
        </Grid>
        {columns === 1 && weatherPanel}
        {(showEvents || showHazards) && analysis("quality")}
        <Grid columns={pairHazards ? 2 : 1} gap="md">
          <Panel title="危大工程管理"
            action={showHazards && (
              <Button variant="plain" size="sm" aria-label={`查看危大工程（${formatNumber(hazardCount)} 项）`}
                onClick={() => navigateTo(`${projectPath}/hazards`)}>
                <span>查看<span className="hidden sm:inline">危大工程</span>（{formatNumber(hazardCount)} 项）</span>
                <IconChevronRight />
              </Button>
            )}
          >
            <Grid columns={hazardWidth >= 860 ? 2 : 1} gap="md">
              {(
                [
                  ["危大工程", home.hazards.danger],
                  ["超危大工程", home.hazards.superDanger],
                ] as const
              ).map(([title, items]) => (
                <div key={title} className="home-hazards space-y-2">
                  <div className="flex items-center justify-between ly-footnote text-muted-foreground">
                    <h4 className="font-medium">{title}</h4>
                    <span>{items.length ? `${items.length} 项` : "暂无记录"}</span>
                  </div>
                  {items.length > 0 && (
                    <List className="cspms-data" label={title} columns="1fr 1.3fr minmax(84px, 18%) 40px">
                      <ListHead columns={[
                        { key: "category", label: home.hazards.columns[1] },
                        { key: "part", label: home.hazards.columns[2] },
                        { key: "status", label: home.hazards.columns[3] },
                        { key: "index", label: home.hazards.columns[0], align: "end" },
                      ]} />
                      {hazardRows(items)}
                    </List>
                  )}
                </div>
              ))}
            </Grid>
          </Panel>
          {showExpiry && analysis("expiry", pairHazards ? halfWidth : pageWidth)}
        </Grid>
        {fieldPanels}
        {showRecords && analysis("staff")}
        <Panel title="项目信息"
          action={pageWidth >= 430 ? (
            <Stack direction="row" gap="sm">{expandInfo}{openProfile}</Stack>
          ) : (
            <ActionMenu label="项目信息更多">{expandInfo}{openProfile}</ActionMenu>
          )}
        >
          <Stack gap="md">
            <Stack direction="row" justify="between" gap="sm" wrap>
              <Stack direction="row" gap="sm" wrap className="min-w-0">
                <h2 className="ly-title wrap-anywhere">{home.project.name}</h2>
                {status && <StatusTag status={status} />}
              </Stack>
              <Stack direction="row" gap="xs">
                <span className="ly-footnote text-muted-foreground">更新于 {loadedAt}</span>
                <IconButton label="刷新" disabled={state === "loading"} onClick={refreshHome}>
                  <RefreshCw size={16} />
                </IconButton>
              </Stack>
            </Stack>
            <KeyValue columns={pageWidth >= 900 ? 3 : pageWidth >= 520 ? 2 : 1} items={info} />
          </Stack>
        </Panel>
      </div>

      <ProfileDialog
        projectId={projectId}
        open={profileOpen}
        onOpenChange={setProfileOpen}
        profile={home.profile}
        canEdit={canUpdateAny}
        api={api}
        onSaved={() => setReloadKey((key) => key + 1)}
      />

      <WeatherHistoryDialog
        projectId={projectId}
        open={weatherHistoryOpen}
        onOpenChange={setWeatherHistoryOpen}
        api={api}
      />

      <RatioDialog
        open={ratioOpen}
        initial={home.profile.physicalProgressRatio}
        onOpenChange={setRatioOpen}
        onSave={async (ratio) => {
          const result = await api.updateProgressRatio(projectId, ratio)
          if (result.ok) {
            setHome((current) => current && ({
              ...current,
              profile: { ...current.profile, physicalProgressRatio: result.data.physicalProgressRatio },
            }))
          }
          return result
        }}
      />
    </Page>
  )
}
