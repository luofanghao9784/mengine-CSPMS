import { useCallback, useEffect, useMemo, useState } from "react"
import { ClipboardCheck, Eye, History, Undo2 } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { DAILY_RECORD_GROUPS, findRecordSubType } from "@/components/daily-records/catalog"
import { RecordContentView } from "@/components/daily-records/record-content-view"
import { BatchBar, ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import type { MonthlyReportTextFields } from "@/components/monthly-reports/types"
import type { WeeklyReportTextFields } from "@/components/weekly-reports/types"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import type { Tone } from "@/lib/status-tones"

import { createApprovalsApi, createInstantApprovalsApi } from "./approvals-api"
import { InstantApprovalPanel } from "./instant-approval-panel"
import type {
  ApprovalDecision,
  ApprovalLogItem,
  ApprovalsApi,
  InstantApprovalsApi,
  PendingApprovalItem,
  PendingDailyApproval,
  PendingMonthlyApproval,
  PendingWeeklyApproval,
} from "./types"

const PAGE_SIZE = 10

const DECISION_META: Readonly<
  Record<ApprovalDecision, { readonly label: string; readonly tone: Tone }>
> = {
  approved: { label: "已通过", tone: "emerald" },
  returned: { label: "已退回", tone: "rose" },
  rejected: { label: "未通过", tone: "rose" },
}

const GROUP_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: "all", label: "全部分组" },
  ...DAILY_RECORD_GROUPS.filter((group) => group.enabled).map((group) => ({
    value: group.code,
    label: group.label,
  })),
]

const WEEKLY_FIELD_DEFS: readonly {
  readonly id: keyof WeeklyReportTextFields
  readonly label: string
}[] = [
  { id: "progressCompleted", label: "截止本周末完成形象进度" },
  { id: "progressNextWeek", label: "下周计划完成形象进度" },
  { id: "progressComparison", label: "本周实际进度与计划进度比较" },
  { id: "constructionSafetyReview", label: "施工单位安全生产管理工作评述" },
  { id: "progressQualityControl", label: "工程进度、质量控制工作情况" },
  { id: "safetySupervision", label: "安全生产管理的监理工作情况" },
  { id: "issueProgress", label: "进度类主要问题分析及处理情况" },
  { id: "issueQuality", label: "质量类主要问题分析及处理情况" },
  { id: "issueSafety", label: "安全类主要问题分析及处理情况" },
  { id: "issuePayment", label: "计量与支付类主要问题分析及处理情况" },
  { id: "issueContract", label: "合同管理类主要问题分析及处理情况" },
  { id: "supervisionFocus", label: "工程监理的工作重点" },
  { id: "internalManagement", label: "项目监理机构内部管理的工作重点" },
]

const MONTHLY_FIELD_DEFS: readonly {
  readonly id: keyof MonthlyReportTextFields
  readonly label: string
}[] = [
  { id: "finishedProgress", label: "截止本月末完成形象进度（各单体工程或专项工程）" },
  { id: "nextMonthPlanProgress", label: "下月计划完成形象进度" },
  { id: "progressComparison", label: "本月实际进度与计划进度比较" },
  { id: "safetyManagementReview", label: "施工单位安全生产管理工作评述" },
  { id: "progressControlWork", label: "工程进度控制的工作情况" },
  { id: "qualityControlWork", label: "工程质量控制的工作情况" },
  { id: "safetySupervisionWork", label: "安全生产管理的监理工作情况" },
  { id: "progressControlProblem", label: "工程进度控制的主要问题分析及处理情况" },
  { id: "qualityControlProblem", label: "工程质量控制的主要问题分析及处理情况" },
  { id: "safetyManagementProblem", label: "施工单位安全生产管理的主要问题分析及处理情况" },
  { id: "measurementPaymentProblem", label: "工程计量与工程款支付的主要问题分析及处理情况" },
  { id: "contractManagementProblem", label: "合同管理及其他事项的主要问题分析及处理情况" },
  { id: "supervisionEmphasis", label: "工程监理的工作重点" },
  { id: "internalManagementEmphasis", label: "项目监理机构内部管理的工作重点" },
]

/** 页面统一按北京时间展示，避免运行环境本地时区影响。 */
export function formatApprovalDateTime(value: string | null): string {
  if (value === null) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ""
  return `${read("year")}-${read("month")}-${read("day")} ${read("hour")}:${read("minute")}`
}

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

function DailyDetail({ item }: { readonly item: PendingDailyApproval }) {
  const definition = findRecordSubType(item.groupCode, item.subType)
  if (definition === undefined) {
    return <p className="text-sm text-muted-foreground">{item.summary}</p>
  }
  return (
    <RecordContentView
      subType={definition}
      content={item.content}
      recordDate={item.recordDate}
    />
  )
}

