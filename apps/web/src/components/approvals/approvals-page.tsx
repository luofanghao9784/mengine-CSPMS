import { SuccessFeedback } from "@/components/business/success-feedback"
import { AttachmentPhotos, isPhotoName } from "@/components/business/attachment-photos"
import { ActionMenu } from "@/components/business/action-menu"
import { isOfficeFileName, OfficeEditButton } from "@/components/archive/office-editor"
import { FilterSelect } from "@/components/list/filter-select"
import { Section, Segmented, Toolbar } from "@lanyun/ui"
import { PaymentChanges } from "@/components/daily-records/payment-changes"
import { FilterSummary } from "@/components/list/filter-summary"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { PageHelp } from "@/components/ui/popover"
import { RichText } from "@/components/daily-records/rich-field"
import { useOpenEventAction, useProjectTaskRefresh } from "@/components/project-home/project-tasks"
import "@/components/daily-records/record-layout.css"
import "./approval-print.css"

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { NAVIGATE_EVENT, navigateTo } from "@/components/shell/shell-state"
import { Check, Eye, History, Undo2 } from "lucide-react"

import { ArchivePreview, AttachmentActions, canPreviewFile } from "@/components/archive/archive-preview"
import { archiveDisplayName, defaultArchiveApi } from "@/components/archive/archive-api"
import { saveBlob } from "@/components/archive/archive-page"
import { createDailyRecordsApi, previewRecordAttachment } from "@/components/daily-records/daily-records-api"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { StatusTag } from "@/components/business/status-tag"
import { DAILY_RECORD_GROUPS, findRecordSubType, recordUploadFields } from "@/components/daily-records/catalog"
import { RecordContentView, RecordSummary } from "@/components/daily-records/record-content-view"
import { BatchBar, ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { PERIODIC_FIELD_DEFS, TEXT_FIELD_DEFS } from "@/components/monthly-reports/fields"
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
import { Textarea } from "@/components/ui/textarea"
import type { Tone } from "@/lib/status-tones"

import { createApprovalsApi, createInstantApprovalsApi } from "./approvals-api"
import { InstantApprovalPanel } from "./instant-approval-panel"
import type {
  ApprovalDecision,
  ApprovalFile,
  ApprovalLogItem,
  ApprovalsApi,
  InstantApprovalsApi,
  NoticeSnapshot,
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
    return <p className="ly-body text-muted-foreground">{item.summary}</p>
  }
  return (
    <RecordContentView
      subType={definition}
      content={item.content}
      formatting={item.formatting}
      recordDate={item.recordDate}
    />
  )
}

