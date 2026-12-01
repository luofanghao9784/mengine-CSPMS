import { useEffect, useId, useRef, useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Plus, Trash2 } from "lucide-react"

import type {
  DailyRecordsBlobResult,
  DailyRecordsResult,
  NoticeContactFormImage,
} from "./types"

/** 我方上限：单据图片最多 9 张（立达不限张数）。 */
export const RECORD_IMAGE_MAX_COUNT = 9

function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
}

function ImageCard({
  image,
  editable,
  preview,
  onRemove,
}: {
  readonly image: NoticeContactFormImage
  readonly editable: boolean
  readonly preview?: (imageId: string) => Promise<DailyRecordsBlobResult>
  readonly onRemove: (imageId: string) => void
}) {
  const [url, setUrl] = useState<string | undefined>()
  const [loadError, setLoadError] = useState<string | undefined>()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (preview === undefined) return
    let cancelled = false
    let objectUrl: string | undefined
    void preview(image.id).then((result) => {
      if (cancelled) return
      if (!result.ok) {
        setLoadError(result.error.message)
        return
      }
      objectUrl = URL.createObjectURL(result.blob)
      setUrl(objectUrl)
    }).catch(() => {
      if (!cancelled) setLoadError("图片加载失败")
    })
    return () => {
      cancelled = true
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    }
  }, [image.id, preview])

  return (
    <figure className="w-24 space-y-1">
      <button
        type="button"
        className="block aspect-square w-full overflow-hidden rounded-md ring-1 ring-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`查看大图 ${image.fileName}`}
        disabled={url === undefined}
        onClick={() => setOpen(true)}
      >
        {url === undefined ? (
          <span className="flex size-full items-center justify-center bg-muted px-1 text-center text-xs text-muted-foreground">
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
      {editable ? (
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-destructive"
          aria-label={`移除 ${image.fileName}`}
          onClick={() => onRemove(image.id)}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          移除
        </button>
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

export interface NoticeImageWallProps {
  readonly images: readonly NoticeContactFormImage[]
  /** 已审批、无编辑权限、查看详情时为 false：只显示缩略图与大图。 */
  readonly editable: boolean
  /** F-73 表单专用上传的图片字段可传自己的标签（含末尾冒号）；缺省与 F-64 单据图片一致。 */
  readonly label?: string
  /** F-73 表单专用上传的图片字段可传自己的上限；缺省沿用单据图片上限 9 张。 */
  readonly max?: number
  readonly upload?: (file: File) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly preview?: (imageId: string) => Promise<DailyRecordsBlobResult>
  readonly onUploaded: (images: readonly NoticeContactFormImage[]) => void
  readonly onRemove: (imageId: string) => void
}

/** 立达 lxtzDanJu 的「上传图片：」图片卡片墙；选择后立即上传到暂存。 */
export function NoticeImageWall({
  images,
  editable,
  label = "上传图片：",
  max = RECORD_IMAGE_MAX_COUNT,
  upload,
  preview,
  onUploaded,
  onRemove,
}: NoticeImageWallProps) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const canUpload = editable && upload !== undefined
  const atLimit = images.length >= max

  const addFiles = async (files: readonly File[]) => {
    if (upload === undefined) return
    const remaining = max - images.length
    const accepted = files.slice(0, Math.max(remaining, 0))
    if (files.length > accepted.length) setError(`最多 ${max} 张`)
    else setError(undefined)
    if (accepted.length === 0) {
      if (inputRef.current !== null) inputRef.current.value = ""
      return
    }
    setUploading(true)
    try {
      const uploaded: NoticeContactFormImage[] = []
      for (const file of accepted) {
        try {
          const result = await upload(file)
          if (!result.ok) {
            setError(result.error.message)
            continue
          }
          uploaded.push(result.data)
        } catch {
          setError("图片上传失败，请重试")
        }
      }
      if (uploaded.length > 0) onUploaded(uploaded)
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
            accept="image/jpeg,image/png"
            multiple
            className="sr-only"
            aria-label={label}
            disabled={uploading || atLimit}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              if (files.length > 0) void addFiles(files)
            }}
          />
        ) : null}
        <Label htmlFor={canUpload ? inputId : undefined} className="text-sm font-medium">
          {label}
        </Label>
        <button
          type="button"
          aria-label="添加图片"
          className="inline-flex size-16 items-center justify-center rounded-md border border-dashed text-muted-foreground transition-colors duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)] hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!canUpload || uploading || atLimit}
          hidden={!canUpload}
          onClick={() => inputRef.current?.click()}
        >
          <Plus className="size-5" aria-hidden="true" />
        </button>
        {images.map((image) => (
          <ImageCard
            key={image.id}
            image={image}
            editable={editable}
            preview={preview}
            onRemove={onRemove}
          />
        ))}
      </div>
      {atLimit ? <p className="text-xs text-muted-foreground">最多 {max} 张</p> : null}
      {uploading ? <p className="text-xs text-muted-foreground">图片上传中…</p> : null}
      {error !== undefined ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}