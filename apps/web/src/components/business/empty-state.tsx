import { Empty, Stack } from "@lanyun/ui"
import { Button } from "@/components/ui/button"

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

function EmptyState({
  title = "暂无数据",
  description,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  className,
}: EmptyStateProps) {
  return (
    <div data-slot="empty-state" role="status" className={className}>
      <Empty
        title={title}
        description={description}
        action={(actionLabel || secondaryLabel) && (
          <Stack direction="row" gap="sm" wrap>
            {secondaryLabel && (
              <Button type="button" variant="outline" size="sm" onClick={onSecondary}>
                {secondaryLabel}
              </Button>
            )}
            {actionLabel && (
              <Button type="button" size="sm" onClick={onAction}>
                {actionLabel}
              </Button>
            )}
          </Stack>
        )}
      />
    </div>
  )
}

export { EmptyState }
export type { EmptyStateProps }
