import { archiveDisplayName } from "@/components/archive/archive-api"
import { isOfficeFileName, OfficeEditButton } from "@/components/archive/office-editor"
import { Button as LanyunButton, ButtonGroup, FormGroup, FormRow, Stack } from "@lanyun/ui"
import { useId, useRef, useState } from "react"
import { Download, Paperclip, Plus, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { AttachmentActions } from "@/components/archive/archive-preview"
import { Label } from "@/components/ui/label"

import { TextField } from "./fields/text-field"
import { isPhotoName } from "@/components/business/attachment-photos"
import { ImageCard, NoticeImageWall } from "./record-images"
import { FULL_RECORD_TAIL_CAPABILITY, type RecordTailCapability } from "./catalog"
import type {
  DailyRecordsApi,
  DailyRecordsBlobResult,
  DailyRecordsResult,
  NoticeContactFormImage,
} from "./types"

/** 立达口径：尾部上传文件最多 3 个。 */
export const RECORD_TAIL_FILE_MAX_COUNT = 3
const FILE_ACCEPT = ".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg"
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
  readonly projectId?: string
  readonly uploadFile?: (file: File) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly uploadImage?: (file: File) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly remove?: (attachmentId: string) => Promise<DailyRecordsResult<null>>
  readonly preview?: (attachmentId: string) => Promise<DailyRecordsBlobResult>
  readonly download?: (attachmentId: string) => Promise<DailyRecordsBlobResult>
}

