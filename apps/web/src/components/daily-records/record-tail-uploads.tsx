import { useId, useRef, useState } from "react"
import { Download, Plus, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"

import { TextField } from "./fields/text-field"
import { NoticeImageWall } from "./record-images"
import { FULL_RECORD_TAIL_CAPABILITY, type RecordTailCapability } from "./catalog"
import type {
  DailyRecordsBlobResult,
  DailyRecordsResult,
  NoticeContactFormImage,
} from "./types"

/** 立达口径：尾部上传文件最多 3 个。 */
export const RECORD_TAIL_FILE_MAX_COUNT = 3
/** 我方口径：尾部图片最多 9 张（立达不限张数）。 */
export const RECORD_TAIL_IMAGE_MAX_COUNT = 9
/** 我方口径：水印内容最多 100 字（立达长度未获取）。 */
export const RECORD_WATERMARK_MAX_LENGTH = 100

/** 尾部已保存或本次暂存的文件 / 图片；`staged` 为 true 表示取消弹窗时要删除。 */
export interface RecordTailAttachmentDraft extends NoticeContactFormImage {
  readonly staged: boolean
}

export interface RecordTailAttachmentsDraft {
  readonly files: readonly RecordTailAttachmentDraft[]
  readonly images: readonly RecordTailAttachmentDraft[]
  readonly watermark: string
}

/** F-65 尾部上传/删除/预览/下载；旧调用方不传时不显示上传按钮与操作。 */
export interface RecordTailAttachmentApi {
  readonly uploadFile?: (file: File) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly uploadImage?: (file: File) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly remove?: (attachmentId: string) => Promise<DailyRecordsResult<null>>
  readonly preview?: (attachmentId: string) => Promise<DailyRecordsBlobResult>
  readonly download?: (attachmentId: string) => Promise<DailyRecordsBlobResult>
}

export function createEmptyRecordTailDraft(): RecordTailAttachmentsDraft {
  return { files: [], images: [], watermark: "" }
}

export function recordTailDraftFromRecord(record: {
  readonly files?: readonly NoticeContactFormImage[]
  readonly images?: readonly NoticeContactFormImage[]
  readonly watermark?: string | null
}): RecordTailAttachmentsDraft {
  return {
    files: (record.files ?? []).map((file) => ({ ...file, staged: false })),
    images: (record.images ?? []).map((image) => ({ ...image, staged: false })),
    watermark: record.watermark ?? "",
  }
}

/** 保存时提交 id 列表；空串水印按未填写交给后端存 NULL。 */
export function recordTailWriteInput(draft: RecordTailAttachmentsDraft): {
  readonly fileIds: readonly string[]
  readonly imageIds: readonly string[]
  readonly watermark: string | null
} {
  return {
    fileIds: draft.files.map((file) => file.id),
    imageIds: draft.images.map((image) => image.id),
    watermark: draft.watermark.trim().length === 0 ? null : draft.watermark.trim(),
  }
}

/** 前端校验与后端一致：水印最多 100 字。 */
export function validateRecordTailDraft(draft: RecordTailAttachmentsDraft): string | null {
  if ([...draft.watermark.trim()].length > RECORD_WATERMARK_MAX_LENGTH) {
    return `水印内容最多 ${RECORD_WATERMARK_MAX_LENGTH} 个字`
  }
  return null
}

function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
}

type PreviewKind = "image" | "pdf"

/** 预览只对 PDF、JPG、PNG 开放；其余文件只能下载。 */
function previewKindOf(fileName: string): PreviewKind | null {
  const index = fileName.lastIndexOf(".")
  if (index <= 0 || index === fileName.length - 1) return null
  const extension = fileName.slice(index + 1).toLowerCase()
  if (extension === "jpg" || extension === "jpeg" || extension === "png") return "image"
  if (extension === "pdf") return "pdf"
  return null
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
}