function WeeklyDetail({ item }: { readonly item: PendingWeeklyApproval }) {
  return (
    <dl className="record-summary record-narrative">
      {WEEKLY_FIELD_DEFS.map((field) => (
        <div key={field.id} className="space-y-1">
          <dt className="ly-footnote font-medium text-muted-foreground">{field.label}</dt>
          <dd className="whitespace-pre-wrap ly-body">
            <RichText value={item.weeklyReport[field.id] ?? "—"} ranges={item.formatting?.[field.id]} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

function MonthlyDetail({ item }: { readonly item: PendingMonthlyApproval }) {
  return (
    <dl className="record-summary record-narrative">
      {(item.typeLabel === "监理期报" ? PERIODIC_FIELD_DEFS : TEXT_FIELD_DEFS).map((field) => (
        <div key={field.id} className="space-y-1">
          <dt className="ly-footnote font-medium text-muted-foreground">{field.label}</dt>
          <dd className="whitespace-pre-wrap ly-body">
            <RichText value={item.monthlyReport[field.id] ?? "—"} ranges={item.formatting?.[field.id]} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

function ApprovalContent({
  projectId,
  canReadAttachments,
  canEditAttachments,
  item,
  history,
  reason,
  documents: archivedFiles,
}: {
  readonly projectId: string
  readonly canReadAttachments: boolean
  readonly canEditAttachments?: boolean
  readonly item: PendingApprovalItem | NoticeSnapshot
  readonly history?: boolean
  readonly reason?: string | null
  readonly documents?: readonly ApprovalFile[]
}) {
  const [error, setError] = useState<string>()
  const [editedNames, setEditedNames] = useState<Record<string, string>>({})
  function attachmentSection(file: ApprovalFile) {
    if (item.targetType === "daily_record" && file.fieldCode) {
      const fields = recordUploadFields(findRecordSubType(item.groupCode, item.subType))
      return fields.find(field => field.code === file.fieldCode)?.label.replace(/^上传/u, "")
    }
    if (item.targetType !== "monthly_report" || !item.fileSections) return undefined
    const sections = item.fileSections
    const fields = item.typeLabel === "监理期报" ? PERIODIC_FIELD_DEFS : TEXT_FIELD_DEFS
    const section = fields.find(field => sections[field.id]?.includes(file.id))
    return section?.label
  }

  function attachmentLabel(file: ApprovalFile) {
    const section = attachmentSection(file)
    return section ? `${section} · ${file.fileName}` : file.fileName
  }

  const download = async (file: ApprovalFile, archived: boolean) => {
    setError(undefined)
    try {
      const result = archived
        ? await defaultArchiveApi.download(projectId, file.id)
        : await createDailyRecordsApi().downloadRecordAttachment?.(projectId, file.id)
      if (!result?.ok) {
        setError(result?.error.message ?? "附件暂不可用")
        return
      }
      saveBlob(result.blob, file.fileName)
    } catch {
      setError("下载失败，请稍后重试")
    }
  }
  const documents = archivedFiles?.map(file => ({ ...file, fileName: archiveDisplayName(file.fileName) }))
  const canOpen = canReadAttachments && (!history || item.targetType === "daily_record" || !!documents?.length)
  const attachments = (item.attachments ?? []).map(file => ({ ...file, fileName: editedNames[file.id] ?? archiveDisplayName(file.fileName) }))
  const photos = canOpen ? attachments.filter(file => isPhotoName(file.fileName)) : []
  const otherFiles = canOpen ? attachments.filter(file => !isPhotoName(file.fileName)) : attachments
  const archivedPhotos = (documents ?? []).filter(file => isPhotoName(file.fileName))

  return (
    <div className="approval-content min-w-0 space-y-3 [overflow-wrap:anywhere]">
      {reason && <p className="whitespace-pre-wrap ly-body text-destructive">退回原因　{reason}</p>}
      <Section title={item.targetType === "daily_record" ? "记录内容" : item.targetType === "notice_contact_form" ? "单据内容" : "报告内容"}>
        {(item.targetType === "weekly_report" || item.targetType === "monthly_report") && (
          <p className="tnum ly-body font-medium">报告周期　{item.periodStart} 至 {item.periodEnd}</p>
        )}
        {item.targetType === "notice_contact_form" && (
          <dl className="record-summary record-narrative">
            {item.fields.filter(([label]) => label !== "单据编号").map(([label, value]) => (
              <div key={label}>
                <dt className="ly-footnote font-medium text-muted-foreground">{label}</dt>
                <dd className="whitespace-pre-wrap ly-body">
                  <RichText value={value || "—"} ranges={item.formatting?.[label]} />
                </dd>
              </div>
            ))}
          </dl>
        )}
        {item.targetType === "daily_record" && <DailyDetail item={item} />}
        {item.targetType === "weekly_report" && <WeeklyDetail item={item} />}
        {item.targetType === "monthly_report" && <MonthlyDetail item={item} />}
      </Section>
      {item.attachments?.length ? (
        <Section title="提交附件" className="ly-body">
          <AttachmentPhotos projectId={projectId} photos={photos.map(file => ({
            id: file.id,
            label: attachmentSection(file),
            download: () => void download(file, false),
          }))} />
          {otherFiles.map((file) => !canOpen ? (
            <p key={file.id} className="break-all">{attachmentLabel(file)}</p>
          ) : (
            <div key={file.id} className="flex flex-wrap items-center gap-2 py-1">
              <span className="min-w-0 flex-1 break-all">{attachmentLabel(file)}</span>
              <span className="print:hidden">
                <AttachmentActions id={file.id} fileName={file.fileName} load={(id) => previewRecordAttachment(projectId, id)}>
                  {!history && canEditAttachments && isOfficeFileName(file.fileName) && (
                    <OfficeEditButton path={"/projects/" + projectId + "/office/record"}
                      fileId={file.id} name={file.fileName}
                      onSaved={updated => setEditedNames(names => ({ ...names, [file.id]: updated.fileName }))} />
                  )}
                  <Button size="xs" variant="outline" aria-label={`下载 ${attachmentLabel(file)}`} onClick={() => void download(file, false)}>
                    下载
                  </Button>
                </AttachmentActions>
              </span>
            </div>
          ))}
        </Section>
      ) : null}
      {documents?.length ? (
        <Section title="归档文件" className="ly-body print:hidden">
          {item.targetType === "daily_record" && (
            <p className="ly-footnote text-muted-foreground">日志汇总当天同类已通过记录，下载的是最新汇总。</p>
          )}
          <AttachmentPhotos projectId={projectId} photos={archivedPhotos.map(file => ({
            id: file.id,
            download: () => void download(file, true),
          }))} />
          {documents.filter(file => !isPhotoName(file.fileName)).map((file) => {
            const dot = file.fileName.lastIndexOf(".")
            const extension = file.fileName.slice(dot + 1).toLowerCase()
            return (
              <div key={file.id} className="flex flex-wrap items-center gap-2 py-1">
                <span className="min-w-0 flex-1 break-all">{file.fileName}</span>
                <ActionMenu keepMounted>
                  {canPreviewFile(extension) && (
                    <ArchivePreview projectId={projectId} file={{ id: file.id, fileName: file.fileName.slice(0, dot), extension }} />
                  )}
                  <Button size="xs" variant="outline" aria-label={`下载 ${file.fileName}`} onClick={() => void download(file, true)}>
                    下载
                  </Button>
                </ActionMenu>
              </div>
            )
          })}
        </Section>
      ) : null}
      {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
    </div>
  )
}

interface ApprovalQueueProps {
  readonly compact: boolean
  readonly periodic?: boolean
  readonly canReadAttachments: boolean
  readonly groupCode?: string
  readonly projectId: string
  readonly targetType: "daily_record" | "weekly_report" | "monthly_report"
  readonly label: string
  readonly canDecide: boolean
  readonly api: ApprovalsApi
}

type ReviewMode = "preview" | "review" | "confirm" | "direct"

function ApprovalQueue({ compact, periodic, groupCode = "all", projectId, targetType, label, canDecide, canReadAttachments, api }: ApprovalQueueProps) {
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
  const [reviewMode, setReviewMode] = useState<ReviewMode>("preview")
  const [viewing, setViewing] = useState<PendingApprovalItem | null>(null)
  const confirmSingle = reviewMode === "direct" || reviewMode === "confirm"
  const [returnTarget, setReturnTarget] = useState<PendingApprovalItem | { ids: readonly string[] } | null>(null)
  const [reason, setReason] = useState("")
  const [returnError, setReturnError] = useState<string | undefined>()

  const refreshTasks = useProjectTaskRefresh()
  const eventAction = useOpenEventAction(projectId)
  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
    refreshTasks?.()
  }, [refreshTasks])

  useEffect(() => {
    const controller = new AbortController()
    setSelectedIds(new Set())
    setLoadState("loading")
    setLoadError(undefined)
    void api
      .listPending(projectId, {
        targetType,
        ...(periodic !== undefined ? { periodic } : {}),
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
        if (page > 1 && result.data.items.length === 0) {
          setPage(Math.max(1, Math.ceil(result.data.total / PAGE_SIZE)))
          return
        }
        setItems([...result.data.items])
        setTotal(result.data.total)
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, groupCode, page, periodic, projectId, reloadKey, targetType])

  const unit = targetType === "daily_record" ? "条" : "份"

  const refreshAfterError = (text: string) => {
    setActionError(text)
    setSelectedIds(new Set())
    setReturnTarget(null)
    setViewing(null)
    reload()
  }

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
        if (viewing) setActionError(errorMessage(result.error))
        else refreshAfterError(errorMessage(result.error))
        return
      }
      if (result.data.approvedCount !== ids.length) {
        refreshAfterError("未确认审批结果，请核对审批状态。")
        return
      }
      setViewing(null)
      const archive = result.data.archiveCount ? `已生成或更新 ${result.data.archiveCount} 份归档文件。` : ""
      setNotice(`已通过 ${result.data.approvedCount} ${unit}${label}。${archive}`)
      setSelectedIds(new Set())
      reload()
    } catch {
      refreshAfterError("未确认审批结果，请核对审批状态。")
    } finally {
      setBusy(false)
    }
  }

  const requestReturn = (item: PendingApprovalItem | { ids: readonly string[] }) => {
    setNotice(undefined)
    setReturnTarget(item)
    setReason("")
    setReturnError(undefined)
    setActionError(undefined)
  }

  const submitReturn = async () => {
    if (!canDecide || returnTarget === null || busy) return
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
        ...("ids" in returnTarget ? { ids: returnTarget.ids } : { id: returnTarget.id }),
        reason: trimmed,
        expectedStatus: "submitted",
      })
      if (!result.ok) {
        if ("ids" in returnTarget) refreshAfterError(errorMessage(result.error))
        else setReturnError(errorMessage(result.error))
        return
      }
      const count = "ids" in returnTarget ? returnTarget.ids.length : 1
      const receipt = result.data
      const confirmed = "ids" in returnTarget
        ? "returnedCount" in receipt && receipt.returnedCount === count && receipt.decision === "returned"
        : "id" in receipt && receipt.id === returnTarget.id
      if (!confirmed || receipt.reason !== trimmed) {
        refreshAfterError("未确认退回结果，请核对审批状态。")
        return
      }
      setNotice(`已退回 ${count} ${unit}${label}。`)
      setReturnTarget(null)
      setViewing(null)
      setReason("")
      setSelectedIds(new Set())
      reload()
    } catch {
      if ("ids" in returnTarget) refreshAfterError("未确认退回结果，请核对审批状态。")
      else setReturnError("未确认退回结果，请刷新列表核对审批状态。")
    } finally {
      setBusy(false)
    }
  }

  const { requestClose, discardDialog } = useFormDismiss({
    open: canDecide && returnTarget !== null,
    dirty: reason !== "",
    busy,
    onClose: () => {
      setReturnTarget(null)
      setReturnError(undefined)
    },
  })

  const openReview = useCallback((row: PendingApprovalItem, mode: ReviewMode = "review") => {
    setReviewMode(mode)
    setActionError(undefined)
    setViewing(row)
  }, [])

  const columns = useMemo<ListColumn<PendingApprovalItem>[]>(() => {
    const content = (row: PendingApprovalItem) => row.targetType === "daily_record"
      ? <RecordSummary row={row} />
      : <span className="ly-num ly-body-strong">{row.summary || "—"}</span>
    const actions = (row: PendingApprovalItem) => (
      <ActionMenu>
        <Button size="xs" variant="outline" onClick={() => openReview(row)}>
          <Eye className="size-3.5" aria-hidden="true" />
          查看
        </Button>
        {canDecide ? (
          <>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => openReview(row, "direct")}>
              <Check className="size-3.5 text-tone-emerald-fg" aria-hidden="true" />
              通过
            </Button>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => requestReturn(row)}>
              <Undo2 className="size-3.5 text-destructive" aria-hidden="true" />
              退回
            </Button>
          </>
        ) : null}
      </ActionMenu>
    )
    if (compact) {
      return [{
        id: "summary",
        header: `待审批内容（${total} ${unit}）`,
        render: (row) => (
          <div className="space-y-1 py-1 whitespace-normal wrap-anywhere">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 ly-body-strong">{row.typeLabel}</span>
              {actions(row)}
            </div>
            {content(row)}
            {row.targetType === "daily_record" && <p className="ly-footnote ly-num">记录日期 {row.recordDate}</p>}
            <p className="ly-footnote text-muted-foreground">{row.createdByName} · {formatApprovalDateTime(row.submittedAt)}</p>
          </div>
        ),
      }]
    }
    return [
      {
        id: "summary",
        header: `${targetType === "daily_record" ? "填写内容" : "报告周期"}（待审批 ${total} ${unit}）`,
        render: content,
      },
      {
        id: "type",
        className: "record-type w-40",
        header: targetType === "daily_record" ? "类型 / 记录日期" : "类型",
        render: (row) => (
          <div>
            <div>{row.typeLabel}</div>
            {row.targetType === "daily_record" && <div className="ly-footnote ly-num text-muted-foreground">{row.recordDate}</div>}
          </div>
        ),
      },
      { id: "createdBy", className: "record-author", header: "提交人", render: (row) => row.createdByName },
      {
        id: "submittedAt",
        header: "提交时间",
        className: "record-time ly-num ly-r text-right",
        render: (row) => formatApprovalDateTime(row.submittedAt),
      },
      {
        id: "actions",
        header: "操作",
        className: "record-actions w-20",
        render: actions,
      },
    ]
  }, [busy, canDecide, compact, openReview, targetType, total, unit])

  const message = (text: string) => (
    <p role="alert" className="ly-footnote text-destructive">
      {text}
    </p>
  )

  return (
    <div className="space-y-4">
      {notice !== undefined && <SuccessFeedback message={notice} />}
      {actionError !== undefined && !viewing && message(actionError)}

      <ListPage
        className="record-list approval-queue"
        primaryColumn={compact ? undefined : "summary"}
        loadState={loadState}
        columns={columns}
        rows={items}
        onRowOpen={(row) => openReview(row, "preview")}
        pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
        selectable={canDecide}
        selectedIds={selectedIds}
        onSelectedIdsChange={(ids) => { if (!busy) setSelectedIds(ids) }}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle={`暂无待审批的${label}`}
        emptyDescription={eventAction && targetType === "daily_record"
          ? "当前筛选下没有待审批事项。已通过的记录可在审批记录中查看，后续整改与复查请到事件提醒办理。"
          : "当前筛选条件下没有待审批对象，全部处理完成后可查看审批记录。"}
        emptyAction={targetType === "daily_record" ? eventAction : undefined}
      />

      {canDecide && loadState === "ready" ? (
        <BatchBar
          selectedIds={selectedIds}
          onDeselectAll={() => setSelectedIds(new Set())}
          actions={[
            {
              id: "return",
              label: "批量退回",
              variant: "outline",
              visible: canDecide,
              onAction: (ids) => requestReturn({ ids: [...ids] }),
            },
            {
              id: "approve",
              label: "批量通过",
              visible: canDecide,
              requireConfirm: true,
              confirmTitle: "批量通过",
              confirmDescription: `确认通过所选 ${selectedIds.size} ${unit}${label}？通过后不可再修改。`,
              confirmLabel: "确认通过",
              confirmVariant: "default",
              onAction: (ids) => approve([...ids]),
            },
          ]}
        />
      ) : null}

      <Dialog
        open={viewing !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setViewing(null)
            setActionError(undefined)
          }
        }}
      >
        <DialogContent kind="detail" className="record-entry" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{reviewMode === "direct" ? "单条审批" : "查看审批内容"}</DialogTitle>
            <DialogDescription>
              {viewing && (
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <strong className="font-medium text-foreground">{viewing.typeLabel}</strong>
                  <span>上传人员 {viewing.createdByName}</span>
                  <span className="tnum">提交时间 {formatApprovalDateTime(viewing.submittedAt)}</span>
                </span>
              )}
            </DialogDescription>
          </DialogHeader>
          {viewing && <ApprovalContent canReadAttachments={canReadAttachments} canEditAttachments={reviewMode === "review" && canDecide}
            projectId={projectId} item={viewing} />}
          {canDecide && viewing && reviewMode !== "preview" && (
            <DialogFooter>
              {actionError && <p role="alert" className="w-full ly-body text-destructive">{actionError}</p>}
              {confirmSingle ? (
                <>
                  <p role="status" className="mr-auto self-center ly-body">仅通过当前这{unit}{label}，通过后不可修改。</p>
                  <Button variant="outline" disabled={busy} onClick={() => {
                    if (reviewMode === "direct") setViewing(null)
                    else setReviewMode("review")
                  }}>取消</Button>
                  <Button loading={busy} onClick={() => void approve([viewing.id])}>确认通过</Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" className="text-destructive" disabled={busy} onClick={() => requestReturn(viewing)}>退回</Button>
                  <Button disabled={busy} onClick={() => setReviewMode("confirm")}>通过此条</Button>
                </>
              )}
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={canDecide && returnTarget !== null}
        onOpenChange={(open) => {
          if (!open) requestClose()
        }}
      >
        <DialogContent kind="form" className="approval-return max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere">
          <DialogHeader>
            <DialogTitle>{returnTarget && "ids" in returnTarget ? "批量退回" : "退回审批对象"}</DialogTitle>
            <DialogDescription>
              {returnTarget === null ? "" : "ids" in returnTarget
                ? `已选 ${returnTarget.ids.length} ${unit}${label}`
                : `${returnTarget.typeLabel} · ${returnTarget.summary}`}
            </DialogDescription>
          </DialogHeader>
          <div className="cspms-form-section space-y-1">
            <Label data-required htmlFor="approval-return-reason">退回原因</Label>
            <Textarea
              id="approval-return-reason"
              aria-required
              disabled={busy}
              value={reason}
              placeholder="请填写退回原因，1～500 字"
              aria-invalid={returnError !== undefined}
              onChange={(event) => {
                setReason(event.target.value)
                setReturnError(undefined)
              }}
            />
            <p className="ly-footnote text-muted-foreground">{reason.trim().length}/500</p>
            {returnError !== undefined ? message(returnError) : null}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={requestClose}
            >
              取消
            </Button>
            <Button variant="default" loading={busy} onClick={() => void submitReturn()}>
              确认退回
            </Button>
          </DialogFooter>
          {discardDialog}
        </DialogContent>
      </Dialog>
    </div>
  )
}

interface ApprovalLogsDialogProps {
  readonly eventId?: string
  readonly canReadAttachments: boolean
  readonly projectName?: string
  readonly canDownload: boolean
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly projectId: string
  readonly api: ApprovalsApi
}

export function ApprovalLogsDialog({ eventId, projectName, open, onOpenChange, projectId, api, canDownload, canReadAttachments }: ApprovalLogsDialogProps) {
  const [viewing, setViewing] = useState<ApprovalLogItem | null>(null)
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
      .listLogs(projectId, { eventId, page, pageSize: PAGE_SIZE, signal: controller.signal })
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
  }, [api, eventId, open, page, projectId, reloadKey])

  const compact = useCompactDetail(open)
  const columns = useMemo<ListColumn<ApprovalLogItem>[]>(() => {
    const summary = (row: ApprovalLogItem) => (
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{row.typeLabel}</p>
        <p className="ly-footnote text-muted-foreground [overflow-wrap:anywhere]">
          {!row.targetDeleted && row.hasSummarySnapshot === false && <span className="mr-1">当前版本</span>}
          {row.targetDeleted ? "对象已删除" : row.targetSummary ?? "—"}
        </p>
      </div>
    )
    const decision = (row: ApprovalLogItem) => (
      <div className="space-y-1">
        <StatusTag status={DECISION_META[row.decision].label} tone={DECISION_META[row.decision].tone} />
        {row.reason && <p className="ly-footnote [overflow-wrap:anywhere]">{row.reason}</p>}
      </div>
    )
    const reviewer = (row: ApprovalLogItem) => (
      <div className="space-y-1 ly-footnote text-muted-foreground">
        <p className="text-foreground">{row.decidedByName}</p>
        <time className="tnum" dateTime={row.decidedAt}>{formatApprovalDateTime(row.decidedAt)}</time>
      </div>
    )
    const snapshot = (row: ApprovalLogItem) => row.snapshot ? (
      <Button size="xs" variant="outline" onClick={() => setViewing(row)}>查看当时内容</Button>
    ) : <span className="ly-footnote text-muted-foreground">无正文快照</span>

    if (compact) {
      return [{
        id: "entry",
        header: "审批内容与结果",
        render: (row) => (
          <div className="space-y-2 py-1">
            {summary(row)}
            {decision(row)}
            <div className="flex flex-wrap items-end justify-between gap-2">
              {reviewer(row)}
              {snapshot(row)}
            </div>
          </div>
        ),
      }]
    }
    return [
      { id: "summary", header: "审批类型与摘要", render: summary },
      { id: "decision", header: "审批结果", render: decision },
      { id: "decidedAt", header: "审批人与时间", render: reviewer },
      { id: "snapshot", header: "审批内容", render: snapshot },
    ]
  }, [compact])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent kind="detail" className="record-entry approval-history">
        <DialogHeader>
          <DialogTitle>审批记录</DialogTitle>
          {eventId && <DialogDescription>仅展示本事件来源单据或记录的审批历史。</DialogDescription>}
        </DialogHeader>
        <Dialog open={viewing !== null} onOpenChange={(value) => !value && setViewing(null)}>
          <DialogContent kind="detail" className="record-entry" data-approval-copy={canDownload && viewing?.snapshot ? "" : undefined}>
            <DialogHeader>
              <DialogTitle>{viewing?.snapshot?.typeLabel} · 审批时内容</DialogTitle>
              <DialogDescription>
                {projectName && <span className="mb-1 block">{projectName}</span>}
                {viewing?.snapshot && viewing.snapshot.targetType !== "notice_contact_form" && (
                  <span className="block sm:mr-3 sm:inline">填写人　{viewing.snapshot.createdByName}</span>
                )}
                {viewing && `${DECISION_META[viewing.decision].label} · 审批人 ${viewing.decidedByName} · ${formatApprovalDateTime(viewing.decidedAt)}`}
              </DialogDescription>
            </DialogHeader>
            {viewing?.snapshot && (
              <ApprovalContent
                projectId={projectId}
                canReadAttachments={canReadAttachments}
                item={viewing.snapshot}
                history
                reason={viewing.reason}
                documents={canDownload ? viewing.documents : undefined}
              />
            )}
            {canDownload && viewing?.snapshot && (
              <DialogFooter>
                <Button onClick={() => window.print()}>打印审批记录</Button>
              </DialogFooter>
            )}
          </DialogContent>
        </Dialog>
        <ListPage
          className="record-list min-h-0 rounded-xl bg-card p-1"
          primaryColumn={compact ? undefined : "summary"}
          loadState={loadState}
          columns={columns}
          rows={items}
          canOpenRow={(row) => Boolean(row.snapshot)}
          onRowOpen={setViewing}
          pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
          errorDescription={loadError}
          onRetry={() => setReloadKey((value) => value + 1)}
          emptyTitle="暂无审批记录"
          emptyDescription="通过或退回审批对象后，这里会记录审批人与审批时间。"
        />
      </DialogContent>
    </Dialog>
  )
}

