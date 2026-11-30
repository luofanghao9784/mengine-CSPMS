import { useEffect, useMemo, useState, type ReactNode } from "react"
import {
  CalendarDays,
  CloudSun,
  HardHat,
  Image as ImageIcon,
  Info,
  ListChecks,
  RefreshCw,
  Wallet,
} from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { StatusTag } from "@/components/business/status-tag"
import { TableSkeleton } from "@/components/business/skeletons"
import { Button } from "@/components/ui/button"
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

import { PhotoCarousel } from "./photo-carousel"
import { ProfileDialog } from "./profile-dialog"
import { defaultProjectHomeApi } from "./project-home-api"
import {
  CONSTRUCTION_PURPOSE_OPTIONS,
  HAZARD_STATUS_META,
  INVESTMENT_FIELD_ORDER,
  PROJECT_INFO_FIELD_ORDER,
  type ProjectHomeApi,
  type ProjectHomeData,
  type ProjectHomeHazard,
  type ProjectHomeResult,
  type WeatherRecord,
} from "./types"
import { WeatherDialog, WeatherHistoryDialog, formatTemperature } from "./weather-dialog"

export interface ProjectHomePageProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: ProjectHomeApi
}

function Card({
  title,
  icon,
  actions,
  children,
  className,
}: {
  readonly title: string
  readonly icon: ReactNode
  readonly actions?: ReactNode
  readonly children: ReactNode
  readonly className?: string
}) {
  return (
    <section className={`rounded-xl bg-card p-4 ring-1 ring-foreground/10 ${className ?? ""}`}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-heading text-sm font-semibold">
          {icon}
          {title}
        </h3>
        {actions === undefined ? null : <div className="flex gap-1">{actions}</div>}
      </header>
      {children}
    </section>
  )
}

function FieldRow({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-dashed py-1.5 last:border-0">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="tnum text-right text-sm break-all">{value}</dd>
    </div>
  )
}

function display(value: string | null | undefined): string {
  return value === null || value === undefined || value.length === 0 ? "—" : value
}

function purposeLabel(value: number | null): string | null {
  return CONSTRUCTION_PURPOSE_OPTIONS.find((option) => option.value === value)?.label ?? null
}

