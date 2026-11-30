import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react"
import { ArrowLeft, Plus } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "@/components/form-dialog"
import { BatchBar, ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { navigateTo } from "@/components/shell/shell-state"

import { createMonthlyReportsApi } from "./monthly-reports-api"
import type {
  MonthlyReportDetail,
  MonthlyReportListItem,
  MonthlyReportStatus,
  MonthlyReportTextFields,
  MonthlyReportsApi,
  MonthlyReportWriteAction,
  MonthlyReportWritePayload,
} from "./types"

const PAGE_SIZE = 10

const STATUS_META: Readonly<
  Record<MonthlyReportStatus, { readonly label: string; readonly tone: "gray" | "sky" | "emerald" | "rose" }>
> = {
  draft: { label: "暂存", tone: "gray" },
  submitted: { label: "待审批", tone: "sky" },
  approved: { label: "已通过", tone: "emerald" },
  returned: { label: "已退回", tone: "rose" },
}

interface TextFieldDef {
  readonly id: keyof MonthlyReportTextFields
  readonly label: string
  readonly required?: boolean
}

/** 14 项正文文案逐字照抄立达（去掉末尾全角冒号作 label）。 */
const TEXT_FIELD_DEFS: readonly TextFieldDef[] = [
  {
    id: "finishedProgress",
    label: "截止本月末完成形象进度（各单体工程或专项工程）",
  },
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
  { id: "supervisionEmphasis", label: "工程监理的工作重点", required: true },
  { id: "internalManagementEmphasis", label: "项目监理机构内部管理的工作重点" },
]

const FORM_GROUPS: readonly FormDialogGroup[] = [
  { id: "period", title: "月报记录填写时间" },
  { id: "content", title: "月报内容" },
]

const FORM_FIELDS: readonly FormDialogField[] = [
  { id: "periodStart", groupId: "period", label: "开始日期", type: "date", required: true },
  { id: "periodEnd", groupId: "period", label: "结束日期", type: "date", required: true },
  ...TEXT_FIELD_DEFS.map((field) => ({
    id: field.id,
    groupId: "content",
    label: field.label,
    type: "textarea" as const,
    required: field.required,
  })),
]

function emptyValues(): FormDialogValues {
  const values: FormDialogValues = { periodStart: "", periodEnd: "" }
  for (const field of TEXT_FIELD_DEFS) {
    values[field.id] = ""
  }
  return values
}

function valuesFromDetail(report: MonthlyReportDetail): FormDialogValues {
  const values: FormDialogValues = {
    periodStart: report.periodStart,
    periodEnd: report.periodEnd,
  }
  for (const field of TEXT_FIELD_DEFS) {
    values[field.id] = report[field.id] ?? ""
  }
  return values
}

function textOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ""
  return trimmed.length === 0 ? null : trimmed
}

function buildPayload(
  values: FormDialogValues,
  action: MonthlyReportWriteAction,
): MonthlyReportWritePayload {
  const payload: MonthlyReportWritePayload = {
    periodStart: values.periodStart?.trim() ?? "",
    periodEnd: values.periodEnd?.trim() ?? "",
    action,
  }
  for (const field of TEXT_FIELD_DEFS) {
    payload[field.id] = textOrNull(values[field.id])
  }
  return payload
}

function canEditReport(row: MonthlyReportListItem, permissions: ReadonlySet<string>): boolean {
  if (row.status === "approved") return false
  const canOwn = permissions.has("project.record.update_own")
  const canAny = permissions.has("project.record.update_any")
  if (row.status === "submitted") return canAny
  if (row.isOwn) return canOwn || canAny
  return canAny
}

function canDeleteReport(row: MonthlyReportListItem, permissions: ReadonlySet<string>): boolean {
  if (row.status !== "draft") return false
  const canOwn = permissions.has("project.record.update_own")
  const canAny = permissions.has("project.record.update_any")
  return row.isOwn ? canOwn || canAny : canAny
}