/** F-71 专用上传复用同一文件行样式（预览 / 下载 / 移除 / 已归档提示）。 */
export function RecordFileItem({
  file,
  editable,
  api,
  onRemove,
}: {
  readonly file: RecordTailAttachmentDraft
  readonly editable: boolean
  readonly api?: RecordTailAttachmentApi
  readonly onRemove?: (file: RecordTailAttachmentDraft) => void
}) {
  const [error, setError] = useState<string | undefined>(undefined)
  const [previewUrl, setPreviewUrl] = useState<string | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const kind = previewKindOf(file.fileName)

  const openPreview = () => {
    const preview = api?.preview
    if (preview === undefined || kind === null) return
    void (async () => {
      try {
        const result = await preview(file.id)
        if (!result.ok) {
          setError(result.error.message)
          return
        }
        setError(undefined)
        setPreviewUrl(URL.createObjectURL(result.blob))
        setOpen(true)
      } catch {
        setError("文件预览失败，请重试")
      }
    })()
  }

  const download = () => {
    const fetchFile = api?.download
    if (fetchFile === undefined) return
    void (async () => {
      try {
        const result = await fetchFile(file.id)
        if (!result.ok) {
          setError(result.error.message)
          return
        }
        setError(undefined)
        saveBlob(result.blob, file.fileName)
      } catch {
        setError("文件下载失败，请重试")
      }
    })()
  }

  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
      {kind !== null && api?.preview !== undefined ? (
        <button
          type="button"
          aria-label={`预览 ${file.fileName}`}
          className="max-w-full truncate text-left transition-colors duration-150 ease-[cubic-bezier(0.2,0.8,0.2,1)] hover:text-primary hover:underline"
          onClick={openPreview}
        >
          {file.fileName}
        </button>
      ) : (
        <span className="max-w-full truncate" title={file.fileName}>
          {file.fileName}
        </span>
      )}
      <span className="text-xs tabular-nums text-muted-foreground">
        {formatFileSize(file.sizeBytes)}
      </span>
      {!editable && file.archiveFolderName ? (
        <span className="w-full text-xs text-muted-foreground">
          已归档：{file.archiveFolderName}
        </span>
      ) : null}
      {api?.download !== undefined ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={`下载 ${file.fileName}`}
          onClick={download}
        >
          <Download className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
      {editable && api?.remove !== undefined && onRemove !== undefined ? (
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-destructive"
          aria-label={`移除 ${file.fileName}`}
          onClick={() => onRemove(file)}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          移除
        </button>
      ) : null}
      {error !== undefined ? (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setPreviewUrl(undefined)
        }}
      >
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{file.fileName}</DialogTitle>
            <DialogDescription>文件预览</DialogDescription>
          </DialogHeader>
          {previewUrl === undefined ? null : kind === "pdf" ? (
            <iframe src={previewUrl} title={file.fileName} className="h-[70vh] w-full" />
          ) : (
            <img src={previewUrl} alt={file.fileName} className="max-h-[70vh] w-full object-contain" />
          )}
        </DialogContent>
      </Dialog>
    </li>
  )
}

