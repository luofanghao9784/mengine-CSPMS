import { archiveDisplayName } from "@/components/archive/archive-api"
import { Button, IconButton, Loader } from "@lanyun/ui"
import { useEffect, useId, useRef, useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { ImagePlus, Trash2, X } from "lucide-react"

import type {
  DailyRecordsBlobResult,
  DailyRecordsResult,
  NoticeContactFormImage,
} from "./types"


function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
}

export function ImageCard({
  image,
  compact,
  editable,
  preview,
  onRemove,
}: {
  readonly image: NoticeContactFormImage
  readonly compact?: boolean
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

  const fileName = archiveDisplayName(image.fileName)
  return (
    <figure className={compact ? "record-thumbnail" : "w-24 space-y-1"}>
      <button
        type="button"
        className="block aspect-square w-full overflow-hidden rounded-md ring-1 ring-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`查看大图 ${fileName}`}
        disabled={url === undefined}
        onClick={() => setOpen(true)}
      >
        {url === undefined ? (
          <span className="flex size-full items-center justify-center px-1 text-center ly-footnote text-muted-foreground">
            {loadError ?? <Loader size="sm" />}
          </span>
        ) : (
          <img src={url} alt={fileName} className="size-full object-cover" />
        )}
      </button>
      {!compact && (
        <>
          <figcaption className="truncate ly-footnote text-muted-foreground" data-hint={fileName}>
            {fileName}
          </figcaption>
          <p className="ly-footnote text-muted-foreground">{formatFileSize(image.sizeBytes)}</p>
        </>
      )}
      {compact && editable && (
        <IconButton className="record-thumbnail-remove" type="button" size="sm" label={`移除 ${fileName}`} onClick={() => onRemove(image.id)}>
          <X size={14} strokeWidth={1.6} aria-hidden />
        </IconButton>
      )}
      {!compact && editable ? (
        <button
          type="button"
          className="inline-flex items-center gap-1 ly-footnote text-destructive"
          aria-label={`移除 ${fileName}`}
          onClick={() => onRemove(image.id)}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          移除
        </button>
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

export interface NoticeImageWallProps {
  readonly camera?: React.ReactNode
  readonly images: readonly NoticeContactFormImage[]
  /** 已审批、无编辑权限、查看详情时为 false：只显示缩略图与大图。 */
  readonly editable: boolean
  /** F-73 表单专用上传的图片字段可传自己的标签（含末尾冒号）；缺省与 F-64 单据图片一致。 */
  readonly label?: string
  /** F-73 表单专用上传的图片字段可传自己的上限；缺省不限制图片张数。 */
  readonly max?: number
  readonly upload?: (file: File) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly preview?: (imageId: string) => Promise<DailyRecordsBlobResult>
  readonly onUploaded: (images: readonly NoticeContactFormImage[]) => void
  readonly onRemove: (imageId: string) => void
}

/** 立达 lxtzDanJu 的「上传图片：」图片卡片墙；选择后立即上传到暂存。 */
export function NoticeImageWall({
  camera,
  images,
  editable,
  label = "上传图片：",
  max = Number.POSITIVE_INFINITY,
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
        <Label htmlFor={canUpload ? inputId : undefined}
          className={canUpload && label === "上传图片：" ? "sr-only" : camera ? "w-full ly-body font-medium" : "ly-body font-medium"}>
          {label}
        </Label>
        {camera}
        {canUpload && (
          <Button
            variant="outline"
            aria-label="添加图片"
            icon={<ImagePlus aria-hidden />}
            disabled={uploading || atLimit}
            onClick={() => inputRef.current?.click()}
          >
            上传图片
          </Button>
        )}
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
      {atLimit ? <p className="ly-footnote text-muted-foreground">最多 {max} 张</p> : null}
      {uploading ? <p className="ly-footnote text-muted-foreground">图片上传中…</p> : null}
      {error !== undefined ? (
        <p role="alert" className="ly-footnote text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
