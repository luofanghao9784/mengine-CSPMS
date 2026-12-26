import { useEffect, useRef, useState, type CSSProperties } from "react"
import { BulkBar } from "@lanyun/ui"
import { Trash2 } from "lucide-react"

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

export type BatchAction = {
  id: string
  label: string
  variant?: "default" | "destructive" | "outline" | "ghost"
  /** 为 false 时不渲染按钮，回调也不会被触发。 */
  visible: boolean
  /** 没有可处理对象时仍显示操作和原因，但禁止进入确认。 */
  disabledReason?: string
  eligibleCount?: number
  loading?: boolean
  onAction: (selectedIds: ReadonlySet<string>) => void | Promise<void>
  /** 为 true 时点击先弹出二次确认。 */
  requireConfirm?: boolean
  confirmTitle?: string
  confirmDescription?: string
  /** 二次确认按钮文案；不传时保持「确认删除」。 */
  confirmLabel?: string
  /** 二次确认按钮样式；主动批量操作默认使用主按钮。 */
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
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const running = useRef(false)
  const visible = actions.filter((action) => action.visible)
  const pending = visible.find((action) => action.id === pendingId && !action.disabledReason)

  // 选择范围或权限发生变化后，需要按新的范围重新确认。
  useEffect(() => {
    setPendingId(null)
  }, [selectedIds])
  useEffect(() => {
    if (!pending) setPendingId(null)
  }, [pending])

  if (count === 0 || (actions.length > 0 && visible.length === 0)) return null

  const locked = busy || visible.some((action) => action.loading)

  const runAction = (action: BatchAction) => {
    if (!action.visible || action.disabledReason || locked || running.current) return
    if (action.requireConfirm) {
      setError("")
      setPendingId(action.id)
      return
    }
    action.onAction(selectedIds)
  }

  const confirmPending = async () => {
    if (!pending || running.current) return
    running.current = true
    setBusy(true)
    setError("")
    try {
      await pending.onAction(selectedIds)
      setPendingId(null)
    } catch {
      setError("操作结果未确认，请先刷新列表核对处理状态。")
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <fieldset
        data-slot="batch-bar"
        disabled={locked}
        className={className}
        style={motionVars("fast") as CSSProperties}
      >
        <BulkBar count={count} onClear={onDeselectAll}>
          {totalSelectable !== undefined ? <span>共 {totalSelectable} 条</span> : null}
          {visible.map((action) => {
            const eligible = action.eligibleCount ?? count
            if (eligible === count) return null
            return (
              <span key={action.id} className="ly-footnote text-inherit">
                {visible.length > 1 && action.label + " · "}
                可执行 {eligible}，跳过 {count - eligible}
              </span>
            )
          })}
          {visible.map((action) => action.disabledReason && (
            <span key={action.id} className="ly-footnote text-inherit">{action.disabledReason}</span>
          ))}
          {onSelectAll ? (
            <Button size="sm" variant="outline" onClick={onSelectAll}>
              全选
            </Button>
          ) : null}
          {visible.map((action) => (
            <Button
              key={action.id}
              size="sm"
              variant={action.variant ?? "default"}
              loading={action.loading}
              disabled={locked || Boolean(action.disabledReason)}
              onClick={() => runAction(action)}
            >
              {action.id === "delete" ? <Trash2 className="size-3.5" aria-hidden="true" /> : null}
              {action.label}
            </Button>
          ))}
        </BulkBar>
      </fieldset>

      <Dialog open={Boolean(pending)} onOpenChange={(open) => { if (!open && !busy) setPendingId(null) }}>
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>{pending?.confirmTitle ?? "确认批量操作"}</DialogTitle>
            <DialogDescription>
              {pending?.confirmDescription ??
                `将处理已选的 ${count} 条记录。此操作不可撤销。`}
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="ly-footnote text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPendingId(null)}>
              取消
            </Button>
            <Button
              variant={pending?.confirmVariant ?? "default"}
              loading={busy}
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