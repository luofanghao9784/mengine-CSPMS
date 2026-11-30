import { useCallback, useEffect, useMemo, useState } from "react"
import { Download, Eye, Trash2 } from "lucide-react"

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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import type { Tone } from "@/lib/status-tones"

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
        aria-label={`查看大图 ${image.fileName}`}
        disabled={url === undefined}
        onClick={() => setOpen(true)}
      >
        {url === undefined ? (
          <span className="flex size-full items-center justify-center bg-muted text-xs text-muted-foreground">
            {loadError ?? "加载中…"}
          </span>
        ) : (
          <img src={url} alt={image.fileName} className="size-full object-cover" />
        )}
      </button>
      <figcaption className="truncate text-xs text-muted-foreground" title={image.fileName}>
        {image.fileName}
      </figcaption>
      <p className="text-xs text-muted-foreground">{formatFileSize(image.sizeBytes)}</p>
      {canDelete ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto p-0 text-xs text-destructive"
          onClick={() => onRequestDelete({ id: image.id, fileName: image.fileName, kind: "image" })}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          删除
        </Button>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{image.fileName}</DialogTitle>
            <DialogDescription>图片预览</DialogDescription>
          </DialogHeader>
          {url === undefined ? null : (
            <img src={url} alt={image.fileName} className="max-h-[70vh] w-full object-contain" />
          )}
        </DialogContent>
      </Dialog>
    </figure>
  )
}

const FILTER_OPTIONS: readonly { readonly value: ProjectEventFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "pending", label: "未处理" },
  { value: "handled", label: "已处理" },
]

const STATUS_META: Readonly<Record<ProjectEventStatus, { label: string; tone: Tone }>> = {
  0: { label: "未处理", tone: "amber" },
  1: { label: "已完成", tone: "emerald" },
  2: { label: "未通过", tone: "rose" },
}

function statusLabel(status: ProjectEventStatus): string {
  return STATUS_META[status].label
}

