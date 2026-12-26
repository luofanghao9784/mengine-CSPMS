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
import { Eye, Pencil, Trash2, Plus } from "lucide-react"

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

import { createWeeklyReportsApi } from "./weekly-reports-api"
import type {
  WeeklyReportDetail,
  WeeklyReportListItem,
  WeeklyReportStatus,
  WeeklyReportTextFields,
  WeeklyReportsApi,
  WeeklyReportWriteAction,
  WeeklyReportWritePayload,
} from "./types"

const PAGE_SIZE = 10

const STATUS_META: Readonly<
  Record<WeeklyReportStatus, { readonly label: string; readonly tone: "gray" | "sky" | "emerald" | "rose" }>
> = {
  draft: { label: "暂存", tone: "gray" },
  submitted: { label: "待审批", tone: "sky" },
  approved: { label: "已通过", tone: "emerald" },
  returned: { label: "已退回", tone: "rose" },
}

interface TextFieldDef {
  readonly id: keyof WeeklyReportTextFields
  readonly label: string
  readonly groupId: string
  readonly required?: boolean
}

const TEXT_FIELD_DEFS: readonly TextFieldDef[] = [
  {
    id: "progressCompleted",
    label: "截止本周末完成形象进度",
    groupId: "progress",
    required: true,
  },
  {
    id: "progressNextWeek",
    label: "下周计划完成形象进度",
    groupId: "progress",
    required: true,
  },
  { id: "progressComparison", label: "本周实际进度与计划进度比较", groupId: "progress" },
  {
    id: "constructionSafetyReview",
    label: "施工单位安全生产管理工作评述",
    groupId: "supervision",
  },
  {
    id: "progressQualityControl",
    label: "工程进度、质量控制工作情况",
    groupId: "supervision",
  },
  { id: "safetySupervision", label: "安全生产管理的监理工作情况", groupId: "supervision" },
  { id: "issueProgress", label: "进度类主要问题分析及处理情况", groupId: "issues" },
  { id: "issueQuality", label: "质量类主要问题分析及处理情况", groupId: "issues" },
  { id: "issueSafety", label: "安全类主要问题分析及处理情况", groupId: "issues" },
  { id: "issuePayment", label: "计量与支付类主要问题分析及处理情况", groupId: "issues" },
  { id: "issueContract", label: "合同管理类主要问题分析及处理情况", groupId: "issues" },
  { id: "supervisionFocus", label: "工程监理的工作重点", groupId: "focus", required: true },
  {
    id: "internalManagement",
    label: "项目监理机构内部管理的工作重点",
    groupId: "focus",
  },
]

const FORM_GROUPS: readonly FormDialogGroup[] = [
  { id: "period", title: "周报记录填写时间" },
  { id: "progress", title: "形象进度" },
  { id: "supervision", title: "施工与监理工作" },
  { id: "issues", title: "五类主要问题分析及处理" },
  { id: "focus", title: "工作重点" },
]

