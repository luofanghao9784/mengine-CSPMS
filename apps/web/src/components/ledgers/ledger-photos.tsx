import { AttachmentPhotos } from "@/components/business/attachment-photos"
import { findRecordSubType, recordUploadFields } from "@/components/daily-records/catalog"
import type { LedgerRecordItem } from "./types"

export function LedgerPhotos({ projectId, record, compact }: {
  projectId: string
  record: LedgerRecordItem
  compact?: boolean
}) {
  if (!record.photos?.length) return null
  const fields = recordUploadFields(findRecordSubType(record.groupCode, record.subType))
  const photos = record.photos.map(photo => ({
    id: photo.id,
    eventId: photo.eventId,
    label: photo.eventId ? "整改回复" : fields.find(field => field.code === photo.field)?.label.replace(/^上传/u, ""),
  }))
  return <AttachmentPhotos projectId={projectId} photos={photos} compact={compact} />
}
