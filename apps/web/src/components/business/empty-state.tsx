import { Inbox } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "cn"

type EmptyStateProps = {
  title?: string
  description?: string
  /** 主操作文案；不传则不渲染操作区。 */
  actionLabel?: string
  onAction?: () => void
  /** 次要操作文案，与主操作成对出现。 */
  secondaryLabel?: string
  onSecondary?: () => void
  className?: string
}

/** 空状态：图标 + 标题 + 说明 + 可选操作。 */
function EmptyState({
  title = "暂无数据",
  description = "当前筛选条件下没有记录，可以调整筛选条件后重试。",
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  className,
}: EmptyStateProps) {
  const hasActions = Boolean(actionLabel || secondaryLabel)

  return (
    <div
      data-slot="empty-state"
      role="status"
      className={cn(
        "flex flex-col items-center justify-center px-6 py-16 text-center",
        className
      )}
    >
      <div className="flex size-12 items-center justify-center rounded-lg border border-dashed border-border bg-muted/50 text-muted-foreground">
        <Inbox aria-hidden="true" className="size-5" />
      </div>
      <p className="mt-4 text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{description}</p>
      {hasActions && (
        <div className="mt-5 flex gap-2">
          {secondaryLabel && (
            <Button variant="outline" size="sm" onClick={onSecondary}>
              {secondaryLabel}
            </Button>
          )}
          {actionLabel && (
            <Button size="sm" onClick={onAction}>
              {actionLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export { EmptyState }
export type { EmptyStateProps }
