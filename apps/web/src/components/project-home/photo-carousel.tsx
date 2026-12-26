import { usePhotoNavigation } from "@/components/business/use-photo-navigation"
import { archiveDisplayName } from "@/components/archive/archive-api"
import { useEffect, useRef, useState } from "react"
import { Camera, ChevronLeft, ChevronRight, ImageIcon, Upload } from "lucide-react"

import { Button, IconButton, Loader, Panel, Stack } from "@lanyun/ui"

import { defaultProjectHomeApi } from "./project-home-api"
import type { ProjectHomeApi, ProjectHomePhoto } from "./types"

export interface PhotoCarouselProps {
  readonly projectId: string
  readonly photos: readonly ProjectHomePhoto[]
  readonly canUpload: boolean
  readonly onCapture?: () => void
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
  onCapture,
  api = defaultProjectHomeApi,
  onUploaded,
}: PhotoCarouselProps) {
  const [loaded, setLoaded] = useState<readonly LoadedPhoto[]>([])
  const [index, setIndex] = useState(0)
  const [loading, setLoading] = useState(photos.length > 0)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    const urls: string[] = []
    setLoaded([])
    setLoading(photos.length > 0)
    setError(undefined)
    setIndex(0)
    void (async () => {
      const next: LoadedPhoto[] = []
      for (const photo of photos) {
        if (cancelled) return
        let url: string | null
        try {
          url = await api.loadPhoto(projectId, photo.id)
        } catch {
          if (!cancelled) setError("照片读取失败，请刷新后重试")
          break
        }
        if (url === null) continue
        if (cancelled) {
          URL.revokeObjectURL(url)
          return
        }
        urls.push(url)
        next.push({ id: photo.id, name: archiveDisplayName(photo.fileName), url })
      }
      if (!cancelled) {
        setLoaded(next)
        setLoading(false)
      }
    })()
    return () => {
      cancelled = true
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [api, photos, projectId])

  const current = loaded[index]
  const navigation = usePhotoNavigation(index, loaded.length, setIndex, true)

  const handleFile = async (file: File | undefined) => {
    if (file === undefined) return
    if (!/\.(?:jpe?g|png|gif)$/iu.test(file.name)) {
      setError("仅支持 JPG、PNG、GIF 图片")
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
    <Panel
      title={<span className="whitespace-nowrap">现场进度照片</span>}
      className="project-home-photos"
      action={
        <Stack direction="row" gap="sm" justify="end" wrap>
          {loaded.length > 1 && (
            <Stack direction="row" gap="xs" className="home-photo-pager" onKeyDown={navigation?.onKeyDown}>
              <IconButton size="sm" label="上一张"
                onClick={() => setIndex((value) => (value - 1 + loaded.length) % loaded.length)}>
                <ChevronLeft aria-hidden size={14} strokeWidth={1.6} />
              </IconButton>
              <span className="ly-num whitespace-nowrap" aria-live="polite">{index + 1} / {loaded.length}</span>
              <IconButton size="sm" label="下一张"
                onClick={() => setIndex((value) => (value + 1) % loaded.length)}>
                <ChevronRight aria-hidden size={14} strokeWidth={1.6} />
              </IconButton>
            </Stack>
          )}
          {(onCapture || canUpload) && (
            <Stack direction="row" gap="xs">
              {onCapture && (
                <Button size="sm" variant="outline" icon={<Camera aria-hidden />} onClick={onCapture}>现场拍照</Button>
              )}
              {canUpload && (
                <>
                  <input
                    ref={fileInput}
                    type="file"
                    className="hidden"
                    accept=".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif"
                    hidden
                    aria-label="上传现场进度照片"
                    onChange={(event) => void handleFile(event.target.files?.[0])}
                  />
                  <Button variant="outline" size="sm" icon={<Upload aria-hidden />}
                    onClick={() => fileInput.current?.click()} loading={uploading}>
                    上传
                  </Button>
                </>
              )}
            </Stack>
          )}
        </Stack>
      }
    >
      <div
        className="project-photo-view"
        role="group"
        aria-label="现场进度照片"
        aria-busy={loading}
        tabIndex={navigation ? 0 : undefined}
        {...navigation}
      >
        {loading ? (
          <Loader label="正在加载现场进度照片" />
        ) : current === undefined ? (
          <div className="project-photo-empty">
            <ImageIcon aria-hidden size={28} strokeWidth={1.4} />
            {!error && <p role="status">{photos.length ? "照片暂时无法预览" : "暂无现场进度照片"}</p>}
            {canUpload && <p className="ly-footnote">JPG、PNG、GIF</p>}
          </div>
        ) : (
          <img key={current.id} src={current.url} alt={current.name} />
        )}
      </div>
      {error && <p role="alert" className="ly-footnote text-destructive">{error}</p>}
    </Panel>
  )
}
