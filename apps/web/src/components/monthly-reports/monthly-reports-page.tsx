import { SuccessFeedback } from "@/components/business/success-feedback"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { FormGroup, Section, Stack, Toolbar } from "@lanyun/ui"
import { DateRangeFilter, dateRangeLabel } from "@/components/list/date-range-filter"
import { submissionLabel } from "@/components/daily-records/catalog"
import { PageHelp } from "@/components/ui/popover"
import { RichField, RichText, formatPayload, type Formatting } from "@/components/daily-records/rich-field"
import { initialReportView, ReportViewFilter } from "@/components/daily-records/report-view-filter"
import { useProjectTaskRefresh } from "@/components/project-home/project-tasks"
import "@/components/daily-records/record-layout.css"

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react"
import { Eye, Trash2, Plus } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { ReportSourceButton } from "@/components/daily-records/report-source-button"
import { createDailyRecordsApi } from "@/components/daily-records/daily-records-api"
import {
  recordAttachmentApi,
  RecordFileUploader,
  recordTailDraftFromRecord,
  type RecordTailAttachmentDraft,
} from "@/components/daily-records/record-tail-uploads"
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
import { ReportNavigation } from "@/components/daily-records/report-navigation"

import { PERIODIC_FIELD_DEFS, TEXT_FIELD_DEFS, type TextFieldDef } from "./fields"
import { createMonthlyReportsApi } from "./monthly-reports-api"
import type {
  MonthlyReportDetail,
  MonthlyReportListItem,
  MonthlyReportStatus,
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

const FORM_GROUPS: readonly FormDialogGroup[] = [
  { id: "period", title: "月报记录填写时间" },
  { id: "content", title: "月报内容" },
]

function formFields(fields: readonly TextFieldDef[]): FormDialogField[] {
  return [
    { id: "periodStart", groupId: "period", label: "开始日期", type: "date", required: true },
    { id: "periodEnd", groupId: "period", label: "结束日期", type: "date", required: true },
    ...fields.map((field) => ({
      id: field.id,
      groupId: "content",
      label: field.label,
      type: "textarea" as const,
      required: field.required,
    })),
  ]
}

function emptyValues(fields: readonly TextFieldDef[]): FormDialogValues {
  const values: FormDialogValues = { periodStart: "", periodEnd: "" }
  for (const field of fields) {
    values[field.id] = ""
  }
  return values
}

function valuesFromDetail(report: MonthlyReportDetail): FormDialogValues {
  const values: FormDialogValues = {
    periodStart: report.periodStart,
    periodEnd: report.periodEnd,
  }
  const data = { ...report, ...report.periodicFields }
  for (const field of report.periodicFields ? PERIODIC_FIELD_DEFS : TEXT_FIELD_DEFS) {
    values[field.id] = data[field.id] ?? ""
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
  periodic: boolean,
): MonthlyReportWritePayload {
  const payload: MonthlyReportWritePayload = {
    periodStart: values.periodStart?.trim() ?? "",
    periodEnd: values.periodEnd?.trim() ?? "",
    action,
  }
  for (const field of TEXT_FIELD_DEFS) {
    if (field.id in values) payload[field.id] = textOrNull(values[field.id])
  }
  if (periodic) {
    payload.periodicFields = {
      periodProgress: textOrNull(values.periodProgress),
      periodQuality: textOrNull(values.periodQuality),
      completedPayment: textOrNull(values.completedPayment),
      paymentControl: textOrNull(values.paymentControl),
      workStatistics: textOrNull(values.workStatistics),
    }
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
  readonly periodic?: boolean
  readonly pid: string
  /** 当前项目有效权限点；按钮按权限点显隐，服务端仍独立校验。 */
  readonly permissions: ReadonlySet<string>
  readonly api?: MonthlyReportsApi
}

type ReportFiles = Record<string, readonly RecordTailAttachmentDraft[]>

function groupReportFiles(report: MonthlyReportDetail): ReportFiles {
  const groups: Record<string, RecordTailAttachmentDraft[]> = {}
  const sections = Object.entries(report.fileSections ?? {})
  for (const file of recordTailDraftFromRecord(report).files) {
    const field = sections.find(([, ids]) => ids.includes(file.id))?.[0] ?? "tail"
    groups[field] ??= []
    groups[field].push(file)
  }
  return groups
}

export function MonthlyReportsPage({ periodic = false, pid, permissions, api: injectedApi }: MonthlyReportsPageProps) {
  const label = periodic ? "期报" : "月报"
  const createFields = periodic ? PERIODIC_FIELD_DEFS : TEXT_FIELD_DEFS
  const api = useMemo(() => injectedApi ?? createMonthlyReportsApi(), [injectedApi])
  const canCreate = permissions.has("project.record.create")
  const canUpdateOwn = permissions.has("project.record.update_own")

  const [viewInput, setViewInput] = useState(initialReportView)
  const [view, setView] = useState(viewInput)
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
  const [writeNotice, setWriteNotice] = useState("")
  const [actionError, setActionError] = useState<string | undefined>()

  const fileApi = useMemo(() => recordAttachmentApi(createDailyRecordsApi(), pid), [pid])
  const [files, setFiles] = useState<ReportFiles>({})
  const [saving, setSaving] = useState(false)
  const [fileBusy, setFileBusy] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<MonthlyReportDetail | null>(null)
  const editingPeriodic = editing ? Boolean(editing.periodicFields) : periodic
  const formLabel = editingPeriodic ? "期报" : "月报"
  const [formatting, setFormatting] = useState<Formatting>({})
  const [values, setValues] = useState<FormDialogValues>(() => emptyValues(createFields))
  const [dirty, setDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()

  const [viewing, setViewing] = useState<MonthlyReportDetail | null>(null)
  const detailFiles = viewing ? groupReportFiles(viewing) : {}
  const detailFields = { ...viewing, ...viewing?.periodicFields }
  const [deleteIds, setDeleteIds] = useState<readonly string[]>([])
  const [deleteError, setDeleteError] = useState<string | undefined>()
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    void api
      .list(pid, {
        periodic,
        ...(view !== "all" ? { view } : {}),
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
        if (page > 1 && nextItems.length === 0) {
          setPage(Math.max(1, Math.ceil(result.data.total / PAGE_SIZE)))
          return
        }
        setItems(nextItems)
        setSelectedIds(new Set())
        setTotal(result.data.total)
        setLoadState(nextItems.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, from, page, pid, reloadKey, to, view, periodic])

  const refreshTasks = useProjectTaskRefresh()
  const refresh = useCallback(() => {
    setReloadKey((value) => value + 1)
    refreshTasks?.()
  }, [refreshTasks])

  const handleQuery = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setView(viewInput)
    setFrom(fromInput)
    setTo(toInput)
    setPage(1)
    setSelectedIds(new Set())
  }

  const handleReset = () => {
    setViewInput("all")
    setView("all")
    setFromInput("")
    setToInput("")
    setFrom("")
    setTo("")
    setPage(1)
    setSelectedIds(new Set())
  }

  const openCreate = () => {
    setFiles({})
    setEditing(null)
    setFormatting({})
    setValues(emptyValues(createFields))
    setFormError(undefined)
    setDirty(false)
    setWriteNotice("")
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
    setFiles(groupReportFiles(detail))
    setEditing(detail)
    setFormatting(detail.formatting ?? {})
    setValues(valuesFromDetail(detail))
    setFormError(undefined)
    setDirty(false)
    setWriteNotice("")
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

  function fileUploader(key: string, title: string) {
    return (
      <fieldset className="mt-2" disabled={fileBusy || saving}>
        <legend className="sr-only">{title}</legend>
        <RecordFileUploader
          api={fileApi}
          editable
          files={files[key] ?? []}
          onBusyChange={setFileBusy}
          onChange={(next) => {
            setFiles(previous => ({ ...previous, [key]: next }))
            setDirty(true)
          }}
        />
      </fieldset>
    )
  }

  const handleFieldChange = (fieldId: string, value: string, ranges: Formatting[string] = []) => {
    setFormatting((previous) => ({ ...previous, [fieldId]: ranges }))
    setValues((previous) => ({ ...previous, [fieldId]: value }))
    setDirty(true)
    setFormError(undefined)
  }

  useEffect(() => {
    setWriteNotice("")
  }, [pid, view, from, to, page])

  const persist = useCallback(
    async (action: MonthlyReportWriteAction, nextValues: FormDialogValues): Promise<boolean> => {
      if (fileBusy || saving) return false
      const payload = { ...buildPayload(nextValues, action, editingPeriodic), ...formatPayload(nextValues, formatting) }
      if (Object.keys(files).length || editing?.files?.length) {
        payload.fileIds = (files.tail ?? []).map(file => file.id)
        payload.fileSections = Object.fromEntries(
          Object.entries(files)
            .filter(([key, items]) => key !== "tail" && items.length > 0)
            .map(([key, items]) => [key, items.map(file => file.id)]),
        )
      }
      setSaving(true)
      try {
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
        setWriteNotice(`${formLabel}已保存，当前状态为「${STATUS_META[result.data.status].label}」`)
        refresh()
        return true
      } catch (error) {
        setFormError(error instanceof Error ? error.message : `${formLabel}保存失败，请重试`)
        return false
      } finally {
        setSaving(false)
      }
    },
    [api, editing, pid, refresh, files, fileBusy, saving, formatting, editingPeriodic, formLabel],
  )

  const handleDraft = (nextValues: FormDialogValues) => {
    if (nextValues.periodStart === "" || nextValues.periodEnd === "") {
      setFormError(`请填写${formLabel}记录时间（开始与结束日期）`)
      return
    }
    return persist("draft", nextValues)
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
      {
        id: "period",
        header: "报告周期",
        className: "record-period ly-num ly-r text-right w-52",
        render: (row) => (
          <div>
            <div>{formatPeriodRange(row.periodStart, row.periodEnd)}</div>
            <div className="ly-footnote font-normal text-muted-foreground">{row.periodic ? "期报" : "月报"}</div>
          </div>
        ),
      },
      {
        id: "status",
        className: "record-status",
        header: "状态",
        render: (row) => (
          <div className="flex flex-col items-start gap-1">
            <StatusTag status={STATUS_META[row.status].label} tone={STATUS_META[row.status].tone} />
            {row.status === "returned" && row.returnReason !== null ? (
              <span className="line-clamp-2 ly-footnote text-destructive" title={row.returnReason}>退回原因：{row.returnReason}</span>
            ) : null}
          </div>
        ),
      },
      { id: "createdBy", className: "record-author", header: "上传人员", render: (row) => row.createdByDisplayName },
      {
        id: "attachment",
        className: "record-count",
        header: "附件",
        render: (row) => row.files?.length ? `${row.files.length} 个` : "无附件",
      },
      {
        id: "uploadedAt",
        header: "上传时间",
        className: "record-time ly-num ly-r text-right",
        render: (row) => formatDateTime(row.createdAt),
      },
      {
        id: "actions",
        className: "record-actions w-20",
        header: "操作",
        render: (row) => {
          const deletable = canDeleteReport(row, permissions)
          return (
            <ActionMenu>
              <Button variant="outline" size="xs" onClick={() => void openView(row)}>
                <Eye className="size-3.5" aria-hidden="true" />
                查看
              </Button>
              {deletable ? (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setDeleteError(undefined)
                    setDeleteIds([row.id])
                  }}
                >
                  <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                  删除
                </Button>
              ) : null}
            </ActionMenu>
          )
        },
      },
    ]
  }, [permissions])

  const selectedReports = items.filter(item => deleteIds.includes(item.id))
  const deleteLabel = selectedReports.every(item => item.periodic)
    ? "期报"
    : selectedReports.some(item => item.periodic) ? "报告" : "月报"

  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      <h2 className="sr-only">监理{label}</h2>
      {writeNotice && !actionError && (
        <SuccessFeedback message={writeNotice} />
      )}
      <ListPage
        primaryColumn="period"
        className="record-list report-list"
        isRowSelectable={(row) => canDeleteReport(row, permissions)}
        loadState={loadState}
        columns={columns}
        rows={items}
        onRowOpen={openView}
        pagination={{
          total,
          page,
          pageSize: PAGE_SIZE,
          onPageChange: setPage,
        }}
        selectable={canUpdateOwn}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        appliedFilters={{
          onClear: handleReset,
          items: [
            {
              label: "日期",
              value: dateRangeLabel(from, to),
              remove: () => {
                setFromInput("")
                setToInput("")
                setFrom("")
                setTo("")
                setPage(1)
                setSelectedIds(new Set())
              },
            },
            {
              label: "范围",
              value: view === "all" ? "" : view === "reported" ? "已填报（不含暂存）" : "退回给我的",
              remove: () => {
                setView("all")
                setViewInput("all")
                setPage(1)
                setSelectedIds(new Set())
              },
            },
          ],
        }}
        filters={
          <Toolbar className="page-toolbar report-toolbar"
            lead={<ReportNavigation projectId={pid} current={periodic ? "periodic" : "monthly"} />}
            actions={<>
              <PageHelp>按所选时间填写形象进度、问题分析与监理工作重点，暂存后仍可继续编辑。</PageHelp>
              {canCreate ? (
                <Button size="sm" onClick={openCreate}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  写{label}
                </Button>
              ) : null}
            </>}
          >
            <form className="flex flex-wrap items-end gap-2" onSubmit={handleQuery}>
              <DateRangeFilter id="monthly" kind="report" from={fromInput} to={toInput} setFrom={setFromInput} setTo={setToInput} />
              <ReportViewFilter value={viewInput} onChange={setViewInput} />
              <FilterActions onReset={handleReset} />
            </form>
          </Toolbar>
        }
        onRetry={refresh}
        emptyTitle={`暂无${label}`}
        errorDescription={`${label}列表暂时无法显示，请稍后重试。`}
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
        <p role="alert" className="ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}

      <FormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        title={`${editing === null ? "新增" : "编辑"}监理${formLabel}`}
        saveLabel={submissionLabel(editing?.status)}
        groups={editingPeriodic ? [{ id: "period", title: "期报记录提取时间" }, { id: "content", title: "期报内容" }] : [...FORM_GROUPS]}
        fields={formFields(editingPeriodic ? PERIODIC_FIELD_DEFS : TEXT_FIELD_DEFS)}
        values={values}
        onFieldChange={handleFieldChange}
        renderField={(field, context) => field.type === "textarea" ? (
          <>
            <RichField
              id={context.fieldId}
              label={field.label}
              value={values[field.id] ?? ""}
              placeholder={field.placeholder}
              readOnly={context.readOnly}
              invalid={context.invalid}
              required={field.required}
              ranges={formatting[field.id]}
              onChange={(value, ranges) => handleFieldChange(field.id, value, ranges)}
            />
            {fileUploader(field.id, `${field.label}附件`)}
          </>
        ) : undefined}
        dirty={dirty}
        disableSubmit={fileBusy || saving}
        preventDismiss={fileBusy || saving}
        onCancel={closeForm}
        onDraft={handleDraft}
        submitError={formError}
        onSave={handleSave}
        hideDraftAction={editing !== null && editing.status !== "draft"}
        className="record-entry report-entry"
      >
        <FormGroup title="记录提取与附件">
          <Stack direction="row" wrap gap="md" className="p-3">
            <ReportSourceButton
              projectId={pid}
              kind={editingPeriodic ? "periodic" : "monthly"}
              values={values}
              onChange={handleFieldChange}
            />
            {fileUploader("tail", "整份报告附件")}
          </Stack>
        </FormGroup>
      </FormDialog>

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent kind="detail" className="record-entry">
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>查看{viewing?.periodicFields ? "期报" : "月报"}</DialogTitle>
              {viewing && <StatusTag status={STATUS_META[viewing.status].label} tone={STATUS_META[viewing.status].tone} />}
            </div>
            <DialogDescription>
              {viewing === null ? "" : formatPeriodRange(viewing.periodStart, viewing.periodEnd)}
            </DialogDescription>
          </DialogHeader>
          {viewing !== null ? (
            <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
              {viewing.status === "returned" && viewing.returnReason && (
                <p className="rounded-lg bg-tone-rose-bg p-3 ly-body text-tone-rose-fg">退回原因：{viewing.returnReason}</p>
              )}
              <Section title="报告内容">
                <dl className="record-summary record-narrative">
                  {(viewing.periodicFields ? PERIODIC_FIELD_DEFS : TEXT_FIELD_DEFS).map((field) => (
                    <div key={field.id} className="space-y-1">
                      <dt className="ly-footnote font-medium text-muted-foreground">{field.label}</dt>
                      <dd className="whitespace-pre-wrap ly-body text-foreground">
                        <RichText value={detailFields[field.id] ?? "—"} ranges={viewing.formatting?.[field.id]} />
                        {detailFiles[field.id]?.length ? (
                          <RecordFileUploader api={fileApi} editable={false} files={detailFiles[field.id] ?? []} />
                        ) : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Section>
              {detailFiles.tail?.length ? (
                <Section title="报告附件">
                  <RecordFileUploader
                    api={fileApi}
                    editable={false}
                    files={detailFiles.tail}
                  />
                </Section>
              ) : null}
            </div>
          ) : null}
          {viewing !== null && canEditReport(viewing, permissions) && (
            <DialogFooter>
              <Button onClick={() => openEdit(viewing)}>编辑</Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteIds.length > 0}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteIds([])
            setDeleteError(undefined)
          }
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>删除{deleteLabel}？</DialogTitle>
            <DialogDescription>
              将删除 {deleteIds.length} 份暂存{deleteLabel}，此操作不可恢复。
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p role="alert" className="ly-footnote text-destructive">
              {deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => {
                setDeleteIds([])
                setDeleteError(undefined)
              }}
            >
              取消
            </Button>
            <Button loading={deleting} variant="default" onClick={() => void confirmDelete()}>
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}