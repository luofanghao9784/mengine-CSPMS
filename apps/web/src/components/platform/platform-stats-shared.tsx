import { AlertTriangle, RotateCw } from "lucide-react"

import { Button } from "@/components/ui/button"

const countFormatter = new Intl.NumberFormat("zh-CN")

/** 统计数字统一千分位，空值不转成 0。 */
export function formatCount(value: number): string {
  return countFormatter.format(value)
}

/** 统计页加载失败：错误态 + 重新加载，不把失败渲染成空数据。 */
export function PlatformStatsError({
  message,
  onRetry,
}: {
  message: string
  onRetry: () => void
}) {
  return (
    <div
      data-slot="platform-stats-error"
      role="alert"
      className="flex flex-col items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-5 py-4"
    >
      <div className="flex items-center gap-2 ly-body font-medium text-foreground">
        <AlertTriangle aria-hidden="true" className="size-4 text-destructive" />
        <span>统计加载失败</span>
      </div>
      <p className="ly-footnote leading-5 text-muted-foreground">{message}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        <RotateCw aria-hidden="true" />
        重新加载
      </Button>
    </div>
  )
}

/** 规格口径未采集到的部分只写「待核」，不显示假数字。 */
export function PendingValue({ label }: { label: string }) {
  return (
    <span
      data-slot="platform-stats-pending"
      data-hint={`${label}待核实`}
      className="ly-body font-medium text-muted-foreground"
    >
      待核
    </span>
  )
}
