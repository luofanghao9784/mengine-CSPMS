import { List, ListHead, ListRow, Loader, Section } from "@lanyun/ui"
import { useEffect, useState } from "react"
import { History } from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { StatusTag } from "@/components/business/status-tag"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { defaultProjectHomeApi } from "./project-home-api"
import type { ProjectHomeApi, WeatherRecord } from "./types"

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
  const compact = useCompactDetail(open)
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
      <DialogContent kind="detail">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History aria-hidden="true" className="size-4" />
            天气记录
          </DialogTitle>
          <DialogDescription>按日期倒序显示本项目的天气填写记录。</DialogDescription>
        </DialogHeader>
        {state === "error" ? (
          <p role="alert" className="rounded-xl bg-muted p-4 ly-body text-muted-foreground">
            {error ?? "天气记录加载失败"}
          </p>
        ) : state === "loading" ? (
          <div className="grid min-h-32 place-items-center">
            <Loader label="正在读取天气记录…" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无天气记录" description="填写本日天气后会显示在这里。" />
        ) : (
          <Section title="天气明细" meta={`共 ${total} 条`} flush>
            {compact ? (
              <ul className="divide-y px-4">
                {items.map((item) => (
                  <li className="space-y-2 py-3 ly-body tnum" key={item.id}>
                    <div className="flex flex-wrap items-center gap-2">
                      <time dateTime={item.recordDate}>{item.recordDate}</time>
                      <StatusTag status={item.weather} />
                      <span className="ml-auto">风力 {item.windPower} 级</span>
                    </div>
                    <div className="flex flex-wrap justify-between gap-2 ly-footnote text-muted-foreground">
                      <span>最高温度 {formatTemperature(item.maximumTemperature)} ℃</span>
                      <span>最低温度 {formatTemperature(item.minimumTemperature)} ℃</span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <List className="cspms-data" label="天气记录" columns="108px repeat(4, 1fr)" minWidth={500}>
                <ListHead columns={[
                  { key: "date", label: "日期", align: "end" },
                  { key: "weather", label: "天气" },
                  { key: "maximum", label: "最高温度", align: "end" },
                  { key: "minimum", label: "最低温度", align: "end" },
                  { key: "wind", label: "风力", align: "end" },
                ]} />
                {items.map((item) => (
                  <ListRow key={item.id}>
                    <div role="cell" className="ly-num ly-r font-medium">{item.recordDate}</div>
                    <div role="cell">
                      <StatusTag status={item.weather} />
                    </div>
                    <div role="cell" className="ly-num ly-r">{formatTemperature(item.maximumTemperature)}</div>
                    <div role="cell" className="ly-num ly-r">{formatTemperature(item.minimumTemperature)}</div>
                    <div role="cell" className="ly-num ly-r">{item.windPower} 级</div>
                  </ListRow>
                ))}
              </List>
            )}
          </Section>
        )}
        <DialogFooter className="w-full">
          <Pagination
            total={state === "loading" ? -1 : total}
            page={page}
            pageSize={HISTORY_PAGE_SIZE}
            onPageChange={setPage}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 温度去掉无意义的 `.0`，其余原样显示。 */
export function formatTemperature(value: string): string {
  return value.endsWith(".0") ? value.slice(0, -2) : value
}
