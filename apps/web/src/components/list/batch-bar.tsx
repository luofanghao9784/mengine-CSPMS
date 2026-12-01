import { useState, type CSSProperties } from "react"
import { Trash2, X } from "lucide-react"

import { motionVars } from "@/components/motion/tokens"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "cn"

export type BatchAction = {
  id: string
  label: string
  variant?: "default" | "destructive" | "outline" | "ghost"
  /** 为 false 时不渲染按钮，回调也不会被触发。 */
  visible: boolean
  onAction: (selectedIds: ReadonlySet<string>) => void
  /** 为 true 时点击先弹出二次确认。 */
  requireConfirm?: boolean
  confirmTitle?: string
  confirmDescription?: string
  /** 二次确认按钮文案；不传时保持「确认删除」。 */
  confirmLabel?: string
  /** 二次确认按钮样式；不传时保持 destructive。 */
  confirmVariant?: "default" | "destructive"
}

export type BatchBarProps = {
  selectedIds: ReadonlySet<string>
  totalSelectable?: number
  onSelectAll?: () => void
  onDeselectAll?: () => void
  actions?: BatchAction[]
  className?: string
}

/**
 * 勾选后出现的批量操作栏。未勾选时不渲染。
 * 权限通过各 action 的 `visible` 注入，无权限不显示按钮。
 */
function BatchBar({
  selectedIds,
  totalSelectable,
  onSelectAll,
  onDeselectAll,
  actions = [],
  className,
}: BatchBarProps) {
  const count = selectedIds.size
  const [pending, setPending] = useState<BatchAction | null>(null)

  if (count === 0) return null

  const runAction = (action: BatchAction) => {
    if (!action.visible) return
    if (action.requireConfirm) {
      setPending(action)
      return
    }
    action.onAction(selectedIds)
  }

  const confirmPending = () => {
    if (!pending || !pending.visible) return
    pending.onAction(selectedIds)
    setPending(null)
  }

  return (
    <>
      <div
        data-slot="batch-bar"
        role="toolbar"
        aria-label="批量操作"
        className={cn(
          "flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm shadow-xs",
          className
        )}
        style={motionVars("fast") as CSSProperties}
      >
        <span className="tnum font-medium text-foreground">
          已选 <span data-slot="batch-bar-count">{count}</span> 条
          {totalSelectable !== undefined ? (
            <span className="text-muted-foreground"> / 共 {totalSelectable} 条</span>
          ) : null}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {onSelectAll ? (
            <Button size="sm" variant="outline" onClick={onSelectAll}>
              全选
            </Button>
          ) : null}
          {onDeselectAll ? (
            <Button size="sm" variant="ghost" onClick={onDeselectAll}>
              <X className="size-3.5" aria-hidden="true" />
              取消全选
            </Button>
          ) : null}
          {actions
            .filter((action) => action.visible)
            .map((action) => (
              <Button
                key={action.id}
                size="sm"
                variant={action.variant ?? "default"}
                onClick={() => runAction(action)}
              >
                {action.id === "delete" ? <Trash2 className="size-3.5" aria-hidden="true" /> : null}
                {action.label}
              </Button>
            ))}
        </div>
      </div>

      <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{pending?.confirmTitle ?? "确认批量操作"}</DialogTitle>
            <DialogDescription>
              {pending?.confirmDescription ??
                `将处理已选的 ${count} 条记录（演示）。此操作不可撤销。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPending(null)}>
              取消
            </Button>
            <Button
              variant={pending?.confirmVariant ?? "destructive"}
              onClick={confirmPending}
            >
              {pending?.confirmLabel ?? "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export { BatchBar }