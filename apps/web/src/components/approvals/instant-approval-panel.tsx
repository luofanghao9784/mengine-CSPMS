import { Loader } from "@lanyun/ui"
import { SuccessFeedback } from "@/components/business/success-feedback"
import { formatLocalDateTime } from "@/lib/local-date-time"
import { RichText } from "@/components/daily-records/rich-field"
import { useOpenEventAction, useProjectTaskRefresh } from "@/components/project-home/project-tasks"
import { useCallback, useEffect, useState } from "react"
import { ChevronRight, Check, X } from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { Button } from "@/components/ui/button"

import type { InstantApprovalDecision, InstantApprovalItem, InstantApprovalsApi } from "./types"

const KIND_LABEL: Readonly<Record<InstantApprovalItem["kind"], string>> = {
  notice: "通知单",
  contact_form: "联系单",
}

function textOrDash(value: string | null): string {
  return value === null || value.trim().length === 0 ? "—" : value
}

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

export interface InstantApprovalPanelProps {
  readonly projectId: string
  readonly canDecide: boolean
  readonly api: InstantApprovalsApi
}

/** 立达「通知单-即时审批」：一次显示一条，按钮为下一条/不通过并查看下一条/通过并查看下一条。 */
export function InstantApprovalPanel({ projectId, canDecide, api }: InstantApprovalPanelProps) {
  const refreshTasks = useProjectTaskRefresh()
  const eventAction = useOpenEventAction(projectId)
  const [items, setItems] = useState<InstantApprovalItem[]>([])
  const [index, setIndex] = useState(0)
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [actionError, setActionError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [pending, setPending] = useState<InstantApprovalDecision | null>(null)
  const busy = pending !== null
  const [reloadKey, setReloadKey] = useState(0)

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    setLoadError(undefined)
    void api.listInstant(projectId, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (!result.ok) {
        setLoadState("error")
        setLoadError(errorMessage(result.error))
        return
      }
      setItems([...result.data.items])
      setIndex(0)
      setLoadState(result.data.items.length === 0 ? "empty" : "ready")
    })
    return () => {
      controller.abort()
    }
  }, [api, projectId, reloadKey])

  const current = items[index] ?? null

  const goNext = () => {
    if (items.length === 0) return
    setIndex((value) => (value + 1) % items.length)
    setActionError(undefined)
    setNotice(undefined)
  }

  const decide = async (decision: InstantApprovalDecision) => {
    if (!canDecide || current === null || busy) return
    setPending(decision)
    setActionError(undefined)
    setNotice(undefined)
    try {
      const result = await api.decideInstant(projectId, current.id, decision)
      if (!result.ok) {
        setActionError(errorMessage(result.error))
        return
      }
      const remaining = items.filter((item) => item.id !== current.id)
      refreshTasks?.()
      setItems(remaining)
      setIndex((value) => (remaining.length === 0 ? 0 : Math.min(value, remaining.length - 1)))
      setLoadState(remaining.length === 0 ? "empty" : "ready")
      setNotice(
        decision === "approved"
          ? `已通过并生成事件提醒：${current.kind === "notice" ? "通知单" : "联系单"}。`
          : "已不通过，单据未生成事件提醒。",
      )
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "操作失败，请稍后再试")
    } finally {
      setPending(null)
    }
  }

  if (loadState === "loading") {
    return (
      <div aria-busy="true" className="grid min-h-32 place-items-center">
        <Loader label="正在加载待审批单据…" />
      </div>
    )
  }

  if (loadState === "error") {
    return (
      <div role="alert" className="space-y-3 rounded-xl bg-card p-6 ly-body ring-1 ring-foreground/10">
        <p className="text-destructive">{loadError ?? "加载失败"}</p>
        <Button variant="outline" size="sm" onClick={reload}>重试</Button>
      </div>
    )
  }

  if (current === null) {
    return (
      <div className="rounded-xl bg-card ring-1 ring-foreground/10">
        {notice !== undefined ? (
          <SuccessFeedback message={notice} />
        ) : null}
        <EmptyState
          title="暂无待即时审批的通知单"
          description={eventAction ? "已通过的通知单或联系单可在事件提醒中跟进。" : "保存含通知单或联系单的每日记录后，会按提交顺序到这里逐条审批。"}
          actionLabel={eventAction?.label}
          onAction={eventAction?.run}
        />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <article aria-label="即时审批单据" className="rounded-xl bg-card p-5 ring-1 ring-foreground/10">
        <header className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-3">
          <h3 className="ly-body">
            <span className="text-muted-foreground">项目名称</span>
            <span className="ml-2 font-medium">{current.projectName}</span>
          </h3>
          <p className="ly-footnote text-muted-foreground">
            表单类型 <span className="font-medium text-foreground">{KIND_LABEL[current.kind]}</span>
          </p>
        </header>
        <div className="space-y-2 pt-3 ly-body">
          <div className="flex flex-wrap gap-x-5 gap-y-1 ly-footnote text-muted-foreground">
            {current.createdByName
              ? <p>发起人 {current.createdByName}</p>
              : <p>项目名称:{current.projectName}</p>}
            <p className="tnum">创建时间 {formatLocalDateTime(current.createdAt)}</p>
          </div>
          <p>
            项目事由:<RichText value={textOrDash(current.reason)} ranges={current.formatting?.reason} />
            <span className="ml-4">发文对象:{textOrDash(current.recipient)}</span>
          </p>
          <p className="font-medium">{KIND_LABEL[current.kind]}内容</p>
          <p className="whitespace-pre-wrap text-muted-foreground"><RichText value={textOrDash(current.content)} ranges={current.formatting?.content} /></p>
        </div>
      </article>

      {notice !== undefined ? (
        <SuccessFeedback message={notice} />
      ) : null}
      {actionError !== undefined ? (
        <p role="alert" className="ly-footnote text-destructive">{actionError}</p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={goNext}>
          <ChevronRight className="size-3.5" aria-hidden="true" />
          下一条
        </Button>
        {canDecide ? (
          <>
            <Button variant="destructive" loading={pending === "rejected"} disabled={busy} onClick={() => void decide("rejected")}>
              <X className="size-3.5" aria-hidden="true" />
              不通过并查看下一条
            </Button>
            <Button loading={pending === "approved"} disabled={busy} onClick={() => void decide("approved")}>
              <Check className="size-3.5" aria-hidden="true" />
              通过并查看下一条
            </Button>
          </>
        ) : null}
      </div>
    </div>
  )
}