/** 页面统一按北京时间展示，避免不同运行环境的本地时区影响列表时间。 */
export function formatDateTime(value: string | null): string {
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
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? ""
  return `${read("year")}-${read("month")}-${read("day")} ${read("hour")}:${read("minute")}`
}

/** 立达期间文本：2026.10.1-2026.10.31（月日不补零）。 */
export function formatPeriodRange(periodStart: string, periodEnd: string): string {
  const format = (value: string) => {
    const [year, month, day] = value.split("-")
    return `${year}.${Number(month)}.${Number(day)}`
  }
  return `${format(periodStart)}-${format(periodEnd)}`
}

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

export interface MonthlyReportsPageProps {
  readonly pid: string
  /** 当前项目有效权限点；按钮按权限点显隐，服务端仍独立校验。 */
  readonly permissions: ReadonlySet<string>
  readonly api?: MonthlyReportsApi
}

export function MonthlyReportsPage({ pid, permissions, api: injectedApi }: MonthlyReportsPageProps) {
  const api = useMemo(() => injectedApi ?? createMonthlyReportsApi(), [injectedApi])
  const canCreate = permissions.has("project.record.create")
  const canUpdateOwn = permissions.has("project.record.update_own")

  const [fromInput, setFromInput] = useState("")
  const [toInput, setToInput] = useState("")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [page, setPage] = useState(1)
  const [reloadKey, setReloadKey] = useState(0)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [items, setItems] = useState<MonthlyReportListItem[]>([])
  const [total, setTotal] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [actionError, setActionError] = useState<string | undefined>()

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<MonthlyReportDetail | null>(null)
  const [values, setValues] = useState<FormDialogValues>(emptyValues)
  const [dirty, setDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()

  const [viewing, setViewing] = useState<MonthlyReportDetail | null>(null)
  const [deleteIds, setDeleteIds] = useState<readonly string[]>([])
  const [deleteError, setDeleteError] = useState<string | undefined>()
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    void api
      .list(pid, {
        from: from.length > 0 ? from : undefined,
        to: to.length > 0 ? to : undefined,
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      .then((result) => {
        if (controller.signal.aborted) return
        if (!result.ok) {
          setActionError(undefined)
          setLoadState("error")
          return
        }
        const nextItems = [...result.data.items]
        setItems(nextItems)
        setTotal(result.data.total)
        setLoadState(nextItems.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, from, page, pid, reloadKey, to])

  const refresh = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  const handleQuery = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setFrom(fromInput)
    setTo(toInput)
    setPage(1)
    setSelectedIds(new Set())
  }

  const handleReset = () => {
    setFromInput("")
    setToInput("")
    setFrom("")
    setTo("")
    setPage(1)
    setSelectedIds(new Set())
  }

  const openCreate = () => {
    setEditing(null)
    setValues(emptyValues())
    setFormError(undefined)
    setDirty(false)
    setFormOpen(true)
  }

  const loadDetail = useCallback(
    async (id: string): Promise<MonthlyReportDetail | null> => {
      const result = await api.detail(pid, id)
      if (!result.ok) {
        setActionError(errorMessage(result.error))
        return null
      }
      return result.data
    },
    [api, pid],
  )

  const openEdit = (detail: MonthlyReportDetail) => {
    setViewing(null)
    setActionError(undefined)
    setEditing(detail)
    setValues(valuesFromDetail(detail))
    setFormError(undefined)
    setDirty(false)
    setFormOpen(true)
  }

  const openView = async (row: MonthlyReportListItem) => {
    const detail = await loadDetail(row.id)
    if (detail === null) return
    setActionError(undefined)
    setViewing(detail)
  }

  const closeForm = () => {
    setDirty(false)
    setFormError(undefined)
    setEditing(null)
  }

  const handleFieldChange = (fieldId: string, value: string) => {
    setValues((previous) => ({ ...previous, [fieldId]: value }))
    setDirty(true)
    setFormError(undefined)
  }

  const persist = useCallback(
    async (action: MonthlyReportWriteAction, nextValues: FormDialogValues): Promise<boolean> => {
      const payload = buildPayload(nextValues, action)
      const result =
        editing === null
          ? await api.create(pid, payload)
          : await api.update(pid, editing.id, payload)
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return false
      }
      setFormError(undefined)
      setDirty(false)
      setEditing(null)
      setFormOpen(false)
      refresh()
      return true
    },
    [api, editing, pid, refresh],
  )

  const handleDraft = (nextValues: FormDialogValues) => {
    if (nextValues.periodStart === "" || nextValues.periodEnd === "") {
      setFormError("请填写月报记录填写时间（开始与结束日期）")
      return
    }
    void persist("draft", nextValues)
  }

  const handleSave = async (nextValues: FormDialogValues): Promise<boolean | undefined> => {
    const saved = await persist("submit", nextValues)
    return saved ? undefined : false
  }

  const confirmDelete = async () => {
    if (deleteIds.length === 0) return
    setDeleting(true)
    const result = await api.batchDelete(pid, deleteIds)
    setDeleting(false)
    if (!result.ok) {
      setDeleteError(errorMessage(result.error))
      return
    }
    setDeleteIds([])
    setDeleteError(undefined)
    setSelectedIds(new Set())
    refresh()
  }

  const columns = useMemo<ListColumn<MonthlyReportListItem>[]>(() => {
    return [
      { id: "createdBy", header: "上传人员", render: (row) => row.createdByDisplayName },
      {
        id: "uploadedAt",
        header: "上传时间",
        render: (row) => (
          <div className="flex flex-col">
            <span className="whitespace-nowrap">{formatDateTime(row.createdAt)}</span>
            <span className="text-xs text-muted-foreground">
              {formatPeriodRange(row.periodStart, row.periodEnd)}
            </span>
          </div>
        ),
      },
      {
        id: "status",
        header: "状态",
        render: (row) => (
          <div className="flex flex-col items-start gap-1">
            <StatusTag status={STATUS_META[row.status].label} tone={STATUS_META[row.status].tone} />
            {row.status === "returned" && row.returnReason !== null ? (
              <span className="text-xs text-destructive">退回原因：{row.returnReason}</span>
            ) : null}
          </div>
        ),
      },
      {
        id: "attachment",
        header: "附件",
        render: () => <span className="text-xs text-muted-foreground">待接入</span>,
      },
      {
        id: "actions",
        header: "操作",
        render: (row) => {
          const deletable = canDeleteReport(row, permissions)
          return (
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => void openView(row)}>
                查看
              </Button>
              {deletable ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  onClick={() => {
                    setDeleteError(undefined)
                    setDeleteIds([row.id])
                  }}
                >
                  删除
                </Button>
              ) : null}
            </div>
          )
        },
      },
    ]
  }, [permissions])

  return (
    <div className="mx-auto flex max-w-[1080px] flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 mb-1"
            onClick={() => navigateTo(`/projects/${pid}/records`)}
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            返回每日记录
          </Button>
          <h2 className="text-lg font-semibold text-foreground">监理月报</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            按月填写形象进度、问题分析与监理工作重点，暂存后仍可继续编辑。
          </p>
        </div>
      </div>

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={items}
        pagination={{
          total,
          page,
          pageSize: PAGE_SIZE,
          onPageChange: setPage,
        }}
        selectable={canUpdateOwn}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        filters={
          <div className="flex flex-wrap items-end justify-between gap-3">
            <form className="flex flex-wrap items-end gap-2" onSubmit={handleQuery}>
              <div className="space-y-1">
                <label htmlFor="monthly-from" className="text-xs text-muted-foreground">
                  查询时间（开始）
                </label>
                <Input
                  id="monthly-from"
                  type="date"
                  value={fromInput}
                  onChange={(event) => setFromInput(event.target.value)}
                  className="w-40"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="monthly-to" className="text-xs text-muted-foreground">
                  查询时间（结束）
                </label>
                <Input
                  id="monthly-to"
                  type="date"
                  value={toInput}
                  onChange={(event) => setToInput(event.target.value)}
                  className="w-40"
                />
              </div>
              <Button type="submit" variant="outline" size="sm">
                查询
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={handleReset}>
                重置
              </Button>
            </form>
            {canCreate ? (
              <Button size="sm" onClick={openCreate}>
                <Plus className="size-3.5" aria-hidden="true" />
                添加记录
              </Button>
            ) : null}
          </div>
        }
        onRetry={refresh}
        emptyTitle="暂无月报"
        emptyDescription="当前项目或筛选条件下没有月报，可以调整条件后重试。"
        errorDescription="月报列表暂时无法显示，请稍后重试。"
      />

      {canUpdateOwn ? (
        <BatchBar
          selectedIds={selectedIds}
          totalSelectable={total}
          onDeselectAll={() => setSelectedIds(new Set())}
          actions={[
            {
              id: "delete",
              label: "批量删除",
              variant: "destructive",
              visible: canUpdateOwn,
              onAction: (ids) => {
                setDeleteError(undefined)
                setDeleteIds([...ids])
              },
            },
          ]}
        />
      ) : null}

      {actionError ? (
        <p role="alert" className="text-xs text-destructive">
          {actionError}
        </p>
      ) : null}

      <FormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        title={editing === null ? "添加记录" : "编辑记录"}
        description="填写本月进度、问题分析与工作重点。"
        groups={[...FORM_GROUPS]}
        fields={[...FORM_FIELDS]}
        values={values}
        onFieldChange={handleFieldChange}
        dirty={dirty}
        onCancel={closeForm}
        onDraft={handleDraft}
        onSave={handleSave}
        hideDraftAction={editing !== null && editing.status !== "draft"}
        className="sm:max-w-2xl"
      >
        <div className="space-y-1.5">
          <span className="text-sm font-medium text-foreground">上传文件</span>
          <div className="rounded-lg border border-dashed border-input px-3 py-4 text-xs text-muted-foreground">
            待接入
          </div>
          {formError ? (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          ) : null}
        </div>
      </FormDialog>

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>查看月报</DialogTitle>
            <DialogDescription>
              {viewing === null ? "" : formatPeriodRange(viewing.periodStart, viewing.periodEnd)}
            </DialogDescription>
          </DialogHeader>
          {viewing !== null ? (
            <div className="max-h-[min(60vh,28rem)] space-y-4 overflow-y-auto pr-1">
              <div className="flex items-center gap-2">
                <StatusTag
                  status={STATUS_META[viewing.status].label}
                  tone={STATUS_META[viewing.status].tone}
                />
                {viewing.status === "returned" && viewing.returnReason !== null ? (
                  <span className="text-xs text-destructive">退回原因：{viewing.returnReason}</span>
                ) : null}
              </div>
              <dl className="space-y-3">
                {TEXT_FIELD_DEFS.map((field) => (
                  <div key={field.id} className="space-y-1">
                    <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
                    <dd className="whitespace-pre-wrap text-sm text-foreground">
                      {viewing[field.id] ?? "—"}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="space-y-1">
                <span className="block text-xs font-medium text-muted-foreground">附件</span>
                <span className="block text-sm text-muted-foreground">待接入</span>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            {viewing !== null && canEditReport(viewing, permissions) ? (
              <Button variant="outline" onClick={() => openEdit(viewing)}>
                编辑
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setViewing(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteIds.length > 0}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteIds([])
            setDeleteError(undefined)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除月报？</DialogTitle>
            <DialogDescription>
              将删除 {deleteIds.length} 份暂存月报，此操作不可恢复。
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p role="alert" className="text-xs text-destructive">
              {deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setDeleteIds([])
                setDeleteError(undefined)
              }}
            >
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}