function RecordFileUploader({
  files,
  editable,
  api,
  onChange,
}: {
  readonly files: readonly RecordTailAttachmentDraft[]
  readonly editable: boolean
  readonly api?: RecordTailAttachmentApi
  readonly onChange: (files: readonly RecordTailAttachmentDraft[]) => void
}) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const upload = api?.uploadFile
  const remove = api?.remove
  const canUpload = editable && upload !== undefined
  const atLimit = files.length >= RECORD_TAIL_FILE_MAX_COUNT

  const removeFile = (file: RecordTailAttachmentDraft) => {
    const nextFiles = files.filter((item) => item.id !== file.id)
    if (file.staged && remove !== undefined) {
      void (async () => {
        try {
          const result = await remove(file.id)
          if (!result.ok) {
            setError(result.error.message)
            return
          }
          setError(undefined)
          onChange(nextFiles)
        } catch {
          setError("文件删除失败，请重试")
        }
      })()
      return
    }
    setError(undefined)
    onChange(nextFiles)
  }

  const addFiles = async (selected: readonly File[]) => {
    if (upload === undefined) return
    const remaining = RECORD_TAIL_FILE_MAX_COUNT - files.length
    const accepted = selected.slice(0, Math.max(remaining, 0))
    if (selected.length > accepted.length) setError(`最多 ${RECORD_TAIL_FILE_MAX_COUNT} 个`)
    else setError(undefined)
    if (accepted.length === 0) {
      if (inputRef.current !== null) inputRef.current.value = ""
      return
    }
    setUploading(true)
    try {
      const uploaded: RecordTailAttachmentDraft[] = []
      for (const file of accepted) {
        try {
          const result = await upload(file)
          if (!result.ok) {
            setError(result.error.message)
            continue
          }
          uploaded.push({ ...result.data, staged: true })
        } catch {
          setError("文件上传失败，请重试")
        }
      }
      if (uploaded.length > 0) onChange([...files, ...uploaded])
    } finally {
      setUploading(false)
      if (inputRef.current !== null) inputRef.current.value = ""
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {canUpload ? (
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept=".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg"
            multiple
            className="sr-only"
            aria-label="上传文件："
            disabled={uploading || atLimit}
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? [])
              if (selected.length > 0) void addFiles(selected)
            }}
          />
        ) : null}
        <Label htmlFor={canUpload ? inputId : undefined} className="text-sm font-medium">
          上传文件：
        </Label>
        {canUpload ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={uploading || atLimit}
            onClick={() => inputRef.current?.click()}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            上传文件
          </Button>
        ) : null}
        {atLimit ? (
          <p className="text-xs text-muted-foreground">最多 {RECORD_TAIL_FILE_MAX_COUNT} 个</p>
        ) : null}
      </div>
      {files.length > 0 ? (
        <ul className="space-y-1">
          {files.map((file) => (
            <RecordFileItem
              key={file.id}
              file={file}
              editable={editable}
              api={api}
              onRemove={removeFile}
            />
          ))}
        </ul>
      ) : null}
      {uploading ? <p className="text-xs text-muted-foreground">文件上传中…</p> : null}
      {error !== undefined ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export interface RecordTailUploadsSectionProps {
  readonly draft: RecordTailAttachmentsDraft
  readonly onChange: (next: RecordTailAttachmentsDraft) => void
  readonly disabled: boolean
  readonly api?: RecordTailAttachmentApi
  /** F-70 子表单的尾部能力；不传时三项全显示，保持旧调用方行为。 */
  readonly capability?: RecordTailCapability
}

/** 每日记录子表单共用的尾部；按子表单能力显示上传文件 / 上传图片 / 水印内容。 */
export function RecordTailUploadsSection({
  draft,
  onChange,
  disabled,
  api,
  capability = FULL_RECORD_TAIL_CAPABILITY,
}: RecordTailUploadsSectionProps) {
  const watermarkId = useId()
  const [imageError, setImageError] = useState<string | undefined>(undefined)
  const remove = api?.remove

  const showFiles = capability.files
  const showImages = capability.images
  const showWatermark = capability.watermark
  const legend = [
    showFiles ? "上传文件" : null,
    showImages ? "上传图片" : null,
    showWatermark ? "水印内容" : null,
  ]
    .filter((item): item is string => item !== null)
    .join(" / ")

  if (!showFiles && !showImages && !showWatermark) return null

  const removeImage = (imageId: string) => {
    const image = draft.images.find((item) => item.id === imageId)
    const nextImages = draft.images.filter((item) => item.id !== imageId)
    if (image?.staged === true && remove !== undefined) {
      void (async () => {
        try {
          const result = await remove(imageId)
          if (!result.ok) {
            setImageError(result.error.message)
            return
          }
          setImageError(undefined)
          onChange({ ...draft, images: nextImages })
        } catch {
          setImageError("图片删除失败，请重试")
        }
      })()
      return
    }
    setImageError(undefined)
    onChange({ ...draft, images: nextImages })
  }

  return (
    <fieldset className="space-y-4">
      <legend className="text-sm font-medium text-foreground">{legend}</legend>
      {showFiles ? (
        <RecordFileUploader
          files={draft.files}
          editable={!disabled}
          api={api}
          onChange={(files) => onChange({ ...draft, files })}
        />
      ) : null}
      {showImages ? (
        <div className="space-y-2">
          <NoticeImageWall
            images={draft.images}
            editable={!disabled}
            upload={api?.uploadImage}
            preview={api?.preview}
            onUploaded={(uploaded) => {
              setImageError(undefined)
              onChange({
                ...draft,
                images: [
                  ...draft.images,
                  ...uploaded.map((image) => ({ ...image, staged: true })),
                ],
              })
            }}
            onRemove={removeImage}
          />
          {imageError !== undefined ? (
            <p role="alert" className="text-xs text-destructive">
              {imageError}
            </p>
          ) : null}
        </div>
      ) : null}
      {showWatermark ? (
        <div className="space-y-1.5">
          <Label htmlFor={watermarkId} className="text-sm font-medium">
            水印内容：
          </Label>
          <TextField
            id={watermarkId}
            label="水印内容："
            value={draft.watermark}
            readOnly={disabled}
            maxLength={RECORD_WATERMARK_MAX_LENGTH}
            onChange={(watermark) => onChange({ ...draft, watermark })}
          />
        </div>
      ) : null}
    </fieldset>
  )
}

export interface RecordTailUploadsViewProps {
  readonly files?: readonly NoticeContactFormImage[]
  readonly images?: readonly NoticeContactFormImage[]
  readonly watermark?: string | null
  readonly api?: RecordTailAttachmentApi
  /**
   * F-70 子表单的尾部能力；不传时三项全显示，保持旧调用方行为。
   * 子表单本不支持但历史记录里已有的内容仍要显示，避免数据「消失」。
   */
  readonly capability?: RecordTailCapability
}

/** 记录详情只读尾巴：文件名可预览/下载、缩略图、水印文本。 */
export function RecordTailUploadsView({
  files = [],
  images = [],
  watermark = null,
  api,
  capability = FULL_RECORD_TAIL_CAPABILITY,
}: RecordTailUploadsViewProps) {
  const showFiles = capability.files || files.length > 0
  const showImages = capability.images || images.length > 0
  const showWatermark = capability.watermark || (watermark ?? "").length > 0
  if (!showFiles && !showImages && !showWatermark) return null

  return (
    <section aria-label="上传文件 / 上传图片 / 水印内容" className="space-y-3 rounded-lg border p-3">
      {showFiles ? (
        <>
          <h4 className="text-sm font-medium">上传文件：</h4>
          {files.length > 0 ? (
            <ul className="space-y-1">
              {files.map((file) => (
                <RecordFileItem
                  key={file.id}
                  file={{ ...file, staged: false }}
                  editable={false}
                  api={api}
                />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">—</p>
          )}
        </>
      ) : null}
      {showImages ? (
        <NoticeImageWall
          images={images}
          editable={false}
          preview={api?.preview}
          onUploaded={() => undefined}
          onRemove={() => undefined}
        />
      ) : null}
      {showWatermark ? (
        <>
          <h4 className="text-sm font-medium">水印内容：</h4>
          <p className="whitespace-pre-wrap text-sm">{watermark ?? "—"}</p>
        </>
      ) : null}
    </section>
  )
}