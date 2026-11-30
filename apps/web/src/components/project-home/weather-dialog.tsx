import { useEffect, useState } from "react"
import { History } from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { StatusTag } from "@/components/business/status-tag"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

import { defaultProjectHomeApi } from "./project-home-api"
import { WEATHER_OPTIONS, type ProjectHomeApi, type WeatherRecord } from "./types"

const WEATHER_GROUPS: FormDialogGroup[] = [{ id: "weather", title: "天气" }]

const WEATHER_FIELDS: FormDialogField[] = [
  {
    id: "weather",
    groupId: "weather",
    label: "天气",
    required: true,
    type: "select",
    options: WEATHER_OPTIONS.map((value) => ({ value, label: value })),
  },
  {
    id: "windPower",
    groupId: "weather",
    label: "风力（单位：级）",
    required: true,
    type: "text",
    placeholder: "0～17",
  },
  { id: "maximumTemperature", groupId: "weather", label: "最高温度", required: true, type: "text" },
  { id: "minimumTemperature", groupId: "weather", label: "最低温度", required: true, type: "text" },
]

const EMPTY_VALUES: FormDialogValues = {
  weather: "",
  windPower: "",
  maximumTemperature: "",
  minimumTemperature: "",
}

function valuesOf(record: WeatherRecord | undefined): FormDialogValues {
  if (record === undefined) return { ...EMPTY_VALUES }
  return {
    weather: record.weather,
    windPower: String(record.windPower),
    maximumTemperature: record.maximumTemperature,
    minimumTemperature: record.minimumTemperature,
  }
}

function parseTemperature(value: string): number | undefined {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric >= -99.9 && numeric <= 99.9 ? numeric : undefined
}

export interface WeatherDialogProps {
  readonly projectId: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly mode: "create" | "update"
  readonly record?: WeatherRecord
  readonly api?: ProjectHomeApi
  readonly onSaved?: (record: WeatherRecord) => void
}

/** 天气填写/修改弹窗；每日记录页的自动弹出与首页「修改」共用。 */
export function WeatherDialog({
  projectId,
  open,
  onOpenChange,
  mode,
  record,
  api = defaultProjectHomeApi,
  onSaved,
}: WeatherDialogProps) {
  const [values, setValues] = useState<FormDialogValues>(() => valuesOf(record))
  const [error, setError] = useState<string | undefined>()

  useEffect(() => {
    if (!open) return
    setValues(valuesOf(record))
    setError(undefined)
  }, [open, record])

  const dirty = Object.keys(EMPTY_VALUES).some((key) => (values[key] ?? "") !== (valuesOf(record)[key] ?? ""))

  const handleSave = async (next: FormDialogValues) => {
    const weather = next.weather ?? ""
    if (!(WEATHER_OPTIONS as readonly string[]).includes(weather)) {
      setError("请选择天气")
      return false
    }
    const windPower = Number(next.windPower)
    if (!Number.isInteger(windPower) || windPower < 0 || windPower > 17) {
      setError("风力须为 0～17 的整数")
      return false
    }
    const maximumTemperature = parseTemperature(next.maximumTemperature ?? "")
    const minimumTemperature = parseTemperature(next.minimumTemperature ?? "")
    if (maximumTemperature === undefined || minimumTemperature === undefined) {
      setError("温度须为 -99.9～99.9 的数字")
      return false
    }
    setError(undefined)
    const input = { weather, windPower, maximumTemperature, minimumTemperature }
    const result =
      mode === "create"
        ? await api.createWeather(projectId, input)
        : await api.updateWeather(projectId, record?.id ?? "", input)
    if (!result.ok) {
      setError(result.error.message)
      return false
    }
    setValues(valuesOf(result.data))
    onSaved?.(result.data)
    onOpenChange(false)
    return true
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "create" ? "填写天气" : "修改天气"}
      description={error ?? "每个项目每天一条天气记录，只能修改本日那条。"}
      descriptionRole={error === undefined ? undefined : "alert"}
      groups={WEATHER_GROUPS}
      fields={WEATHER_FIELDS}
      values={values}
      onFieldChange={(fieldId, value) => {
        setValues((current) => ({ ...current, [fieldId]: value }))
        setError(undefined)
      }}
      dirty={dirty}
      onCancel={() => setValues(valuesOf(record))}
      onDraft={() => undefined}
      onSave={handleSave}
      hideDraftAction
    />
  )
}

export interface WeatherHistoryDialogProps {
  readonly projectId: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly api?: ProjectHomeApi
}

const HISTORY_PAGE_SIZE = 10

/** 天气「更多」历史：日期、天气、风力、最高温度、最低温度。 */
export function WeatherHistoryDialog({
  projectId,
  open,
  onOpenChange,
  api = defaultProjectHomeApi,
}: WeatherHistoryDialogProps) {
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<readonly WeatherRecord[]>([])
  const [total, setTotal] = useState(0)
  const [state, setState] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState<string | undefined>()

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setState("loading")
    void (async () => {
      const result = await api.listWeather(projectId, page, HISTORY_PAGE_SIZE)
      if (controller.signal.aborted) return
      if (result.ok) {
        setItems(result.data.items)
        setTotal(result.data.total)
        setState("ready")
        setError(undefined)
      } else {
        setError(result.error.message)
        setState("error")
      }
    })()
    return () => controller.abort()
  }, [api, open, page, projectId])

  useEffect(() => {
    if (open) setPage(1)
  }, [open])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History aria-hidden="true" className="size-4" />
            天气记录
          </DialogTitle>
          <DialogDescription>按日期倒序显示本项目的天气填写记录。</DialogDescription>
        </DialogHeader>
        {state === "error" ? (
          <p role="alert" className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">
            {error ?? "天气记录加载失败"}
          </p>
        ) : state === "loading" ? (
          <p role="status" className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">
            加载中…
          </p>
        ) : items.length === 0 ? (
          <EmptyState title="暂无天气记录" description="填写本日天气后会显示在这里。" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>日期</TableHead>
                <TableHead>天气</TableHead>
                <TableHead>风力</TableHead>
                <TableHead>最高温度</TableHead>
                <TableHead>最低温度</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="tnum">{item.recordDate}</TableCell>
                  <TableCell>
                    <StatusTag status={item.weather} />
                  </TableCell>
                  <TableCell className="tnum">{item.windPower} 级</TableCell>
                  <TableCell className="tnum">{formatTemperature(item.maximumTemperature)}</TableCell>
                  <TableCell className="tnum">{formatTemperature(item.minimumTemperature)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <DialogFooter className="flex-col gap-3 sm:flex-col">
          <Pagination
            total={state === "loading" ? -1 : total}
            page={page}
            pageSize={HISTORY_PAGE_SIZE}
            onPageChange={setPage}
          />
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 温度去掉无意义的 `.0`，其余原样显示。 */
export function formatTemperature(value: string): string {
  return value.endsWith(".0") ? value.slice(0, -2) : value
}