export interface ApprovalsPageProps {
  readonly projectName?: string
  readonly projectId: string
  /** 当前项目有效权限点；按钮按权限点显隐，服务端仍独立校验。 */
  readonly permissions: ReadonlySet<string>
  readonly api?: ApprovalsApi
  /** 通知单-即时审批数据源；测试注入假实现，生产走默认接口适配器。 */
  readonly instantApi?: InstantApprovalsApi
}

const APPROVAL_TABS = [
  { value: "daily", label: "每日记录审批", queue: { targetType: "daily_record", label: "每日记录" } },
  { value: "weekly", label: "监理周报审批", queue: { targetType: "weekly_report", label: "周报" } },
  { value: "monthly", label: "监理月报审批", queue: { targetType: "monthly_report", label: "月报", periodic: false } },
  { value: "periodic", label: "监理期报审批", queue: { targetType: "monthly_report", label: "期报", periodic: true } },
  { value: "notice", label: "通知单-即时审批", queue: null },
] as const

const DECISION_TABS = [
  ...APPROVAL_TABS,
  { value: "ledger", label: "更正与作废审批", queue: null },
] as const

function subscribeToTab(update: () => void) {
  window.addEventListener("popstate", update)
  window.addEventListener(NAVIGATE_EVENT, update)
  return () => {
    window.removeEventListener("popstate", update)
    window.removeEventListener(NAVIGATE_EVENT, update)
  }
}