export function recordAttachmentApi(api: DailyRecordsApi, projectId: string): RecordTailAttachmentApi {
  const upload = api.uploadRecordTailAttachment
  const remove = api.deleteRecordAttachment
  const preview = api.previewRecordAttachment
  const download = api.downloadRecordAttachment
  return {
    projectId,
    ...(upload === undefined
      ? {}
      : {
        uploadFile: (file: File) => upload(projectId, "record_file", file),
        uploadImage: (file: File) => upload(projectId, "record_image", file),
      }),
    ...(remove === undefined ? {} : { remove: (id: string) => remove(projectId, id) }),
    ...(preview === undefined ? {} : { preview: (id: string) => preview(projectId, id) }),
    ...(download === undefined
      ? {}
      : { download: (id: string) => download(projectId, id) }),
  }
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
  const [savedFile, setSavedFile] = useState<Pick<RecordTailAttachmentDraft, "fileName" | "sizeBytes">>()
  const { sizeBytes } = savedFile ?? file
  const fileName = archiveDisplayName((savedFile ?? file).fileName)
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
        saveBlob(result.blob, fileName)
      } catch {
        setError("文件下载失败，请重试")
      }
    })()
  }

  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border px-2 py-1 ly-body">
      <span className="min-w-0 flex-1 break-all">{fileName}</span>
      <span className="ly-footnote tabular-nums text-muted-foreground">
        {formatFileSize(sizeBytes)}
      </span>
      <AttachmentActions id={file.id} fileName={fileName} load={api?.preview}>
        {editable && api?.projectId && !file.archiveFolderName && isOfficeFileName(fileName) && (
          <OfficeEditButton path={"/projects/" + api.projectId + "/office/record"} fileId={file.id} name={fileName} onSaved={setSavedFile} />
        )}
        {api?.download !== undefined ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={`下载 ${fileName}`}
            onClick={download}
          >
            <Download className="size-3.5" aria-hidden="true" />
            下载
          </Button>
        ) : null}
        {editable && api?.remove !== undefined && onRemove !== undefined ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 ly-footnote text-destructive"
            aria-label={`移除 ${fileName}`}
            onClick={() => onRemove(file)}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            移除
          </button>
        ) : null}
      </AttachmentActions>
      {!editable && file.archiveFolderName ? (
        <span className="w-full ly-footnote text-muted-foreground">
          已归档：{file.archiveFolderName}
        </span>
      ) : null}
      {error !== undefined ? (
        <p role="alert" className="w-full ly-footnote text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  )
}

export function RecordFileUploader({
  files,
  editable,
  api,
  onChange,
  onBusyChange,
}: {
  readonly files: readonly RecordTailAttachmentDraft[]
  readonly editable: boolean
  readonly api?: RecordTailAttachmentApi
  readonly onBusyChange?: (busy: boolean) => void
  readonly onChange?: (files: readonly RecordTailAttachmentDraft[]) => void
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
        setUploading(true)
        onBusyChange?.(true)
        try {
          const result = await remove(file.id)
          if (!result.ok) {
            setError(result.error.message)
            return
          }
          setError(undefined)
          onChange?.(nextFiles)
        } catch {
          setError("文件删除失败，请重试")
        } finally {
          setUploading(false)
          onBusyChange?.(false)
        }
      })()
      return
    }
    setError(undefined)
    onChange?.(nextFiles)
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
    onBusyChange?.(true)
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
      if (uploaded.length > 0) onChange?.([...files, ...uploaded])
    } finally {
      setUploading(false)
      onBusyChange?.(false)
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
            accept={FILE_ACCEPT}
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
        <Label htmlFor={canUpload ? inputId : undefined} className={canUpload ? "sr-only" : "ly-body font-medium"}>
          {editable ? "上传文件：" : "附件"}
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
          <p className="ly-footnote text-muted-foreground">最多 {RECORD_TAIL_FILE_MAX_COUNT} 个</p>
        ) : null}
      </div>
      {files.length > 0 ? (
        <ul className="space-y-1">
          {files.map((file) => (
            <RecordFileItem
              key={file.id}
              file={file}
              editable={editable && !uploading}
              api={api}
              onRemove={removeFile}
            />
          ))}
        </ul>
      ) : null}
      {uploading ? <p className="ly-footnote text-muted-foreground">文件上传中…</p> : null}
      {error !== undefined ? (
        <p role="alert" className="ly-footnote text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export interface RecordTailUploadsSectionProps {
  readonly camera?: React.ReactNode
  readonly draft: RecordTailAttachmentsDraft
  readonly onChange: (next: RecordTailAttachmentsDraft) => void
  readonly onBusyChange?: (busy: boolean) => void
  readonly disabled: boolean
  readonly api?: RecordTailAttachmentApi
  readonly capability?: RecordTailCapability
}

export function RecordTailUploadsSection({
  camera,
  draft,
  onChange,
  onBusyChange,
  disabled,
  api,
  capability = { ...FULL_RECORD_TAIL_CAPABILITY, watermark: false },
}: RecordTailUploadsSectionProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const watermarkId = useId()
  const [error, setError] = useState<string>()
  const [uploading, setUploading] = useState(false)
  const uploadFile = capability.files ? api?.uploadFile : undefined
  const uploadImage = capability.images ? api?.uploadImage : undefined
  const fileLimit = draft.files.length >= RECORD_TAIL_FILE_MAX_COUNT
  const imagesOnly = uploadImage && (!uploadFile || fileLimit)
  const accept = imagesOnly ? "image/jpeg,image/png" : uploadImage ? FILE_ACCEPT + ",.png" : FILE_ACCEPT
  const uploadLabel = imagesOnly ? "上传图片" : uploadImage ? "上传附件" : "上传文件"
  const hasFiles = capability.files && draft.files.length > 0
  const hasImages = capability.images && draft.images.length > 0
  const hasAttachments = !!camera || !!uploadFile || !!uploadImage || hasFiles || hasImages
  const busy = disabled || uploading
  const uploadDisabled = busy || (!uploadImage && fileLimit)

  if (!hasAttachments && !capability.watermark) return null

  async function addFiles(selected: File[]) {
    setError(undefined)
    setUploading(true)
    onBusyChange?.(true)
    const files = [...draft.files]
    const images = [...draft.images]
    try {
      for (const file of selected) {
        // 报验只接收文件，现场照片也要保存在原有的文件栏。
        const asImage = !!uploadImage && isPhotoName(file.name)
        const upload = asImage ? uploadImage : uploadFile
        if (!upload) {
          setError("请选择 JPG 或 PNG 图片")
          continue
        }
        if (!asImage && files.length >= RECORD_TAIL_FILE_MAX_COUNT) {
          setError(`文件最多 ${RECORD_TAIL_FILE_MAX_COUNT} 个`)
          continue
        }
        try {
          const result = await upload(file)
          if (!result.ok) {
            setError(result.error.message)
            continue
          }
          const target = asImage ? images : files
          target.push({ ...result.data, staged: true })
        } catch {
          setError("附件上传失败，请重试")
        }
      }
      if (files.length !== draft.files.length || images.length !== draft.images.length) {
        onChange({ ...draft, files, images })
      }
    } finally {
      setUploading(false)
      onBusyChange?.(false)
    }
  }

  async function remove(file: RecordTailAttachmentDraft) {
    setError(undefined)
    if (file.staged && api?.remove) {
      onBusyChange?.(true)
      try {
        const result = await api.remove(file.id)
        if (!result.ok) {
          setError(result.error.message)
          return
        }
      } catch {
        setError("附件删除失败，请重试")
        return
      } finally {
        onBusyChange?.(false)
      }
    }
    onChange({
      ...draft,
      files: draft.files.filter(item => item.id !== file.id),
      images: draft.images.filter(item => item.id !== file.id),
    })
  }

  const uploadButton = (uploadImage || uploadFile) && (
    <LanyunButton type="button" variant="outline" icon={<Paperclip size={14} strokeWidth={1.6} />}
      loading={uploading} disabled={uploadDisabled} onClick={() => inputRef.current?.click()}>
      {uploadLabel}
    </LanyunButton>
  )

  return (
    <FormGroup>
      <Stack role="group" aria-label="附件" gap="sm" className="p-3">
        {hasAttachments && (
          <Stack direction="row" gap="xs" justify="between" wrap>
            <span className="ly-body">附件</span>
            {uploadButton && (
              <input ref={inputRef} type="file" multiple hidden accept={accept} aria-label={uploadLabel}
                disabled={uploadDisabled}
                onChange={event => {
                  const files = Array.from(event.target.files ?? [])
                  event.target.value = ""
                  if (files.length) void addFiles(files)
                }} />
            )}
            {camera && uploadButton ? (
              <ButtonGroup>{camera}{uploadButton}</ButtonGroup>
            ) : camera || uploadButton}
          </Stack>
        )}
        {error && <p role="alert" className="ly-footnote text-destructive">{error}</p>}
        {hasImages && (
          <Stack direction="row" gap="sm" wrap>
            {draft.images.map(image => (
              <ImageCard compact key={image.id} image={image} editable={!busy} preview={api?.preview}
                onRemove={() => void remove(image)} />
            ))}
          </Stack>
        )}
        {hasFiles && (
          <ul className="space-y-1">
            {draft.files.map(file => (
              <RecordFileItem key={file.id} file={file} editable={!busy} api={api} onRemove={remove} />
            ))}
          </ul>
        )}
        {capability.watermark && (
          <FormRow label="水印内容" htmlFor={watermarkId}>
            <TextField
              id={watermarkId}
              label="水印内容"
              value={draft.watermark}
              readOnly={busy}
              maxLength={RECORD_WATERMARK_MAX_LENGTH}
              onChange={watermark => onChange({ ...draft, watermark })}
            />
          </FormRow>
        )}
      </Stack>
    </FormGroup>
  )
}

export interface RecordTailUploadsViewProps {
  readonly files?: readonly NoticeContactFormImage[]
  readonly images?: readonly NoticeContactFormImage[]
  readonly watermark?: string | null
  readonly api?: RecordTailAttachmentApi
}

/** 只读详情展示实际保存的附件与水印，包含旧版表单留下的资料。 */
export function RecordTailUploadsView({
  files = [],
  images = [],
  watermark = null,
  api,
}: RecordTailUploadsViewProps) {
  if (!files.length && !images.length && !watermark) return null

  return (
    <section aria-label="上传文件 / 上传图片 / 水印内容" className="space-y-3 rounded-lg bg-card p-4">
      {files.length > 0 ? (
        <>
          <h4 className="ly-body font-medium">上传文件：</h4>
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
        </>
      ) : null}
      {images.length > 0 ? (
        <NoticeImageWall
          images={images}
          editable={false}
          preview={api?.preview}
          onUploaded={() => undefined}
          onRemove={() => undefined}
        />
      ) : null}
      {watermark ? (
        <>
          <h4 className="ly-body font-medium">水印内容：</h4>
          <p className="whitespace-pre-wrap ly-body">{watermark}</p>
        </>
      ) : null}
    </section>
  )
}
