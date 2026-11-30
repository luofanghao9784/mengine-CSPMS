import { useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, ImagePlus, Upload } from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { Button } from "@/components/ui/button"

import { defaultProjectHomeApi } from "./project-home-api"
import type { ProjectHomeApi, ProjectHomePhoto } from "./types"

export interface PhotoCarouselProps {
  readonly projectId: string
  readonly photos: readonly ProjectHomePhoto[]
  readonly canUpload: boolean
  readonly api?: ProjectHomeApi
  readonly onUploaded?: () => void
}

interface LoadedPhoto {
  readonly id: string
  readonly name: string
  readonly url: string
}

/** 现场进度照片轮播；图片经资料域预览接口取回后转对象地址显示。 */
export function PhotoCarousel({
  projectId,
  photos,
  canUpload,
  api = defaultProjectHomeApi,
  onUploaded,
}: PhotoCarouselProps) {
  const [loaded, setLoaded] = useState<readonly LoadedPhoto[]>([])
  const [index, setIndex] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    const urls: string[] = []
    setLoaded([])
    setIndex(0)
    void (async () => {
      const next: LoadedPhoto[] = []
      for (const photo of photos) {
        const url = await api.loadPhoto(projectId, photo.id)
        if (url === null) continue
        if (cancelled) {
          URL.revokeObjectURL(url)
          continue
        }
        urls.push(url)
        next.push({ id: photo.id, name: photo.fileName, url })
      }
      if (!cancelled) setLoaded(next)
    })()
    return () => {
      cancelled = true
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [api, photos, projectId])

  const current = loaded[index]

  const handleFile = async (file: File | undefined) => {
    if (file === undefined) return
    // 首页轮播只收 jpg（我方白名单）；立达同一上传入口还允许 png/gif。
    if (!/\.jpe?g$/iu.test(file.name)) {
      setError("仅支持 jpg 图片")
      return
    }
    setError(undefined)
    setUploading(true)
    try {
      const result = await api.uploadPhoto(projectId, file)
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      onUploaded?.()
    } finally {
      setUploading(false)
      if (fileInput.current !== null) fileInput.current.value = ""
    }
  }

  return (
    <div className="space-y-3">
      <div className="relative flex min-h-48 items-center justify-center overflow-hidden rounded-xl bg-muted">
        {current === undefined ? (
          <EmptyState
            title="暂无现场进度照片"
            description="上传 jpg 照片后会显示在首页轮播。"
          />
        ) : (
          <img
            src={current.url}
            alt={current.name}
            className="max-h-80 w-full object-contain"
          />
        )}
        {loaded.length > 1 ? (
          <>
            <Button
              variant="secondary"
              size="icon-sm"
              type="button"
              aria-label="上一张"
              className="absolute left-2"
              onClick={() => setIndex((value) => (value - 1 + loaded.length) % loaded.length)}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="icon-sm"
              type="button"
              aria-label="下一张"
              className="absolute right-2"
              onClick={() => setIndex((value) => (value + 1) % loaded.length)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {loaded.length === 0 ? "暂无照片" : `${index + 1}/${loaded.length}`}
        </p>
        {canUpload ? (
          <>
            <input
              ref={fileInput}
              type="file"
              accept=".jpg,.jpeg,image/jpeg"
              className="sr-only"
              aria-label="上传现场进度照片"
              onChange={(event) => {
                void handleFile(event.target.files?.[0])
              }}
            />
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={uploading}
              onClick={() => fileInput.current?.click()}
            >
              {uploading ? (
                <ImagePlus aria-hidden="true" className="size-3.5" />
              ) : (
                <Upload aria-hidden="true" className="size-3.5" />
              )}
              上传
            </Button>
          </>
        ) : null}
      </div>
      {error === undefined ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}