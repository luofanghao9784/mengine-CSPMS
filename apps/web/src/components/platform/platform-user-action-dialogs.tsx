import { useEffect, useState } from "react"
import { Copy, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import type { PlatformUserBatchDeleteItem } from "./platform-users-api"

export interface OneTimePasswordDialogProps {
  open: boolean
  userName: string
  temporaryPassword: string | null
  /** 重置跨公司管理员时由响应 `affectsOtherCompanies` 决定是否展示。 */
  affectsOtherCompanies?: boolean
  onClose: () => void
}

/**
 * 一次性临时口令展示：口令只存在于调用方组件内存 state，关闭即清空。
 * 不写 URL、localStorage、sessionStorage、通知或日志；复制只调用剪贴板 API。
 */
export function OneTimePasswordDialog({
  open,
  userName,
  temporaryPassword,
  affectsOtherCompanies = false,
  onClose,
}: OneTimePasswordDialogProps) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle")

  useEffect(() => {
    if (!open) setCopyState("idle")
  }, [open, temporaryPassword])

  const copy = async () => {
    if (temporaryPassword === null) return
    try {
      if (typeof navigator === "undefined" || navigator.clipboard === undefined) {
        setCopyState("failed")
        return
      }
      await navigator.clipboard.writeText(temporaryPassword)
      setCopyState("copied")
    } catch {
      setCopyState("failed")
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>临时口令（仅显示一次）</DialogTitle>
          <DialogDescription>
            {`请把下面的口令交给「${userName}」，关闭后无法再次查看。对方首次登录时会被要求立即修改密码。`}
          </DialogDescription>
        </DialogHeader>
        {affectsOtherCompanies ? (
          <p role="note" className="text-xs text-destructive">
            该账号属于多个公司，其他公司也会受影响。
          </p>
        ) : null}
        <code
          data-testid="one-time-password"
          className="break-all rounded-md bg-muted px-3 py-2 font-mono text-sm"
        >
          {temporaryPassword ?? ""}
        </code>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
            <Copy className="size-3.5" aria-hidden="true" />
            复制临时口令
          </Button>
          {copyState === "copied" ? (
            <span role="status" className="text-xs text-muted-foreground">
              已复制
            </span>
          ) : null}
          {copyState === "failed" ? (
            <span role="alert" className="text-xs text-destructive">
              复制失败，请手动选择口令复制。
            </span>
          ) : null}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>我已记录</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export interface DeleteUserDialogProps {
  open: boolean
  userName: string
  busy: boolean
  error?: string
  onCancel: () => void
  onConfirm: () => void
}

/** 单行删除确认：明确说明目标账号在所有公司的会话都会被登出。 */
export function DeleteUserDialog({
  open,
  userName,
  busy,
  error,
  onCancel,
  onConfirm,
}: DeleteUserDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>删除用户</DialogTitle>
          <DialogDescription>
            {`确认删除「${userName}」？删除后该账号在所有公司的登录会话都会被登出，此操作不可撤销。`}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy ? "删除中…" : "确认删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export interface BatchDeleteFailureView {
  memberId: string
  name: string
  message: string
}

export interface BatchDeleteSummary {
  successCount: number
  failures: BatchDeleteFailureView[]
}

export interface BatchDeleteUsersDialogProps {
  open: boolean
  selectedCount: number
  deletableCount: number
  skippedCount: number
  busy: boolean
  overallError?: string
  result: BatchDeleteSummary | null
  onCancel: () => void
  onConfirm: () => void
  onRetryFailures: () => void
}

/** 批量删除：逐行展示成功/失败，失败项由页面保留选中以便重试或取消。 */
export function BatchDeleteUsersDialog({
  open,
  selectedCount,
  deletableCount,
  skippedCount,
  busy,
  overallError,
  result,
  onCancel,
  onConfirm,
  onRetryFailures,
}: BatchDeleteUsersDialogProps) {
  const hasFailures = result !== null && result.failures.length > 0

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel()
      }}
    >
      <DialogContent className="sm:max-w-md" data-testid="batch-delete-dialog">
        <DialogHeader>
          <DialogTitle>删除选中用户</DialogTitle>
          <DialogDescription>
            {`已勾选 ${selectedCount} 个用户，其中 ${deletableCount} 个可删除。` +
              (skippedCount > 0 ? `不可删除的 ${skippedCount} 个将跳过，不会提交。` : "") +
              "删除后这些账号在所有公司的登录会话都会被登出，此操作不可撤销。"}
          </DialogDescription>
        </DialogHeader>

        {overallError ? (
          <p role="alert" className="text-xs text-destructive">
            {overallError}
          </p>
        ) : null}

        {result !== null ? (
          <div className="space-y-2 text-sm" data-slot="batch-delete-results">
            <p className="font-medium">
              {`批量删除结果：成功 ${result.successCount} 项，失败 ${result.failures.length} 项。`}
            </p>
            {result.failures.length === 0 ? (
              <p className="text-xs text-muted-foreground">全部可删除项已成功删除。</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {result.failures.map((failure) => (
                  <li key={failure.memberId} data-slot="batch-delete-failure">
                    <span className="font-medium">{failure.name}</span>
                    <span className="text-destructive">：{failure.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        <DialogFooter>
          {result === null ? (
            <>
              <Button variant="ghost" disabled={busy} onClick={onCancel}>
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={busy || deletableCount === 0}
                onClick={onConfirm}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                {busy ? "删除中…" : `删除 ${deletableCount} 项`}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={onCancel}>
                关闭
              </Button>
              {hasFailures ? (
                <Button variant="outline" disabled={busy} onClick={onRetryFailures}>
                  {busy ? "删除中…" : "重试失败项"}
                </Button>
              ) : null}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export type BatchDeleteResultItem = PlatformUserBatchDeleteItem