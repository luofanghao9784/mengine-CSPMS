import { archiveDisplayName } from "@/components/archive/archive-api"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { isOfficeFileName, OfficeEditButton } from "@/components/archive/office-editor"
import { AttachmentActions } from "@/components/archive/archive-preview"
import { DetailGrid } from "@/components/business/detail-grid"
import { List, ListHead, ListRow, Loader, Section, Segmented, Timeline, Toolbar, type TimelineItem } from "@lanyun/ui"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { PageHelp } from "@/components/ui/popover"
import { NAVIGATE_EVENT, navigateTo } from "@/components/shell/shell-state"
import { useProjectTaskRefresh } from "@/components/project-home/project-tasks"
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react"
import { Download, Eye, ImagePlus, Paperclip, Trash2 } from "lucide-react"

import { useCompactDetail } from "@/components/business/use-compact-detail"
import { OptionSelect } from "@/components/ui/select"
import { StatusTag } from "@/components/business/status-tag"
import { NoticeContactFormPreview } from "@/components/daily-records/notice-contact-forms"
import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { DateInput, Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Textarea } from "@/components/ui/textarea"
import type { Tone } from "@/lib/status-tones"

import { formatEventDateTime } from "./event-time"
import { NoticeAssignment } from "./rectification"
import { createEventsApi } from "./events-api"
import type {
  EventAttachmentItem,
  EventAttachmentKind,
  EventImageItem,
  EventsApi,
  ProjectEventDetail,
  ProjectEventFilter,
  ProjectEventItem,
  ProjectEventStatus,
} from "./types"

const EventSourceDialog = lazy(() => import("./event-source-dialog"))
const PAGE_SIZE = 10