function hazardRows(items: readonly ProjectHomeHazard[]) {
  if (items.length === 0) {
    return (
      <TableRow>
        <TableCell colSpan={4} className="py-6 text-center text-xs text-muted-foreground">
          暂无记录
        </TableCell>
      </TableRow>
    )
  }
  return items.map((item, index) => {
    const meta = HAZARD_STATUS_META[item.status as 0 | 1 | 2]
    return (
      <TableRow key={item.id}>
        <TableCell className="tnum">{index + 1}</TableCell>
        <TableCell>{item.categoryName}</TableCell>
        <TableCell>{item.part}</TableCell>
        <TableCell>
          <StatusTag status={meta?.label ?? "待接入"} tone={meta?.tone} />
        </TableCell>
      </TableRow>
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
    const ratio = numeric === null ? null : numeric.toFixed(2)
    const result = await onSave(ratio)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>修改形象进度完成比例</DialogTitle>
          <DialogDescription>填写 0～100，最多两位小数；清空表示未填写。</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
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
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={() => void submit()}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ProjectHomePage({
  projectId,
  permissions,
  api = defaultProjectHomeApi,
}: ProjectHomePageProps) {
  const [home, setHome] = useState<ProjectHomeData | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState<string | undefined>()
  const [reloadKey, setReloadKey] = useState(0)

  const [profileOpen, setProfileOpen] = useState(false)
  const [weatherHistoryOpen, setWeatherHistoryOpen] = useState(false)
  const [weatherEdit, setWeatherEdit] = useState<WeatherRecord | undefined>()
  const [ratioOpen, setRatioOpen] = useState(false)

  const canUpdateAny = permissions.has("project.record.update_any")
  const canCreateWeather = permissions.has("project.record.create")
  const canUploadPhoto = permissions.has("project.archive.upload")

  useEffect(() => {
    const controller = new AbortController()
    setState("loading")
    void (async () => {
      const result = await api.getHome(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setHome(result.data)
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
      projectName: home.project.name,
      constructionUnit: profile.constructionUnit,
      constructionPurpose: purposeLabel(profile.constructionPurpose),
      constructionSite: profile.constructionSite,
      generalConstructionUnit: profile.generalConstructionUnit,
      totalInvestmentScale: profile.totalInvestmentScale,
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
    return PROJECT_INFO_FIELD_ORDER.map(([key, label]) => ({
      label,
      value: display(values[key]),
    }))
  }, [home])

  const investment = useMemo(() => {
    if (home === null) return []
    const values: Record<string, string> = {
      buildingInvestment: display(home.investment.buildingInvestment),
      completedValue: home.investment.completedValue,
      investmentRatio:
        home.investment.ratio === null ? "—" : `${home.investment.ratio}%`,
      payableAmount: home.investment.payableAmount,
      actualPaidAmount: home.investment.actualPaidAmount,
    }
    return INVESTMENT_FIELD_ORDER.map(([key, label]) => ({ label, value: values[key] ?? "—" }))
  }, [home])

  if (state === "loading") {
    return (
      <div className="mx-auto max-w-[1200px] space-y-4 p-2" aria-busy="true">
        <p role="status" className="sr-only">
          项目首页
        </p>
        <TableSkeleton rows={5} columnWidths={[160, 220, 180, 120]} />
      </div>
    )
  }

  if (state === "error" || home === null) {
    return (
      <div className="mx-auto max-w-[1200px]">
        <EmptyState
          title="项目首页加载失败"
          description={error ?? "请稍后重试。"}
          actionLabel="重试"
          onAction={() => setReloadKey((key) => key + 1)}
        />
      </div>
    )
  }

  const weather = home.weather.latest
  const progress = home.constructionProgress
  const progressDays =
    progress.totalDays === null
      ? `${progress.constructedDays}天`
      : `${progress.constructedDays}/${progress.totalDays}天`
  const progressRatio = progress.ratio === null ? "—" : `${progress.ratio}%`

  return (
    <div className="mx-auto max-w-[1200px] space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-lg font-semibold">工程管理-数据看板</h2>
          <p className="text-xs text-muted-foreground">
            {home.project.name}
            {home.project.endDate === null ? "" : ` · 计划竣工 ${home.project.endDate}`}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={() => setReloadKey((key) => key + 1)}
        >
          <RefreshCw aria-hidden="true" className="size-3.5" />
          刷新
        </Button>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="天气"
          icon={<CloudSun aria-hidden="true" className="size-4 text-muted-foreground" />}
          actions={
            <>
              <Button variant="ghost" size="sm" type="button" onClick={() => setWeatherHistoryOpen(true)}>
                更多
              </Button>
              {canCreateWeather && home.weather.canModifyToday ? (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => setWeatherEdit(home.weather.today ?? undefined)}
                >
                  修改
                </Button>
              ) : null}
            </>
          }
        >
          {weather === null ? (
            <EmptyState
              title="暂无天气记录"
              description="填写本日天气后会显示在这里。"
              className="py-8"
            />
          ) : (
            <dl>
              <FieldRow label="天气最后填写时间" value={weather.recordDate} />
              <FieldRow label="天气" value={weather.weather} />
              <FieldRow label="风力" value={`${weather.windPower} 级`} />
              <FieldRow label="最高温度" value={formatTemperature(weather.maximumTemperature)} />
              <FieldRow label="最低温度" value={formatTemperature(weather.minimumTemperature)} />
            </dl>
          )}
        </Card>

        <Card
          title="项目信息"
          icon={<Info aria-hidden="true" className="size-4 text-muted-foreground" />}
          actions={
            <Button variant="ghost" size="sm" type="button" onClick={() => setProfileOpen(true)}>
              更多
            </Button>
          }
        >
          <dl className="grid gap-x-6 sm:grid-cols-2">
            {projectInfo.map((row) => (
              <FieldRow key={row.label} label={row.label} value={row.value} />
            ))}
          </dl>
        </Card>

        <Card
          title="投资指标"
          icon={<Wallet aria-hidden="true" className="size-4 text-muted-foreground" />}
        >
          <dl>
            {investment.map((row) => (
              <FieldRow key={row.label} label={row.label} value={row.value} />
            ))}
            <div className="flex items-baseline justify-between gap-3 border-b border-dashed py-1.5">
              <dt className="text-xs text-muted-foreground">形象进度完成比例</dt>
              <dd className="flex items-center gap-2 text-sm">
                <span className="tnum">
                  {home.profile.physicalProgressRatio === null
                    ? "—"
                    : `${home.profile.physicalProgressRatio}%`}
                </span>
                {canUpdateAny ? (
                  <Button variant="outline" size="sm" type="button" onClick={() => setRatioOpen(true)}>
                    修改
                  </Button>
                ) : null}
              </dd>
            </div>
          </dl>
        </Card>

        <Card
          title="建设进度"
          icon={<CalendarDays aria-hidden="true" className="size-4 text-muted-foreground" />}
        >
          <dl>
            <FieldRow label="已施工天数" value={progressDays} />
            <FieldRow label="工程进度比例" value={progressRatio} />
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">
            计划工期 {home.project.startDate} 至 {display(home.project.endDate)}
          </p>
        </Card>

        <Card
          title="监理日常工作"
          icon={<ListChecks aria-hidden="true" className="size-4 text-muted-foreground" />}
        >
          <ul className="divide-y">
            {home.dailyWork.items.map((item) => (
              <li key={item.key} className="flex items-center justify-between gap-3 py-2">
                <span className="text-sm">{item.label}</span>
                <span
                  className={
                    item.pending
                      ? "text-xs text-muted-foreground"
                      : "tnum text-sm font-medium"
                  }
                >
                  {item.value}
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card
          title="现场进度照片"
          icon={<ImageIcon aria-hidden="true" className="size-4 text-muted-foreground" />}
        >
          <PhotoCarousel
            projectId={projectId}
            photos={home.photos}
            canUpload={canUploadPhoto}
            api={api}
            onUploaded={() => setReloadKey((key) => key + 1)}
          />
        </Card>

        <Card
          title="危大工程管理"
          icon={<HardHat aria-hidden="true" className="size-4 text-muted-foreground" />}
          className="lg:col-span-2"
        >
          <div className="grid gap-4 xl:grid-cols-2">
            {(
              [
                ["危大工程", home.hazards.danger],
                ["超危大工程", home.hazards.superDanger],
              ] as const
            ).map(([title, items]) => (
              <div key={title} className="space-y-2">
                <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
                <Table>
                  <TableHeader>
                    <TableRow>
                      {home.hazards.columns.map((column) => (
                        <TableHead key={column}>{column}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>{hazardRows(items)}</TableBody>
                </Table>
              </div>
            ))}
          </div>
        </Card>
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

      <WeatherDialog
        projectId={projectId}
        open={weatherEdit !== undefined}
        onOpenChange={(open) => {
          if (!open) setWeatherEdit(undefined)
        }}
        mode="update"
        record={weatherEdit}
        api={api}
        onSaved={() => setReloadKey((key) => key + 1)}
      />

      <RatioDialog
        open={ratioOpen}
        initial={home.profile.physicalProgressRatio}
        onOpenChange={setRatioOpen}
        onSave={(ratio) => api.updateProgressRatio(projectId, ratio)}
      />
    </div>
  )
}