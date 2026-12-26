import { useEffect, useState } from "react"
import { ApprovalLogsDialog } from "@/components/approvals/approvals-page"
import { createApprovalsApi } from "@/components/approvals/approvals-api"
import { findRecordSubType } from "@/components/daily-records/catalog"
import { createDailyRecordsApi } from "@/components/daily-records/daily-records-api"
import { RecordDetail } from "@/components/daily-records/record-detail"
import { recordAttachmentApi } from "@/components/daily-records/record-tail-uploads"
import type { DailyRecordItem } from "@/components/daily-records/types"
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import type { ProjectEventDetail } from "./types"

const records = createDailyRecordsApi()
const approvals = createApprovalsApi()

export default function EventSourceDialog({ projectId, permissions, detail, source, onClose }: {
  projectId: string
  permissions: ReadonlySet<string>
  detail: ProjectEventDetail
  source: "record" | "history"
  onClose: () => void
}) {
  const [record, setRecord] = useState<DailyRecordItem>()
  const [error, setError] = useState("")
  const canRead = permissions.has("project.record.view")
  useEffect(() => {
    if (source !== "record" || !canRead || !detail.recordId || !records.get) return
    let active = true
    void records.get(projectId, detail.recordId).then(result => {
      if (!active) return
      if (result.ok) setRecord(result.data)
      else setError(result.error.message)
    }).catch(() => {
      if (active) setError("原始记录加载失败，请重新打开。")
    })
    return () => { active = false }
  }, [canRead, source, detail.recordId, projectId])

  if (source === "history") {
    return (
      <ApprovalLogsDialog open onOpenChange={open => { if (!open) onClose() }}
        projectId={projectId} projectName={detail.projectName} eventId={detail.id} api={approvals}
        canReadAttachments={canRead} canDownload={canRead && permissions.has("project.archive.view")} />
    )
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent kind="detail" className="record-entry">
        <DialogHeader>
          <DialogTitle>原始记录</DialogTitle>
          <DialogDescription>
            {record && [findRecordSubType(record.groupCode, record.subType)?.label, record.recordDate, record.createdByName].filter(Boolean).join(" · ")}
          </DialogDescription>
        </DialogHeader>
        {record ? (
          <RecordDetail detail={record} projectName={detail.projectName} attachments={recordAttachmentApi(records, projectId)} />
        ) : error ? <p role="alert">{error}</p> : <p role="status">正在加载原始记录…</p>}
      </DialogContent>
    </Dialog>
  )
}