/** 立达口径：回复文件最多 3 个、图片最多 9 张。 */
const ATTACHMENT_LIMITS: Readonly<Record<EventAttachmentKind, number>> = {
  reply_file: 3,
  image: 9,
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.rel = "noopener"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`
  const kib = sizeBytes / 1024
  if (kib < 1024) return `${kib.toFixed(1)} KB`
  return `${(kib / 1024).toFixed(1)} MB`
}

interface DeleteTarget {
  readonly id: string
  readonly fileName: string
  readonly kind: EventAttachmentKind
}

function attachToDetail(
  detail: ProjectEventDetail,
  attachment: EventAttachmentItem,
): ProjectEventDetail {
  if (attachment.kind === "reply_file") {
    return {
      ...detail,
      replyFiles: [...detail.replyFiles, { id: attachment.id, fileName: attachment.fileName }],
    }
  }
  return {
    ...detail,
    images: [
      ...detail.images,
      {
        id: attachment.id,
        fileName: attachment.fileName,
        sizeBytes: attachment.sizeBytes,
        mimeType: attachment.mimeType,
        uploadedAt: attachment.uploadedAt,
      },
    ],
  }
}

/** 图片卡片墙：缩略图走 preview 接口，点开显示大图；卸载时释放 blob URL。 */
function EventImageCard({
  projectId,
  eventId,
  image,
  api,
  canDelete,
  onRequestDelete,
}: {
  readonly projectId: string
  readonly eventId: string
  readonly image: EventImageItem
  readonly api: EventsApi
  readonly canDelete: boolean
  readonly onRequestDelete: (target: DeleteTarget) => void
}) {
  const fileName = archiveDisplayName(image.fileName)
  const [url, setUrl] = useState<string | undefined>()
  const [loadError, setLoadError] = useState<string | undefined>()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    let objectUrl: string | undefined
    void api.previewAttachment(projectId, eventId, image.id).then((result) => {
      if (cancelled) return
      if (!result.ok) {
        setLoadError(errorMessage(result.error))
        return
      }
      objectUrl = URL.createObjectURL(result.blob)
      setUrl(objectUrl)
    })
    return () => {
      cancelled = true
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    }
  }, [api, eventId, image.id, projectId])

  return (
    <figure className="w-28 space-y-1">
      <button
        type="button"
        className="block aspect-square w-full overflow-hidden rounded-md ring-1 ring-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`查看大图 ${fileName}`}
        disabled={url === undefined}
        onClick={() => setOpen(true)}
      >
        {url === undefined ? (
          <span className="flex size-full items-center justify-center ly-footnote text-muted-foreground">
            {loadError ?? <Loader size="sm" />}
          </span>
        ) : (
          <img src={url} alt={fileName} className="size-full object-cover" />
        )}
      </button>
      <figcaption className="truncate ly-footnote text-muted-foreground" data-hint={fileName}>
        {fileName}
      </figcaption>
      <p className="ly-footnote text-muted-foreground">{formatFileSize(image.sizeBytes)}</p>
      {canDelete ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto p-0 ly-footnote text-destructive"
          onClick={() => onRequestDelete({ id: image.id, fileName, kind: "image" })}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          删除
        </Button>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent kind="detail">
          <DialogHeader>
            <DialogTitle>{fileName}</DialogTitle>
            <DialogDescription>图片预览</DialogDescription>
          </DialogHeader>
          {url === undefined ? null : (
            <img src={url} alt={fileName} className="max-h-[70vh] w-full object-contain" />
          )}
        </DialogContent>
      </Dialog>
    </figure>
  )
}

const FILTER_OPTIONS: readonly { readonly value: ProjectEventFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "open", label: "未闭环" },
  { value: "overdue", label: "已逾期" },
  { value: "monitor", label: "待监理处理" },
  { value: "dispatch", label: "待下发整改" },
  { value: "waiting", label: "待施工回复" },
  { value: "review", label: "待监理复查" },
  { value: "pending", label: "未处理" },
  { value: "handled", label: "已处理" },
]

function eventFiltersFromUrl() {
  const params = new URLSearchParams(window.location.search)
  if (params.get("filter") === "direct") return { filter: "direct" as const, date: params.get("date") ?? "" }
  const filter = FILTER_OPTIONS.find((option) => option.value === params.get("filter"))?.value ?? "all"
  return { filter, date: params.get("date") ?? "" }
}

const STATUS_META: Readonly<Record<ProjectEventStatus, { label: string; tone: Tone }>> = {
  0: { label: "未处理", tone: "amber" },
  1: { label: "已完成", tone: "emerald" },
  2: { label: "未通过", tone: "rose" },
}

function statusLabel(status: ProjectEventStatus): string {
  return STATUS_META[status].label
}

export { formatEventDateTime } from "./event-time"

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

function responsibility(event: ProjectEventItem) {
  const supervisor = event.supervisor || "项目监理组"
  if (event.status === 1) return { stage: "已办结", owner: event.completedBy || "详见处理记录" }
  if (event.awaitingReview) return { stage: "待监理复查", owner: supervisor }
  if (event.contractor) return { stage: "待施工回复", owner: event.contractor }
  if (event.sourceKind === "notice") return { stage: "待下发整改", owner: supervisor }
  return { stage: "待监理处理", owner: supervisor }
}

function eventDeadline(event: ProjectEventItem) {
  if (!event.contractor && event.source.kind !== "record") return null
  return formatEventDateTime(event.dueAt)
}

function EventSummary({ detail, permissions, projectId }: {
  detail: ProjectEventDetail
  permissions: ReadonlySet<string>
  projectId: string
}) {
  const [source, setSource] = useState<"record" | "history" | null>(null)
  const category = [detail.isQuality && "质量", detail.isSafety && "安全"].filter(Boolean).join(" · ")
  const { owner } = responsibility(detail)
  const waiting = detail.status !== 1 && detail.contractor && !detail.awaitingReview
  const fields = [
    waiting
      ? { label: "监理跟进人", value: detail.supervisor || "项目监理组" }
      : { label: detail.status === 1 ? "办结人" : "当前处理人", value: owner },
    { label: "发起人", value: detail.originator || "未记录" },
    { label: "审批人", value: detail.approvedBy || "未记录" },
    { label: "提交时间", value: formatEventDateTime(detail.submittedAt) },
  ]
  if (detail.approvedAt) fields.push({ label: "审批通过时间", value: formatEventDateTime(detail.approvedAt) })
  const deadline = eventDeadline(detail)
  if (deadline) fields.push({ label: detail.contractor ? "整改截止" : "处理期限", value: deadline })
  if (detail.status !== 1 && !detail.contractor && detail.source.kind === "notice") {
    fields.push({ label: "整改单位", value: "尚未下发" })
  }
  if (detail.contractor) {
    fields.push(
      { label: "整改单位", value: detail.contractor },
      { label: "下发人", value: detail.assignedBy || "—" },
      { label: "下发时间", value: formatEventDateTime(detail.assignedAt ?? null) },
    )
  }
  if (detail.completedAt) fields.push({ label: "完成时间", value: formatEventDateTime(detail.completedAt) })

  return (
    <Section
      title={<><span className="sr-only">事件名称:</span><span>{detail.name}</span></>}
      meta={category}
      actions={
        <ActionMenu keepMounted>
          {detail.source.kind !== "record" && (
            <NoticeContactFormPreview kind={detail.source.kind} value={detail.source} projectName={detail.projectName} />
          )}
          {detail.recordId && permissions.has("project.record.view") && (
            <Button variant="outline" size="xs" onClick={() => setSource("record")}>原始记录</Button>
          )}
          {permissions.has("project.approval.view") && (
            <Button variant="outline" size="xs" onClick={() => setSource("history")}>审批记录</Button>
          )}
        </ActionMenu>
      }
    >
      {source && (
        <Suspense fallback={<p role="status">加载中…</p>}>
          <EventSourceDialog projectId={projectId} detail={detail} permissions={permissions}
            source={source} onClose={() => setSource(null)} />
        </Suspense>
      )}
      {detail.content && <p className="mb-3 whitespace-pre-wrap ly-body">{detail.content}</p>}
      {detail.hazardPart && (
        <p className="mb-3 ly-body">
          <span className="mr-2 ly-footnote text-muted-foreground">危大工程部位</span>
          {detail.hazardPart}
        </p>
      )}
      <div className="border-t pt-3">
        <DetailGrid items={fields} />
      </div>
    </Section>
  )
}

function EventHistory({ detail, compact }: { detail: ProjectEventDetail; compact: boolean }) {
  const replies = detail.replies ?? []
  if (replies.length) {
    // 回复里也包含复查结果。结论统一取处理记录，保留下发前的记录，避免重复展示。
    const items: TimelineItem[] = [
      ...detail.records.map((record) => ({
        time: record.handledAt,
        title: (
          <>
            <strong>{record.passed ? "复查通过" : "退回整改"}</strong>
            <span className="ml-2 text-muted-foreground">{record.handledByName}</span>
          </>
        ),
        detail: <span className="whitespace-pre-wrap ly-body text-foreground">{record.conclusion}</span>,
        tone: record.passed ? "green" as const : "red" as const,
      })),
      ...replies.map((reply, index) => ({
        time: reply.at,
        title: (
          <>
            <strong>第 {replies.length - index} 次回复</strong>
            <span className="ml-2 text-muted-foreground">{reply.author}</span>
          </>
        ),
        detail: <span className="whitespace-pre-wrap ly-body text-foreground">{reply.content}</span>,
        tone: "blue" as const,
      })),
    ].sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
      .map((item) => ({ ...item, time: formatEventDateTime(item.time) }))
    return (
      <Section title="整改与复查" meta={`${replies.length} 次回复`}>
        {compact ? (
          <ol className="divide-y">
            {items.map((item, index) => (
              <li className="space-y-1 py-2" key={index}>
                <time className="ly-footnote text-muted-foreground">{item.time}</time>
                <p className="ly-body">{item.title}</p>
                <p>{item.detail}</p>
              </li>
            ))}
          </ol>
        ) : (
          <Timeline items={items} />
        )}
      </Section>
    )
  }

  if (!detail.records.length) return null
  return (
    <Section title="处理记录" flush>
      <List className="cspms-data" label="处理记录" columns="minmax(0, 1fr) 76px">
        <ListHead columns={[{ key: "review", label: "复查结论" }, { key: "passed", label: "是否通过" }]} />
        {detail.records.map((record) => (
          <ListRow key={record.id}>
            <div role="cell" className="min-w-0 px-2 py-1">
              <p className="whitespace-pre-wrap">{record.conclusion}</p>
              <p className="ly-footnote text-muted-foreground">{record.handledByName} · {formatEventDateTime(record.handledAt)}</p>
            </div>
            <div role="cell" className="px-2 py-1">
              <StatusTag status={record.passed ? "是" : "否"} tone={record.passed ? "emerald" : "rose"} />
            </div>
          </ListRow>
        ))}
      </List>
    </Section>
  )
}

interface EventDetailDialogProps {
  readonly permissions: ReadonlySet<string>
  readonly projectId: string
  readonly canManage: boolean
  readonly api: EventsApi
  readonly eventId: string | null
  readonly onOpenChange: (open: boolean) => void
  readonly onSaved: (event: ProjectEventItem) => void
}

function EventDetailDialog({
  permissions,
  projectId,
  canManage,
  api,
  eventId,
  onOpenChange,
  onSaved,
}: EventDetailDialogProps) {
  const [detail, setDetail] = useState<ProjectEventDetail | null>(null)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [conclusion, setConclusion] = useState("")
  const [passed, setPassed] = useState<boolean | undefined>()
  const [formError, setFormError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [onSite, setOnSite] = useState(false)
  const [compact, setCompact] = useState(false)

  useEffect(() => {
    if (eventId === null || !window.matchMedia) return
    const viewport = window.matchMedia("(max-width: 480px)")
    const updateLayout = () => setCompact(viewport.matches)
    updateLayout()
    viewport.addEventListener("change", updateLayout)
    return () => viewport.removeEventListener("change", updateLayout)
  }, [eventId])

  useEffect(() => {
    if (eventId === null) {
      setDetail(null)
      setConclusion("")
      setPassed(undefined)
      setFormError(undefined)
      setDeleteTarget(null)
      setUploading(false)
      setDeleting(false)
      return
    }
    let cancelled = false
    setLoadState("loading")
    setLoadError(undefined)
    void api.get(projectId, eventId).then((result) => {
      if (cancelled) return
      if (!result.ok) {
        setLoadState("error")
        setLoadError(errorMessage(result.error))
        return
      }
      setDetail(result.data)
      setOnSite(Boolean(result.data.draftConclusion))
      setConclusion(result.data.draftConclusion ?? "")
      setPassed(undefined)
      setLoadState("ready")
    })
    return () => {
      cancelled = true
    }
  }, [api, eventId, projectId])

  const pendingReply = detail?.replies?.find((reply) => reply.passed === null)
  const requiresReply = detail?.contractor || (detail?.sourceKind === "notice" && detail.hazardPart)
  const reviewChanged = passed !== undefined || conclusion !== (detail?.draftConclusion ?? "")
  const { requestClose, discardDialog } = useFormDismiss({
    open: eventId !== null,
    busy: busy || uploading,
    dirty: reviewChanged,
    onClose: () => onOpenChange(false),
  })
  const chooseMethod = canManage && detail?.sourceKind === "notice" && detail.status !== 1
    && !requiresReply && detail.recipients !== undefined
  const showReview = loadState === "ready" && canManage && detail !== null && detail.status !== 1
    && (!requiresReply || !!pendingReply) && (!chooseMethod || onSite)
  const canEdit = showReview && !busy
  const replyLimitReached = (detail?.replyFiles.length ?? 0) >= ATTACHMENT_LIMITS.reply_file
  const imageLimitReached = (detail?.images.length ?? 0) >= ATTACHMENT_LIMITS.image

  const uploadFiles = async (kind: EventAttachmentKind, files: File[]) => {
    if (detail === null || !canEdit || uploading) return
    if (files.length === 0) return
    setUploading(true)
    setFormError(undefined)
    let next = detail
    try {
      for (const file of files) {
        const result = await api.uploadAttachment(projectId, detail.id, kind, file)
        if (!result.ok) {
          setFormError(errorMessage(result.error))
          break
        }
        next = attachToDetail(next, result.data)
        setDetail(next)
      }
      if (next !== detail) onSaved(next)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "上传失败，请稍后再试")
    } finally {
      setUploading(false)
    }
  }

  const downloadAttachment = async (attachmentId: string, fileName: string) => {
    if (detail === null) return
    setFormError(undefined)
    try {
      const result = await api.downloadAttachment(projectId, detail.id, attachmentId)
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return
      }
      saveBlob(result.blob, fileName)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "下载失败，请稍后再试")
    }
  }

  const confirmDelete = async () => {
    if (detail === null || deleteTarget === null || deleting) return
    setDeleting(true)
    setFormError(undefined)
    try {
      const result = await api.deleteAttachment(projectId, detail.id, deleteTarget.id)
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return
      }
      const next: ProjectEventDetail =
        deleteTarget.kind === "reply_file"
          ? {
              ...detail,
              replyFiles: detail.replyFiles.filter((item) => item.id !== deleteTarget.id),
            }
          : { ...detail, images: detail.images.filter((item) => item.id !== deleteTarget.id) }
      setDetail(next)
      onSaved(next)
      setDeleteTarget(null)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "删除失败，请稍后再试")
    } finally {
      setDeleting(false)
    }
  }

  const submit = async (draft: boolean) => {
    if (detail === null || !canEdit || uploading) return
    const trimmed = conclusion.trim()
    if (!draft) {
      if (trimmed.length === 0) {
        document.getElementById("event-conclusion")?.focus()
        setFormError("请填写复查结论")
        return
      }
      if (passed === undefined) {
        document.getElementById("event-passed-yes")?.focus()
        setFormError("请选择处理是否通过")
        return
      }
    }
    setBusy(true)
    setFormError(undefined)
    try {
      const result = await api.handle(projectId, detail.id, {
        conclusion: trimmed,
        ...(pendingReply ? { replyId: pendingReply.id } : {}),
        ...(draft || passed === undefined ? {} : { passed }),
        draft,
      })
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return
      }
      onSaved({
        ...detail,
        status: result.data.status,
        draftConclusion: draft ? (trimmed.length === 0 ? null : trimmed) : null,
        completedAt: null,
      })
      onOpenChange(false)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "操作失败，请稍后再试")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Dialog open={eventId !== null} onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent kind="detail" showCloseButton={!showReview && !busy && !uploading}>
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>事件详情</DialogTitle>
              {detail && <StatusTag status={responsibility(detail).stage} tone={detail.status === 1 ? "emerald" : "sky"} />}
              {detail?.status === 2 && <StatusTag status="未通过" tone="rose" />}
              {detail?.overdue && <StatusTag status="已逾期" tone="rose" />}
            </div>
          </DialogHeader>
          {loadState === "loading" ? (
            <p role="status" className="py-8 text-center ly-body text-muted-foreground">正在加载…</p>
          ) : null}
          {loadState === "error" ? (
            <p role="alert" className="py-8 text-center ly-body text-destructive">{loadError}</p>
          ) : null}
          {detail !== null && loadState === "ready" ? (
            <div className="space-y-3 [overflow-wrap:anywhere]">
              <EventSummary detail={detail} projectId={projectId} permissions={permissions} />
              {chooseMethod && (
                <fieldset disabled={busy || uploading} className="flex min-w-0 flex-wrap items-center gap-2 px-1">
                  <span className="ly-footnote text-muted-foreground">处理方式</span>
                  <Segmented label="处理方式" value={onSite ? "site" : "send"}
                    items={[{ label: "下发施工单位", value: "send" }, { label: "现场直接复查", value: "site" }]}
                    onChange={value => setOnSite(value === "site")} />
                </fieldset>
              )}
              {detail.sourceKind === "notice" && !detail.contractor && canManage && detail.status !== 1 && (
                <div hidden={chooseMethod && onSite}>
                  <NoticeAssignment
                    key={detail.id}
                    projectId={projectId}
                    detail={detail}
                    busy={busy}
                    setBusy={setBusy}
                    reviewChanged={reviewChanged}
                    onAssigned={() => {
                      onSaved(detail)
                      onOpenChange(false)
                    }}
                  />
                </div>
              )}
              {detail.status !== 1 && detail.contractor && !pendingReply && (
                <p className="px-1 ly-footnote text-muted-foreground">
                  {detail.contractor}提交整改回复后，由{detail.supervisor || "项目监理组"}复查。
                </p>
              )}
              <EventHistory detail={detail} compact={compact} />

              {showReview && (
                <Section
                  title={detail.sourceKind === "notice" && !detail.contractor ? "现场直接复查" : "本次复查"}
                  actions={
                    <label className="flex flex-wrap items-center justify-end gap-1 ly-footnote text-muted-foreground">
                      上传人员:
                      <input id="event-handler" className="field-sizing-content max-w-44 text-foreground" title={detail.currentUserName} readOnly value={detail.currentUserName} />
                    </label>
                  }
                >
                  {detail.sourceKind === "notice" && !detail.contractor && (
                    <p className="mb-2 ly-footnote text-muted-foreground">仅限已在现场核实的事项。需要施工单位回复时，请先下发整改。</p>
                  )}
                  <fieldset className="cspms-fields min-w-0" disabled={busy}>
                    <div className="space-y-1">
                      <Label data-required htmlFor="event-conclusion">复查结论:</Label>
                      <Textarea
                        id="event-conclusion"
                        placeholder="填写现场核查情况及处理意见"
                        aria-required
                        value={conclusion}
                        maxLength={2000}
                        aria-invalid={formError === "请填写复查结论"}
                        onChange={(event) => {
                          setConclusion(event.target.value)
                          setFormError(undefined)
                        }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <Label data-required>处理是否通过:</Label>
                      <RadioGroup
                        aria-label="处理是否通过"
                        aria-invalid={formError === "请选择处理是否通过"}
                        aria-required
                        className="ly-seg choice-segments"
                        value={passed === undefined ? "" : passed ? "yes" : "no"}
                        onValueChange={(value) => {
                          setPassed(value === "yes")
                          setFormError(undefined)
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <RadioGroupItem id="event-passed-yes" value="yes" />
                          <Label htmlFor="event-passed-yes" className="font-normal">是</Label>
                        </div>
                        <div className="flex items-center gap-2">
                          <RadioGroupItem id="event-passed-no" value="no" />
                          <Label htmlFor="event-passed-no" className="font-normal">否</Label>
                        </div>
                      </RadioGroup>
                      {passed !== undefined && (
                        <span className="ly-footnote text-muted-foreground">
                          {passed ? "保存后办结此事件" : pendingReply ? "保存后退回施工单位重新整改" : "保存后继续跟进，事件保持未闭环"}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                      <Button type="button" size="sm" variant="outline" disabled={uploading || replyLimitReached}
                        onClick={() => document.getElementById("event-reply-file")?.click()}>
                        <Paperclip aria-hidden="true" />回复文件 {detail.replyFiles.length} / {ATTACHMENT_LIMITS.reply_file}
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={uploading || imageLimitReached}
                        onClick={() => document.getElementById("event-reply-images")?.click()}>
                        <ImagePlus aria-hidden="true" />上传图片 {detail.images.length} / {ATTACHMENT_LIMITS.image}
                      </Button>
                      {uploading && <span role="status" className="ly-footnote text-muted-foreground">正在上传…</span>}
                    </div>
                  </fieldset>
                </Section>
              )}
              <Input
                id="event-reply-file"
                aria-label="上传回复文件:"
                type="file"
                hidden
                multiple
                accept=".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg"
                disabled={!canEdit || uploading || replyLimitReached}
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? [])
                  event.currentTarget.value = ""
                  void uploadFiles("reply_file", files)
                }}
              />
              <Input
                id="event-reply-images"
                aria-label="上传图片:"
                type="file"
                hidden
                multiple
                accept=".jpg,.jpeg,.png"
                disabled={!canEdit || uploading || imageLimitReached}
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? [])
                  event.currentTarget.value = ""
                  void uploadFiles("image", files)
                }}
              />
              {formError && <p role="alert" className="ly-body text-destructive">{formError}</p>}
              {!showReview && detail.draftConclusion && (
                <Section title="暂存的复查结论">
                  <p className="whitespace-pre-wrap ly-body">{detail.draftConclusion}</p>
                </Section>
              )}
              {(detail.replyFiles.length > 0 || detail.images.length > 0) && (
                <Section title="已上传附件">
                  {detail.replyFiles.length > 0 && (
                    <ul className="space-y-1">
                      {detail.replyFiles.map((file) => (
                        <li key={file.id} className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 break-all">{file.fileName}</span>
                          <AttachmentActions id={file.id} fileName={file.fileName}
                            load={(id) => api.previewAttachment(projectId, detail.id, id)}>
                            {canEdit && <OfficeEditButton compact path={"/projects/" + projectId + "/office/event"}
                              eventId={detail.id} fileId={file.id} name={file.fileName} onSaved={updated => {
                                const next = { ...detail, replyFiles: detail.replyFiles.map(item =>
                                  item.id === file.id ? { ...item, ...updated } : item) }
                                setDetail(next)
                                onSaved(next)
                              }} />}
                            <Button type="button" size="xs" variant="outline" aria-label={`下载 ${file.fileName}`}
                              onClick={() => void downloadAttachment(file.id, file.fileName)}>
                              <Download className="size-3.5" aria-hidden="true" />
                              下载
                            </Button>
                            {canEdit ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-auto p-0 ly-footnote text-destructive"
                                aria-label={`删除回复文件 ${file.fileName}`}
                                onClick={() =>
                                  setDeleteTarget({ id: file.id, fileName: file.fileName, kind: "reply_file" })
                                }
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                                删除
                              </Button>
                            ) : null}
                          </AttachmentActions>
                        </li>
                      ))}
                    </ul>
                  )}
                  {detail.images.length > 0 && (
                    <div className="flex flex-wrap gap-3">
                      {detail.images.map((image) => (
                        <EventImageCard
                          key={image.id}
                          projectId={projectId}
                          eventId={detail.id}
                          image={image}
                          api={api}
                          canDelete={canEdit}
                          onRequestDelete={setDeleteTarget}
                        />
                      ))}
                    </div>
                  )}
                </Section>
              )}
            </div>
          ) : null}
          {showReview && (
            <DialogFooter>
              <Button variant="outline" disabled={busy || uploading} onClick={requestClose}>取消</Button>
              <Button variant="outline" disabled={!canEdit || uploading} onClick={() => void submit(true)}>暂存</Button>
              <Button disabled={!canEdit || uploading} onClick={() => void submit(false)}>保存</Button>
            </DialogFooter>
          )}
          {discardDialog}
        </DialogContent>
      </Dialog>
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>删除附件</DialogTitle>
            <DialogDescription>
              确定删除「{deleteTarget?.fileName ?? ""}」？删除后不可恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>取消</Button>
            <Button
              variant="default"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export interface EventsPageProps {
  readonly projectId: string
  /** 当前项目有效权限点；类别勾选框与处理按钮按权限点显隐/禁用，服务端仍独立校验。 */
  readonly permissions: ReadonlySet<string>
  readonly api?: EventsApi
}

export function EventsPage({ projectId, permissions, api: injectedApi }: EventsPageProps) {
  const api = useMemo(() => injectedApi ?? createEventsApi(), [injectedApi])
  const canManage = permissions.has("project.event.manage")

  const compact = useCompactDetail(true)
  const [applied, setApplied] = useState(eventFiltersFromUrl)
  const filters = [...FILTER_OPTIONS]
  if (applied.filter === "direct") filters.push({ value: "direct", label: "待直接处理" })
  const [dateInput, setDateInput] = useState(applied.date)
  const [page, setPage] = useState(1)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [rows, setRows] = useState<ProjectEventItem[]>([])
  const [total, setTotal] = useState(0)
  const [actionError, setActionError] = useState<string | undefined>()
  const [reloadKey, setReloadKey] = useState(0)
  const [typeBusyId, setTypeBusyId] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(() => new URLSearchParams(window.location.search).get("event"))

  // 同一页面切换待办不会重新挂载。站内跳转与浏览器前进、后退都从地址恢复筛选。
  useEffect(() => {
    const pathname = window.location.pathname
    function syncLocation() {
      if (window.location.pathname !== pathname) return
      const filters = eventFiltersFromUrl()
      setApplied(filters)
      setDateInput(filters.date)
      setPage(1)
      setActionError(undefined)
      setDetailId(new URLSearchParams(window.location.search).get("event"))
    }
    window.addEventListener(NAVIGATE_EVENT, syncLocation)
    window.addEventListener("popstate", syncLocation)
    return () => {
      window.removeEventListener(NAVIGATE_EVENT, syncLocation)
      window.removeEventListener("popstate", syncLocation)
    }
  }, [])

  const refreshTasks = useProjectTaskRefresh()
  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
    refreshTasks?.()
  }, [refreshTasks])

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    setLoadError(undefined)
    void api
      .list(projectId, {
        ...(applied.date.length === 0 ? {} : { date: applied.date }),
        filter: applied.filter,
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
        setRows([...result.data.items])
        setTotal(result.data.total)
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, applied, page, projectId, reloadKey])

  const applyFilters = (filter: ProjectEventFilter, date: string) => {
    const params = new URLSearchParams({ filter })
    if (date) params.set("date", date)
    const target = window.location.pathname + "?" + params
    navigateTo(target, { replace: target === window.location.pathname + window.location.search })
  }

  const changeFilter = (value: string) => {
    const selected = filters.find(option => option.value === value)
    if (selected) applyFilters(selected.value, dateInput.trim())
  }

  const reset = () => applyFilters("all", "")

  const changeType = async (row: ProjectEventItem, patch: Partial<{ isQuality: boolean; isSafety: boolean }>) => {
    if (!canManage || typeBusyId !== null) return
    setTypeBusyId(row.id)
    setActionError(undefined)
    try {
      const result = await api.updateType(projectId, row.id, {
        isQuality: patch.isQuality ?? row.isQuality,
        isSafety: patch.isSafety ?? row.isSafety,
      })
      if (!result.ok) {
        setActionError(errorMessage(result.error))
        return
      }
      setRows((previous) => previous.map((item) => (item.id === row.id ? result.data : item)))
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "修改类别失败")
    } finally {
      setTypeBusyId(null)
    }
  }

  const applySaved = (event: ProjectEventItem) => {
    setRows((previous) => previous.map((item) => (item.id === event.id ? event : item)))
    reload()
  }

  const downloadReplyFile = useCallback(
    async (eventId: string, attachmentId: string, fileName: string) => {
      setActionError(undefined)
      try {
        const result = await api.downloadAttachment(projectId, eventId, attachmentId)
        if (!result.ok) {
          setActionError(errorMessage(result.error))
          return
        }
        saveBlob(result.blob, fileName)
      } catch (error) {
        setActionError(error instanceof Error ? error.message : "下载失败，请稍后再试")
      }
    },
    [api, projectId],
  )

  const columns = useMemo<ListColumn<ProjectEventItem>[]>(
    () => [
      {
        id: "name",
        header: "事件名称",
        className: "w-44",
        render: (row) => (
          <div className="space-y-1">
            <span className="line-clamp-2 font-medium" title={row.name}>{row.name}</span>
            {row.originator && <p className="ly-footnote text-muted-foreground">发起人 {row.originator}</p>}
            {row.approvedBy && <p className="ly-footnote text-muted-foreground">审批人 {row.approvedBy}</p>}
          </div>
        ),
      },
      {
        id: "stage",
        header: "当前环节与责任人",
        className: "w-40",
        render: (row) => {
          const { stage, owner } = responsibility(row)
          const deadline = eventDeadline(row)
          return (
            <div className="space-y-1 wrap-anywhere">
              <p className="font-medium">{stage}</p>
              <p className="ly-body">{owner}</p>
              {row.contractor && row.awaitingReview && <p className="ly-footnote text-muted-foreground">整改单位 {row.contractor}</p>}
              {row.status !== 1 && deadline && (
                <p className="ly-footnote ly-num">{deadline} 截止</p>
              )}
            </div>
          )
        },
      },
      {
        id: "status",
        header: "处理是否通过",
        className: "w-22",
        render: (row) => (
          <div className="space-y-1">
            <StatusTag status={statusLabel(row.status)} tone={STATUS_META[row.status].tone} />
            {row.overdue && <p className="ly-footnote font-semibold text-destructive">已逾期</p>}
          </div>
        ),
      },
      {
        id: "content",
        header: "事件内容",
        className: "w-30",
        render: (row) => <span className="line-clamp-2" title={row.content ?? undefined}>{row.content ?? "—"}</span>,
      },
      {
        id: "category",
        header: canManage ? "类别（更改即保存）" : "类别",
        className: "min-w-40",
        render: (row) => (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="事件分类">
            <span className="inline-flex items-center gap-1">
              <Checkbox
                id={`event-quality-${row.id}`}
                aria-label={`${row.name} 质量`}
                checked={row.isQuality}
                disabled={!canManage || typeBusyId !== null}
                onCheckedChange={(checked) => void changeType(row, { isQuality: checked === true })}
              />
              <Label htmlFor={`event-quality-${row.id}`} className="font-normal">质量</Label>
            </span>
            <span className="flex items-center gap-1">
              <Checkbox
                id={`event-safety-${row.id}`}
                aria-label={`${row.name} 安全`}
                checked={row.isSafety}
                disabled={!canManage || typeBusyId !== null}
                onCheckedChange={(checked) => void changeType(row, { isSafety: checked === true })}
              />
              <Label htmlFor={`event-safety-${row.id}`} className="font-normal">安全</Label>
            </span>
            {typeBusyId === row.id && <span role="status" className="ly-footnote text-muted-foreground">保存中…</span>}
          </div>
        ),
      },
      {
        id: "sourceFile",
        header: "原文件",
        className: "w-16",
        render: (row) => (
          row.source.kind === "record" ? (
            <span className="ly-footnote text-muted-foreground">—</span>
          ) : (
            <NoticeContactFormPreview
              kind={row.source.kind}
              value={row.source}
              projectName={row.projectName}
            />
          )
        ),
      },
      {
        id: "replyFile",
        header: "回复文件",
        className: "w-36",
        render: (row) =>
          row.replyFiles.length === 0 ? (
            <span className="ly-footnote text-muted-foreground">—</span>
          ) : (
            <ul className="space-y-1">
              {row.replyFiles.map((file) => (
                <li key={file.id} className="flex flex-wrap items-center gap-1">
                  <span className="line-clamp-2 min-w-0 flex-1 break-all" title={file.fileName}>{file.fileName}</span>
                  <AttachmentActions id={file.id} fileName={file.fileName}
                    load={(id) => api.previewAttachment(projectId, row.id, id)}>
                    {canManage && row.status !== 1 && isOfficeFileName(file.fileName) && <OfficeEditButton compact path={"/projects/" + projectId + "/office/event"}
                      eventId={row.id} fileId={file.id} name={file.fileName} onSaved={reload} />}
                    <Button type="button" size="xs" variant="outline" aria-label={`下载 ${file.fileName}`}
                      onClick={() => void downloadReplyFile(row.id, file.id, file.fileName)}>
                      <Download className="size-3.5" aria-hidden="true" />
                      下载
                    </Button>
                  </AttachmentActions>
                </li>
              ))}
            </ul>
          ),
      },
      {
        id: "actions",
        header: "操作",
        className: "w-16",
        render: (row) => (
          <Button size="xs" variant="outline" onClick={() => setDetailId(row.id)}>
            <Eye className="size-3.5" aria-hidden="true" />
            查看
          </Button>
        ),
      },
    ],
    [canManage, typeBusyId, downloadReplyFile, api, projectId, reload],
  )


  return (
    <div className="cspms-page w-full space-y-4">
      <h2 className="sr-only">事件提醒</h2>

      <form className="min-w-0" onSubmit={(event) => {
        event.preventDefault()
        applyFilters(applied.filter, dateInput.trim())
      }}>
        <Toolbar className="page-toolbar"
          lead={
            <div className="max-w-full overflow-x-auto">
              {compact ? (
                <OptionSelect aria-label="筛选类型" value={applied.filter} options={filters} onValueChange={changeFilter} />
              ) : (
                <Segmented label="筛选类型" value={applied.filter} items={filters} onChange={changeFilter} />
              )}
            </div>
          }
          actions={<>
            <FilterActions onReset={reset} />
            <PageHelp>审批通过后，原发起人负责跟进，离岗或失去处理权限时由总监接手。通知单可下发施工单位，回复后由监理复查。未通过须重新整改，已通过即办结。有权限的监理人员可代办。</PageHelp>
            {actionError !== undefined ? (
              <p role="alert" className="ml-auto ly-footnote text-destructive">{actionError}</p>
            ) : null}
          </>}
        >
          <div className="space-y-1">
            <Label htmlFor="event-date">查询时间：</Label>
            <DateInput
              id="event-date"
              className="w-44"
              value={dateInput}
              onValueChange={setDateInput}
            />
          </div>
        </Toolbar>
      </form>

      <ListPage
        primaryColumn="name"
        appliedFilters={{
          onClear: reset,
          items: [
            {
              label: "日期",
              value: applied.date,
              remove: () => applyFilters(applied.filter, ""),
            },
          ],
        }}
        loadState={loadState}
        columns={columns}
        rows={rows}
        onRowOpen={(row) => {
          setDetailId(row.id)
        }}
        pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无事件提醒"
        emptyDescription="通知单/联系单或相关每日记录审批通过后会在这里生成事件。"
      />

      <EventDetailDialog
        projectId={projectId}
        permissions={permissions}
        canManage={canManage}
        api={api}
        eventId={detailId}
        onOpenChange={(open) => {
          if (open) return
          setDetailId(null)
          const url = new URL(window.location.href)
          if (url.searchParams.has("event")) {
            url.searchParams.delete("event")
            window.history.replaceState(window.history.state, "", url)
          }
        }}
        onSaved={applySaved}
      />
    </div>
  )
}