function WeeklyDetail({ item }: { readonly item: PendingWeeklyApproval }) {
  return (
    <dl className="space-y-3">
      {WEEKLY_FIELD_DEFS.map((field) => (
        <div key={field.id} className="space-y-1">
          <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
          <dd className="whitespace-pre-wrap text-sm">
            {item.weeklyReport[field.id] ?? "—"}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function MonthlyDetail({ item }: { readonly item: PendingMonthlyApproval }) {
  return (
    <dl className="space-y-3">
      {MONTHLY_FIELD_DEFS.map((field) => (
        <div key={field.id} className="space-y-1">
          <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
          <dd className="whitespace-pre-wrap text-sm">
            {item.monthlyReport[field.id] ?? "—"}
          </dd>
        </div>
      ))}
    </dl>
  )
}

interface ApprovalQueueProps {
  readonly projectId: string
  readonly targetType: "daily_record" | "weekly_report" | "monthly_report"
  readonly label: string
  readonly canDecide: boolean
  readonly api: ApprovalsApi
}

function ApprovalQueue({ projectId, targetType, label, canDecide, api }: ApprovalQueueProps) {
  const [groupCode, setGroupCode] = useState("all")
  const [page, setPage] = useState(1)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [items, setItems] = useState<PendingApprovalItem[]>([])
  const [total, setTotal] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [reloadKey, setReloadKey] = useState(0)
  const [actionError, setActionError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [viewing, setViewing] = useState<PendingApprovalItem | null>(null)
  const [returnTarget, setReturnTarget] = useState<PendingApprovalItem | null>(null)
  const [reason, setReason] = useState("")
  const [returnError, setReturnError] = useState<string | undefined>()

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    setLoadError(undefined)
    void api
      .listPending(projectId, {
        targetType,
        ...(targetType === "daily_record" && groupCode !== "all" ? { groupCode } : {}),
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      .then((result) => {
        if (controller.signal.aborted) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(errorMessage(result.error))
          return
        }
        setItems([...result.data.items])
        setTotal(result.data.total)
        setSelectedIds(new Set())
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, groupCode, page, projectId, reloadKey, targetType])

  const approve = async (ids: readonly string[]) => {
    if (!canDecide || ids.length === 0 || busy) return
    setBusy(true)
    setActionError(undefined)
    setNotice(undefined)
    try {
      const result = await api.approve(projectId, {
        targetType,
        ids,
        expectedStatus: "submitted",
      })
      if (!result.ok) {
        setActionError(errorMessage(result.error))
        return
      }
      setNotice(`已通过 ${result.data.approvedCount} 条${label}。`)
      setSelectedIds(new Set())
      reload()
    } finally {
      setBusy(false)
    }
  }

  const requestReturn = (item: PendingApprovalItem) => {
    setReturnTarget(item)
    setReason("")
    setReturnError(undefined)
    setActionError(undefined)
  }

  const submitReturn = async () => {
    if (returnTarget === null || busy) return
    const trimmed = reason.trim()
    if (trimmed.length === 0) {
      setReturnError("请填写退回原因")
      return
    }
    if (trimmed.length > 500) {
      setReturnError("退回原因不能超过 500 字")
      return
    }
    setBusy(true)
    setReturnError(undefined)
    try {
      const result = await api.returnPending(projectId, {
        targetType,
        id: returnTarget.id,
        reason: trimmed,
        expectedStatus: "submitted",
      })
      if (!result.ok) {
        setReturnError(errorMessage(result.error))
        return
      }
      setNotice(`已退回 1 条${label}。`)
      setReturnTarget(null)
      setReason("")
      reload()
    } finally {
      setBusy(false)
    }
  }

  const columns = useMemo<ListColumn<PendingApprovalItem>[]>(
    () => [
      {
        id: "id",
        header: "ID",
        className: "w-48",
        render: (row) => (
          <span className="tnum block truncate text-xs" title={row.id}>
            {row.id}
          </span>
        ),
      },
      { id: "type", header: "类型", render: (row) => row.typeLabel },
      { id: "createdBy", header: "上传人员", render: (row) => row.createdByName },
      {
        id: "submittedAt",
        header: "上传时间",
        className: "whitespace-nowrap",
        render: (row) => formatApprovalDateTime(row.submittedAt),
      },
      {
        id: "summary",
        header: "填写内容",
        className: "max-w-[280px]",
        render: (row) => <span className="line-clamp-2">{row.summary}</span>,
      },
      {
        id: "actions",
        header: "操作",
        className: "w-40",
        render: (row) => (
          <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => setViewing(row)}>
              <Eye className="size-3.5" aria-hidden="true" />
              查看
            </Button>
            {canDecide ? (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                onClick={() => requestReturn(row)}
              >
                <Undo2 className="size-3.5" aria-hidden="true" />
                退回
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    [canDecide],
  )

  const message = (text: string) => (
    <p role="alert" className="text-xs text-destructive">
      {text}
    </p>
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        {targetType === "daily_record" ? (
          <div className="space-y-1.5">
            <Label htmlFor="approval-group">记录分组</Label>
            <Select
              value={groupCode}
              onValueChange={(value) => {
                if (value === null) return
                setGroupCode(value)
                setPage(1)
                setSelectedIds(new Set())
              }}
            >
              <SelectTrigger id="approval-group" className="w-36">
                <SelectValue>
                  {GROUP_OPTIONS.find((option) => option.value === groupCode)?.label ?? "全部分组"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {GROUP_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">按最近一次提交时间倒序排列。</p>
        )}
        <div className="ml-auto space-y-1 text-right">
          {notice !== undefined ? (
            <p role="status" className="text-xs text-tone-emerald-fg">
              {notice}
            </p>
          ) : null}
          {actionError !== undefined ? message(actionError) : null}
        </div>
      </div>

      {canDecide ? (
        <BatchBar
          selectedIds={selectedIds}
          totalSelectable={total}
          onDeselectAll={() => setSelectedIds(new Set())}
          actions={[
            {
              id: "approve",
              label: "批量通过",
              visible: canDecide,
              requireConfirm: true,
              confirmTitle: "批量通过",
              confirmDescription: `确认通过所选 ${selectedIds.size} 条${label}？通过后不可再修改。`,
              confirmLabel: "确认通过",
              confirmVariant: "default",
              onAction: (ids) => {
                void approve([...ids])
              },
            },
          ]}
        />
      ) : null}

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={items}
        pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
        selectable={canDecide}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle={`暂无待审批的${label}`}
        emptyDescription="当前筛选条件下没有待审批对象，全部处理完成后可查看审批记录。"
      />

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>查看审批内容</DialogTitle>
            <DialogDescription>
              {viewing === null
                ? ""
                : `${viewing.typeLabel} · 上传人员 ${viewing.createdByName} · 提交时间 ${formatApprovalDateTime(viewing.submittedAt)}`}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[min(60vh,28rem)] overflow-y-auto pr-1">
            {viewing?.targetType === "daily_record" ? <DailyDetail item={viewing} /> : null}
            {viewing?.targetType === "weekly_report" ? <WeeklyDetail item={viewing} /> : null}
            {viewing?.targetType === "monthly_report" ? <MonthlyDetail item={viewing} /> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setViewing(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={returnTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setReturnTarget(null)
            setReturnError(undefined)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>退回审批对象</DialogTitle>
            <DialogDescription>
              {returnTarget === null ? "" : `${returnTarget.typeLabel} · ${returnTarget.summary}`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="approval-return-reason">退回原因</Label>
            <Textarea
              id="approval-return-reason"
              value={reason}
              placeholder="请填写退回原因，1～500 字"
              aria-invalid={returnError !== undefined}
              onChange={(event) => {
                setReason(event.target.value)
                setReturnError(undefined)
              }}
            />
            <p className="text-xs text-muted-foreground">{reason.trim().length}/500</p>
            {returnError !== undefined ? message(returnError) : null}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setReturnTarget(null)
                setReturnError(undefined)
              }}
            >
              取消
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void submitReturn()}>
              确认退回
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

interface ApprovalLogsDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly projectId: string
  readonly api: ApprovalsApi
}

function ApprovalLogsDialog({ open, onOpenChange, projectId, api }: ApprovalLogsDialogProps) {
  const [page, setPage] = useState(1)
  const [reloadKey, setReloadKey] = useState(0)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [items, setItems] = useState<ApprovalLogItem[]>([])
  const [total, setTotal] = useState(0)

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoadState("loading")
    setLoadError(undefined)
    void api
      .listLogs(projectId, { page, pageSize: PAGE_SIZE, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(errorMessage(result.error))
          return
        }
        setItems([...result.data.items])
        setTotal(result.data.total)
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, open, page, projectId, reloadKey])

  const columns = useMemo<ListColumn<ApprovalLogItem>[]>(
    () => [
      {
        id: "id",
        header: "ID",
        className: "w-40",
        render: (row) => (
          <span className="tnum block truncate text-xs" title={row.id}>
            {row.id}
          </span>
        ),
      },
      { id: "targetType", header: "审批类型", render: (row) => row.typeLabel },
      {
        id: "targetSummary",
        header: "对象摘要",
        className: "max-w-[240px]",
        render: (row) => (
          <span className="line-clamp-2">
            {row.targetDeleted ? "对象已删除" : row.targetSummary ?? "—"}
          </span>
        ),
      },
      {
        id: "decision",
        header: "决定",
        render: (row) => (
          <StatusTag
            status={DECISION_META[row.decision].label}
            tone={DECISION_META[row.decision].tone}
          />
        ),
      },
      {
        id: "reason",
        header: "原因",
        className: "max-w-[200px]",
        render: (row) => <span className="line-clamp-2">{row.reason ?? "—"}</span>,
      },
      { id: "decidedBy", header: "审批人", render: (row) => row.decidedByName },
      {
        id: "decidedAt",
        header: "审批时间",
        className: "whitespace-nowrap",
        render: (row) => formatApprovalDateTime(row.decidedAt),
      },
      {
        id: "batch",
        header: "批次",
        className: "w-28",
        render: (row) => (
          <span className="tnum block truncate text-xs" title={row.batchId ?? ""}>
            {row.batchId === null ? "—" : row.batchId.slice(0, 8)}
          </span>
        ),
      },
    ],
    [],
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>审批记录</DialogTitle>
          <DialogDescription>审批决定只追加不修改，按审批时间倒序排列。</DialogDescription>
        </DialogHeader>
        <ListPage
          loadState={loadState}
          columns={columns}
          rows={items}
          pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
          errorDescription={loadError}
          onRetry={() => setReloadKey((value) => value + 1)}
          emptyTitle="暂无审批记录"
          emptyDescription="通过或退回审批对象后，这里会记录审批人与审批时间。"
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export interface ApprovalsPageProps {
  readonly projectId: string
  /** 当前项目有效权限点；按钮按权限点显隐，服务端仍独立校验。 */
  readonly permissions: ReadonlySet<string>
  readonly api?: ApprovalsApi
  /** 通知单-即时审批数据源；测试注入假实现，生产走默认接口适配器。 */
  readonly instantApi?: InstantApprovalsApi
}

export function ApprovalsPage({
  projectId,
  permissions,
  api: injectedApi,
  instantApi: injectedInstantApi,
}: ApprovalsPageProps) {
  const api = useMemo(() => injectedApi ?? createApprovalsApi(), [injectedApi])
  const instantApi = useMemo(
    () => injectedInstantApi ?? createInstantApprovalsApi(),
    [injectedInstantApi],
  )
  const canDecide = permissions.has("project.approval.decide")
  const [tab, setTab] = useState("daily")
  const [logsOpen, setLogsOpen] = useState(false)

  return (
    <div className="mx-auto max-w-[1200px] space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-heading text-lg font-semibold">总监审批</h2>
          <p className="text-xs text-muted-foreground">
            审批项目内已提交的每日记录、监理周报、监理月报与通知单/联系单；通过后锁定，退回或未通过后可修改。
          </p>
        </div>
        <Button variant="outline" onClick={() => setLogsOpen(true)}>
          <History className="size-3.5" aria-hidden="true" />
          审批记录
        </Button>
      </div>

      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value !== null) setTab(value)
        }}
      >
        <TabsList variant="line" aria-label="审批类型" className="h-auto flex-wrap">
          <TabsTrigger value="daily" className="px-2">
            <ClipboardCheck className="size-4" aria-hidden="true" />
            每日记录-批量审批
          </TabsTrigger>
          <TabsTrigger value="weekly" className="px-2">
            监理周报审批
          </TabsTrigger>
          <TabsTrigger value="monthly" className="px-2">
            监理月报审批
          </TabsTrigger>
          <TabsTrigger value="notice" className="px-2">
            通知单-即时审批
          </TabsTrigger>
        </TabsList>

        <TabsContent value="daily" className="space-y-4">
          <ApprovalQueue
            projectId={projectId}
            targetType="daily_record"
            label="每日记录"
            canDecide={canDecide}
            api={api}
          />
        </TabsContent>
        <TabsContent value="weekly" className="space-y-4">
          <ApprovalQueue
            projectId={projectId}
            targetType="weekly_report"
            label="周报"
            canDecide={canDecide}
            api={api}
          />
        </TabsContent>
        <TabsContent value="monthly" className="space-y-4">
          <ApprovalQueue
            projectId={projectId}
            targetType="monthly_report"
            label="月报"
            canDecide={canDecide}
            api={api}
          />
        </TabsContent>
        <TabsContent value="notice">
          <InstantApprovalPanel
            projectId={projectId}
            canDecide={canDecide}
            api={instantApi}
          />
        </TabsContent>
      </Tabs>

      <ApprovalLogsDialog
        open={logsOpen}
        onOpenChange={setLogsOpen}
        projectId={projectId}
        api={api}
      />
    </div>
  )
}