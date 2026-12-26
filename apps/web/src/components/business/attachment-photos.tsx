import { usePhotoNavigation } from "@/components/business/use-photo-navigation"
import { Button, Loader, Stack } from "@lanyun/ui"
import { useEffect, useState } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { defaultArchiveApi } from "@/components/archive/archive-api"
import { previewRecordAttachment } from "@/components/daily-records/daily-records-api"
import { PhotoPager } from "@/components/daily-records/site-photos/photo-fields"
import { createEventsApi } from "@/components/events/events-api"
import "./attachment-photos.css"

export interface AttachmentPhoto {
  id: string
  label?: string
  eventId?: string | null
  archived?: boolean
  download?: () => void
}

export function isPhotoName(name: string) {
  return /\.(?:jpe?g|png)(?:[?#].*)?$/iu.test(name)
}

function Photo({ projectId, photo, label }: { projectId: string; photo: AttachmentPhoto; label: string }) {
  const [url, setUrl] = useState("")
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let src = ""
    const load = photo.archived
      ? defaultArchiveApi.preview(projectId, photo.id)
      : photo.eventId
        ? createEventsApi().previewAttachment(projectId, photo.eventId, photo.id)
        : previewRecordAttachment(projectId, photo.id)
    void load.then((result) => {
      if (!active) return
      if (!result.ok) {
        setFailed(true)
        return
      }
      src = URL.createObjectURL(result.blob)
      setUrl(src)
    }).catch(() => {
      if (active) setFailed(true)
    })
    return () => {
      active = false
      if (src) URL.revokeObjectURL(src)
    }
  }, [photo.id, photo.eventId, photo.archived, projectId])
  if (failed) return <span className="ly-footnote">照片不可用</span>
  return url ? <img src={url} alt={label} onError={() => setFailed(true)} /> : <Loader label="加载照片" />
}

export function AttachmentPhotos({ projectId, photos, compact }: {
  projectId: string
  photos: readonly AttachmentPhoto[]
  compact?: boolean
}) {
  const [index, setIndex] = useState<number>()
  const navigation = usePhotoNavigation(index ?? 0, photos.length, setIndex)
  if (!photos.length) return null
  const current = index === undefined ? undefined : photos[index]
  return (
    <Stack className={compact ? "attachment-photos compact" : "attachment-photos"} direction="row" gap="sm" wrap justify={compact ? "end" : "start"}>
      {(compact ? photos.slice(0, 1) : photos).map((photo, position) => (
        <Stack gap="xs" key={projectId + photo.id}>
          <Button type="button" variant="plain" className={compact ? "attachment-shot compact" : "attachment-shot"}
            aria-label={`查看${photo.label ?? "现场照片"}，第 ${position + 1} 张，共 ${photos.length} 张`}
            onClick={() => setIndex(position)}>
            <Photo projectId={projectId} photo={photo} label={photo.label ?? "现场照片"} />
            {compact && photos.length > 1 && <span className="attachment-photo-count ly-caption ly-num">{photos.length} 张</span>}
          </Button>
          {!compact && photo.label && <span className="ly-footnote">{photo.label}</span>}
        </Stack>
      ))}
      {current && index !== undefined && (
        <Dialog open onOpenChange={open => { if (!open) setIndex(undefined) }}>
          <DialogContent kind="detail" {...navigation}>
            <DialogHeader>
              <DialogTitle>{current.label ?? "现场照片"}</DialogTitle>
            </DialogHeader>
            <Stack gap="sm">
              <div className="attachment-photo-preview" aria-label="照片预览" role="group" tabIndex={navigation ? 0 : undefined}>
                <Photo key={projectId + current.id} projectId={projectId} photo={current} label={current.label ?? "现场照片"} />
              </div>
              {(photos.length > 1 || current.download) && (
                <Stack direction="row" justify={photos.length > 1 ? "between" : "end"}>
                  {photos.length > 1 && <PhotoPager index={index} count={photos.length} onChange={setIndex} />}
                  {current.download && <Button variant="plain" onClick={current.download}>下载</Button>}
                </Stack>
              )}
            </Stack>
          </DialogContent>
        </Dialog>
      )}
    </Stack>
  )
}