const FORM_FIELDS: readonly FormDialogField[] = [
  { id: "periodStart", groupId: "period", label: "开始日期", type: "date", required: true },
  { id: "periodEnd", groupId: "period", label: "结束日期", type: "date", required: true },
  ...TEXT_FIELD_DEFS.map((field) => ({
    id: field.id,
    groupId: field.groupId,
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

function valuesFromDetail(report: WeeklyReportDetail): FormDialogValues {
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

function buildPayload(values: FormDialogValues, action: WeeklyReportWriteAction): WeeklyReportWritePayload {
  const payload: WeeklyReportWritePayload = {
    periodStart: values.periodStart?.trim() ?? "",
    periodEnd: values.periodEnd?.trim() ?? "",
    action,
  }
  for (const field of TEXT_FIELD_DEFS) {
    payload[field.id] = textOrNull(values[field.id])
  }
  return payload
}

function canEditReport(row: WeeklyReportListItem, permissions: ReadonlySet<string>): boolean {
  if (row.status === "approved") return false
  const canOwn = permissions.has("project.record.update_own")
  const canAny = permissions.has("project.record.update_any")
  if (row.status === "submitted") return canAny
  if (row.isOwn) return canOwn || canAny
  return canAny
}

function canDeleteReport(row: WeeklyReportListItem, permissions: ReadonlySet<string>): boolean {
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

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

export interface WeeklyReportsPageProps {
  readonly pid: string
  /** 当前项目有效权限点；按钮按权限点显隐，服务端仍独立校验。 */
  readonly permissions: ReadonlySet<string>
  readonly api?: WeeklyReportsApi
}

export function WeeklyReportsPage({ pid, permissions, api: injectedApi }: WeeklyReportsPageProps) {
  const api = useMemo(() => injectedApi ?? createWeeklyReportsApi(), [injectedApi])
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
  const [items, setItems] = useState<WeeklyReportListItem[]>([])
  const [total, setTotal] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [writeNotice, setWriteNotice] = useState("")
  const [actionError, setActionError] = useState<string | undefined>()

  const fileApi = useMemo(() => recordAttachmentApi(createDailyRecordsApi(), pid), [pid])
  const [files, setFiles] = useState<readonly RecordTailAttachmentDraft[]>([])
  const [saving, setSaving] = useState(false)
  const [fileBusy, setFileBusy] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<WeeklyReportDetail | null>(null)
  const [formatting, setFormatting] = useState<Formatting>({})
  const [values, setValues] = useState<FormDialogValues>(emptyValues)
  const [dirty, setDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()

  const [viewing, setViewing] = useState<WeeklyReportDetail | null>(null)
  const [deleteIds, setDeleteIds] = useState<readonly string[]>([])
  const [deleteError, setDeleteError] = useState<string | undefined>()
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    void api
      .list(pid, {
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
  }, [api, from, page, pid, reloadKey, to, view])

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
    setFiles([])
    setEditing(null)
    setFormatting({})
    setValues(emptyValues())
    setFormError(undefined)
    setDirty(false)
    setWriteNotice("")
    setFormOpen(true)
  }

  const loadDetail = useCallback(
    async (id: string): Promise<WeeklyReportDetail | null> => {
      const result = await api.detail(pid, id)
      if (!result.ok) {
        setActionError(errorMessage(result.error))
        return null
      }
      return result.data
    },
    [api, pid],
  )

  const openEdit = async (row: WeeklyReportListItem) => {
    const detail = await loadDetail(row.id)
    if (detail === null) return
    setActionError(undefined)
    setFiles(recordTailDraftFromRecord(detail).files)
    setEditing(detail)
    setFormatting(detail.formatting ?? {})
    setValues(valuesFromDetail(detail))
    setFormError(undefined)
    setDirty(false)
    setWriteNotice("")
    setFormOpen(true)
  }

  const openView = async (row: WeeklyReportListItem) => {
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
    async (action: WeeklyReportWriteAction, nextValues: FormDialogValues): Promise<boolean> => {
      if (fileBusy || saving) return false
      const payload = { ...buildPayload(nextValues, action), ...formatPayload(nextValues, formatting) }
      if (files.length || editing?.files?.length) payload.fileIds = files.map((file) => file.id)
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
        setWriteNotice(`周报已保存，当前状态为「${STATUS_META[result.data.status].label}」`)
        refresh()
        return true
      } catch (error) {
        setFormError(error instanceof Error ? error.message : "周报保存失败，请重试")
        return false
      } finally {
        setSaving(false)
      }
    },
    [api, editing, pid, refresh, files, fileBusy, saving, formatting],
  )

  const handleDraft = (nextValues: FormDialogValues) => {
    if (nextValues.periodStart === "" || nextValues.periodEnd === "") {
      setFormError("请填写周报周期（开始与结束日期）")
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

  const columns = useMemo<ListColumn<WeeklyReportListItem>[]>(() => {
    return [
      {
        id: "period",
        className: "record-period ly-num ly-r text-right w-52",
        header: "报告周期",
        render: (row) => `${row.periodStart} 至 ${row.periodEnd}`,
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
      { id: "createdBy", className: "record-author", header: "填写人", render: (row) => row.createdByDisplayName },
      {
        id: "attachment",
        className: "record-count",
        header: "附件",
        render: (row) => row.files?.length ? `${row.files.length} 个` : "无附件",
      },
      { id: "submittedAt", className: "record-time ly-num ly-r text-right", header: "提交时间", render: (row) => formatDateTime(row.submittedAt) },
      {
        id: "actions",
        className: "record-actions w-20",
        header: "操作",
        render: (row) => {
          const editable = canEditReport(row, permissions)
          const deletable = canDeleteReport(row, permissions)
          return (
            <ActionMenu>
              <Button variant="outline" size="xs" onClick={() => void openView(row)}>
                <Eye className="size-3.5" aria-hidden="true" />
                查看
              </Button>
              {editable ? (
                <Button variant="outline" size="xs" onClick={() => void openEdit(row)}>
                  <Pencil className="size-3.5" aria-hidden="true" />
                  编辑
                </Button>
              ) : null}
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

  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      <h2 className="sr-only">监理周报</h2>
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
            lead={<ReportNavigation projectId={pid} current="weekly" />}
            actions={<>
              <PageHelp>按周填写形象进度、问题分析与监理工作重点，暂存后仍可继续编辑。</PageHelp>
              {canCreate ? (
                <Button size="sm" onClick={openCreate}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  写周报
                </Button>
              ) : null}
            </>}
          >
            <form className="flex flex-wrap items-end gap-2" onSubmit={handleQuery}>
              <DateRangeFilter id="weekly" kind="report" from={fromInput} to={toInput} setFrom={setFromInput} setTo={setToInput} />
              <ReportViewFilter value={viewInput} onChange={setViewInput} />
              <FilterActions onReset={handleReset} />
            </form>
          </Toolbar>
        }
        onRetry={refresh}
        emptyTitle="暂无周报"
        errorDescription="周报列表暂时无法显示，请稍后重试。"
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
        title={editing === null ? "新增监理周报" : "编辑监理周报"}
        saveLabel={submissionLabel(editing?.status)}
        groups={[...FORM_GROUPS]}
        fields={[...FORM_FIELDS]}
        values={values}
        onFieldChange={handleFieldChange}
        renderField={(field, context) => field.type === "textarea" ? (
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
            <ReportSourceButton projectId={pid} kind="weekly" values={values} onChange={handleFieldChange} />
            <RecordFileUploader
              api={fileApi}
              editable
              files={files}
              onBusyChange={setFileBusy}
              onChange={(next) => {
                setFiles(next)
                setDirty(true)
              }}
            />
          </Stack>
        </FormGroup>
      </FormDialog>

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent kind="detail" className="record-entry">
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>查看周报</DialogTitle>
              {viewing && <StatusTag status={STATUS_META[viewing.status].label} tone={STATUS_META[viewing.status].tone} />}
            </div>
            <DialogDescription>
              {viewing === null ? "" : `${viewing.periodStart} 至 ${viewing.periodEnd}`}
            </DialogDescription>
          </DialogHeader>
          {viewing !== null ? (
            <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
              {viewing.status === "returned" && viewing.returnReason && (
                <p className="rounded-lg bg-tone-rose-bg p-3 ly-body text-tone-rose-fg">退回原因：{viewing.returnReason}</p>
              )}
              <Section title="报告内容">
                <dl className="record-summary record-narrative">
                  {TEXT_FIELD_DEFS.map((field) => (
                    <div key={field.id} className="space-y-1">
                      <dt className="ly-footnote font-medium text-muted-foreground">{field.label}</dt>
                      <dd className="whitespace-pre-wrap ly-body text-foreground">
                        <RichText value={viewing[field.id] ?? "—"} ranges={viewing.formatting?.[field.id]} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </Section>
              {viewing.files?.length ? (
                <Section title="报告附件">
                  <RecordFileUploader
                    api={fileApi}
                    editable={false}
                    files={recordTailDraftFromRecord(viewing).files}
                  />
                </Section>
              ) : null}
            </div>
          ) : null}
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
            <DialogTitle>删除周报？</DialogTitle>
            <DialogDescription>
              将删除 {deleteIds.length} 份暂存周报，此操作不可恢复。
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