/** 页面统一按北京时间展示，避免运行环境本地时区影响。 */
export function formatEventDateTime(value: string | null): string {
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

interface EventDetailDialogProps {
  readonly projectId: string
  readonly canManage: boolean
  readonly api: EventsApi
  readonly eventId: string | null
  readonly onOpenChange: (open: boolean) => void
  readonly onSaved: (event: ProjectEventItem) => void
}

function EventDetailDialog({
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
      setConclusion(result.data.draftConclusion ?? "")
      setPassed(undefined)
      setLoadState("ready")
    })
    return () => {
      cancelled = true
    }
  }, [api, eventId, projectId])

  const canEdit = canManage && detail !== null && detail.status !== 1 && !busy
  const replyLimitReached = (detail?.replyFiles.length ?? 0) >= ATTACHMENT_LIMITS.reply_file
  const imageLimitReached = (detail?.images.length ?? 0) >= ATTACHMENT_LIMITS.image

  const uploadFiles = async (kind: EventAttachmentKind, fileList: FileList | null) => {
    if (detail === null || !canEdit || uploading) return
    const files = Array.from(fileList ?? [])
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
    if (detail === null || busy || !canManage) return
    const trimmed = conclusion.trim()
    if (!draft) {
      if (trimmed.length === 0) {
        setFormError("请填写复查结论")
        return
      }
      if (passed === undefined) {
        setFormError("请选择处理是否通过")
        return
      }
    }
    setBusy(true)
    setFormError(undefined)
    try {
      const result = await api.handle(projectId, detail.id, {
        conclusion: trimmed,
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
      <Dialog open={eventId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>事件详情</DialogTitle>
          <DialogDescription>查看事件与处理记录；复查结论与处理是否通过按立达口径填写。</DialogDescription>
        </DialogHeader>
        {loadState === "loading" ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">正在加载…</p>
        ) : null}
        {loadState === "error" ? (
          <p role="alert" className="py-8 text-center text-sm text-destructive">{loadError}</p>
        ) : null}
        {detail !== null ? (
          <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">事件名称:</dt>
                <dd>{detail.name}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">事件内容:</dt>
                <dd className="whitespace-pre-wrap">{detail.content ?? "—"}</dd>
              </div>
              <div className="flex items-center gap-2">
                <dt className="text-xs text-muted-foreground">原文件:</dt>
                <dd>
                  {detail.source.kind === "record" ? (
                    <span className="text-xs text-muted-foreground">—</span>
                  ) : (
                    <NoticeContactFormPreview
                      kind={detail.source.kind}
                      value={detail.source}
                      projectName={detail.projectName}
                    />
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">提交时间:</dt>
                <dd>{formatEventDateTime(detail.submittedAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">处理时间:</dt>
                <dd>{formatEventDateTime(detail.dueAt)}</dd>
              </div>
            </dl>

            <section aria-label="处理记录" className="space-y-2">
              <h3 className="text-sm font-medium">处理记录</h3>
              {detail.records.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无处理记录</p>
              ) : (
                <table className="w-full text-left text-sm ring-1 ring-foreground/10">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">时间</th>
                      <th className="px-2 py-1.5 font-medium">结论</th>
                      <th className="px-2 py-1.5 font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.records.map((record) => (
                      <tr key={record.id} className="border-t">
                        <td className="whitespace-nowrap px-2 py-1.5">{formatEventDateTime(record.handledAt)}</td>
                        <td className="px-2 py-1.5">{record.conclusion}</td>
                        <td className="px-2 py-1.5">{record.passed ? "是" : "否"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <fieldset disabled={!canEdit} className="space-y-3 rounded-lg border p-3">
              <legend className="text-sm font-medium">处理</legend>
              <div className="space-y-1.5">
                <Label htmlFor="event-handler">上传人员:</Label>
                <Input id="event-handler" value={detail.currentUserName} readOnly />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="event-reply-file">上传回复文件:</Label>
                <Input
                  id="event-reply-file"
                  type="file"
                  multiple
                  accept=".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg"
                  disabled={!canEdit || uploading || replyLimitReached}
                  aria-describedby="event-reply-file-hint"
                  onChange={(event) => {
                    const files = event.target.files
                    event.target.value = ""
                    void uploadFiles("reply_file", files)
                  }}
                />
                <p id="event-reply-file-hint" className="text-xs text-muted-foreground">
                  {replyLimitReached
                    ? "最多 3 个"
                    : `已上传 ${detail.replyFiles.length} / 3 个`}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="event-reply-images">上传图片:</Label>
                <Input
                  id="event-reply-images"
                  type="file"
                  multiple
                  accept=".jpg,.jpeg,.png"
                  disabled={!canEdit || uploading || imageLimitReached}
                  aria-describedby="event-reply-images-hint"
                  onChange={(event) => {
                    const files = event.target.files
                    event.target.value = ""
                    void uploadFiles("image", files)
                  }}
                />
                <p id="event-reply-images-hint" className="text-xs text-muted-foreground">
                  {imageLimitReached ? "最多 9 张" : `已上传 ${detail.images.length} / 9 张`}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="event-conclusion">复查结论:</Label>
                <Textarea
                  id="event-conclusion"
                  value={conclusion}
                  maxLength={2000}
                  aria-invalid={formError !== undefined}
                  onChange={(event) => {
                    setConclusion(event.target.value)
                    setFormError(undefined)
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <span className="text-sm font-medium">处理是否通过:</span>
                <RadioGroup
                  aria-label="处理是否通过"
                  className="flex gap-4"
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
              </div>
              {formError !== undefined ? (
                <p role="alert" className="text-xs text-destructive">{formError}</p>
              ) : null}
            </fieldset>

            <section aria-label="已上传附件" className="space-y-3 rounded-lg border p-3">
              <h3 className="text-sm font-medium">已上传附件</h3>
              <div className="space-y-1.5">
                <span className="text-xs text-muted-foreground">回复文件</span>
                {detail.replyFiles.length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无回复文件</p>
                ) : (
                  <ul className="space-y-1">
                    {detail.replyFiles.map((file) => (
                      <li key={file.id} className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="link"
                          className="h-auto justify-start p-0"
                          onClick={() => void downloadAttachment(file.id, file.fileName)}
                        >
                          <Download className="size-3.5" aria-hidden="true" />
                          {file.fileName}
                        </Button>
                        {canEdit ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-auto p-0 text-xs text-destructive"
                            aria-label={`删除回复文件 ${file.fileName}`}
                            onClick={() =>
                              setDeleteTarget({ id: file.id, fileName: file.fileName, kind: "reply_file" })
                            }
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            删除
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="space-y-1.5">
                <span className="text-xs text-muted-foreground">图片</span>
                {detail.images.length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无图片</p>
                ) : (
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
              </div>
            </section>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
          {canManage && detail !== null ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => void submit(true)}>暂存</Button>
              <Button disabled={busy} onClick={() => void submit(false)}>保存</Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除附件</DialogTitle>
            <DialogDescription>
              确定删除「{deleteTarget?.fileName ?? ""}」？删除后不可恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>取消</Button>
            <Button
              variant="destructive"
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

  const [dateInput, setDateInput] = useState("")
  const [filterInput, setFilterInput] = useState<ProjectEventFilter>("all")
  const [applied, setApplied] = useState<{ date: string; filter: ProjectEventFilter }>({
    date: "",
    filter: "all",
  })
  const [page, setPage] = useState(1)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [rows, setRows] = useState<ProjectEventItem[]>([])
  const [total, setTotal] = useState(0)
  const [actionError, setActionError] = useState<string | undefined>()
  const [reloadKey, setReloadKey] = useState(0)
  const [typeBusyId, setTypeBusyId] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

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
        setRows([...result.data.items])
        setTotal(result.data.total)
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, applied, page, projectId, reloadKey])

  const query = () => {
    setApplied({ date: dateInput.trim(), filter: filterInput })
    setPage(1)
    setActionError(undefined)
  }

  const reset = () => {
    setDateInput("")
    setFilterInput("all")
    setApplied({ date: "", filter: "all" })
    setPage(1)
    setActionError(undefined)
  }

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
      { id: "name", header: "事件名称", className: "min-w-[150px]", render: (row) => row.name },
      {
        id: "category",
        header: "类别",
        className: "w-36",
        render: (row) => (
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5">
              <Checkbox
                id={`event-quality-${row.id}`}
                aria-label={`${row.name} 质量`}
                checked={row.isQuality}
                disabled={!canManage || typeBusyId === row.id}
                onCheckedChange={(checked) => void changeType(row, { isQuality: checked === true })}
              />
              <Label htmlFor={`event-quality-${row.id}`} className="font-normal">质量</Label>
            </span>
            <span className="flex items-center gap-1.5">
              <Checkbox
                id={`event-safety-${row.id}`}
                aria-label={`${row.name} 安全`}
                checked={row.isSafety}
                disabled={!canManage || typeBusyId === row.id}
                onCheckedChange={(checked) => void changeType(row, { isSafety: checked === true })}
              />
              <Label htmlFor={`event-safety-${row.id}`} className="font-normal">安全</Label>
            </span>
          </div>
        ),
      },
      {
        id: "content",
        header: "事件内容",
        className: "max-w-[240px]",
        render: (row) => <span className="line-clamp-2">{row.content ?? "—"}</span>,
      },
      {
        id: "sourceFile",
        header: "原文件",
        className: "w-24",
        render: (row) => (
          row.source.kind === "record" ? (
            <span className="text-xs text-muted-foreground">—</span>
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
        className: "w-32",
        render: (row) =>
          row.replyFiles.length === 0 ? (
            <span className="text-xs text-muted-foreground">—</span>
          ) : (
            <ul className="space-y-1">
              {row.replyFiles.map((file) => (
                <li key={file.id}>
                  <Button
                    size="sm"
                    variant="link"
                    className="h-auto justify-start p-0 text-xs"
                    onClick={() => void downloadReplyFile(row.id, file.id, file.fileName)}
                  >
                    <Download className="size-3" aria-hidden="true" />
                    {file.fileName}
                  </Button>
                </li>
              ))}
            </ul>
          ),
      },
      {
        id: "status",
        header: "处理是否通过",
        className: "w-28",
        render: (row) => (
          <StatusTag status={statusLabel(row.status)} tone={STATUS_META[row.status].tone} />
        ),
      },
      {
        id: "actions",
        header: "操作",
        className: "w-20",
        render: (row) => (
          <Button size="sm" variant="ghost" onClick={() => setDetailId(row.id)}>
            <Eye className="size-3.5" aria-hidden="true" />
            查看
          </Button>
        ),
      },
    ],
    [canManage, typeBusyId, downloadReplyFile],
  )

  return (
    <div className="mx-auto max-w-[1200px] space-y-4">
      <div>
        <h2 className="font-heading text-lg font-semibold">事件提醒</h2>
        <p className="text-xs text-muted-foreground">
          通知单/联系单或相关每日记录审批通过后生成事件；类别可在列表勾改，处理后记录复查结论。
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <div className="space-y-1.5">
          <Label htmlFor="event-date">查询时间：</Label>
          <Input
            id="event-date"
            type="date"
            className="w-44"
            value={dateInput}
            onChange={(event) => setDateInput(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="event-filter">筛选类型：</Label>
          <Select
            value={filterInput}
            onValueChange={(value) => {
              if (value === null) return
              setFilterInput(value as ProjectEventFilter)
            }}
          >
            <SelectTrigger id="event-filter" className="w-32">
              <SelectValue>
                {FILTER_OPTIONS.find((option) => option.value === filterInput)?.label ?? "全部"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {FILTER_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-2">
          <Button onClick={query}>查询</Button>
          <Button variant="outline" onClick={reset}>重置</Button>
        </div>
        {actionError !== undefined ? (
          <p role="alert" className="ml-auto text-xs text-destructive">{actionError}</p>
        ) : null}
      </div>

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无事件提醒"
        emptyDescription="通知单/联系单或相关每日记录审批通过后会在这里生成事件。"
      />

      <EventDetailDialog
        projectId={projectId}
        canManage={canManage}
        api={api}
        eventId={detailId}
        onOpenChange={(open) => {
          if (!open) setDetailId(null)
        }}
        onSaved={applySaved}
      />
    </div>
  )
}