function currentTab() {
  return new URLSearchParams(window.location.search).get("tab")
}

export function ApprovalsPage({
  projectId,
  projectName,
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
  const compact = useCompactDetail(true)
  const tabs = canDecide ? DECISION_TABS : APPROVAL_TABS
  const requestedTab = useSyncExternalStore(subscribeToTab, currentTab)
  const activeTab = tabs.find(item => item.value === requestedTab) ?? tabs[0]
  const tab = activeTab.value
  const selectTab = (value: string) => {
    if (value === tab || !tabs.some(item => item.value === value)) return
    const url = new URL(window.location.href)
    url.searchParams.set("tab", value)
    navigateTo(url.pathname + url.search + url.hash)
  }
  const [groupCode, setGroupCode] = useState("all")
  const [logsOpen, setLogsOpen] = useState(false)

  return (
    <div className="cspms-page w-full space-y-4">
      <h2 className="sr-only">总监审批</h2>
      <Toolbar className="page-toolbar"
        lead={
          compact ? (
            <FilterSelect aria-label="审批类型" options={tabs} value={tab} onValueChange={selectTab} />
          ) : (
            <div className="max-w-full overflow-x-auto">
              <Segmented role="tabs" label="审批类型" value={tab} onChange={selectTab} items={[...tabs]} />
            </div>
          )
        }
        actions={<>
          {tab === "ledger" ? (
            <PageHelp>选择申请核对更正前后的内容或待作废记录。通过后重新生成相关台账，驳回时需填写审批意见。</PageHelp>
          ) : (
            <PageHelp>勾选记录或报告后可批量通过或退回。通过后，需跟进的事项转入事件提醒，由监理人员跟进整改与复查。周报、月报和期报通过后自动归档。</PageHelp>
          )}
          <Button variant="outline" onClick={() => setLogsOpen(true)}>
            <History className="size-3.5" aria-hidden="true" />
            审批记录
          </Button>
        </>}
      >
        {tab === "daily" ? (
          <div className="flex items-center gap-2">
            <Label htmlFor="approval-group">记录分组</Label>
            <FilterSelect
              id="approval-group"
              className="w-36"
              value={groupCode}
              onValueChange={(value) => {
                if (value === null) return
                setGroupCode(value)
              }}
              options={GROUP_OPTIONS}
            />
          </div>
        ) : null}
      </Toolbar>

      <FilterSummary
        onClear={() => setGroupCode("all")}
        items={[
          {
            label: "记录分组",
            value: tab === "daily" && groupCode !== "all" ? GROUP_OPTIONS.find((item) => item.value === groupCode)?.label : "",
            remove: () => setGroupCode("all"),
          },
        ]}
      />
      <div role="tabpanel" data-slot="tabs-content">
        {tab === "ledger" ? (
          <PaymentChanges permissions={permissions} key={projectId} projectId={projectId} review />
        ) : activeTab.queue === null ? (
          <InstantApprovalPanel projectId={projectId} canDecide={canDecide} api={instantApi} />
        ) : (
          <ApprovalQueue
            canReadAttachments={permissions.has("project.record.view")}
            key={`${projectId}-${canDecide}-${tab}-${tab === "daily" ? groupCode : ""}`}
            groupCode={tab === "daily" ? groupCode : "all"}
            projectId={projectId}
            compact={compact}
            {...activeTab.queue}
            canDecide={canDecide}
            api={api}
          />
        )}
      </div>

      <ApprovalLogsDialog
        canReadAttachments={permissions.has("project.record.view")}
        projectName={projectName}
        canDownload={permissions.has("project.archive.view") && permissions.has("project.record.view")}
        open={logsOpen}
        onOpenChange={setLogsOpen}
        projectId={projectId}
        api={api}
      />
    </div>
  )
}
