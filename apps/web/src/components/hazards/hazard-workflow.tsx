import { ActionMenu } from "@/components/business/action-menu"
import { Section } from "@lanyun/ui"
import { StatusTag } from "@/components/business/status-tag"
import { useEffect, useState } from "react"
import { canPreviewFile, ArchivePreview } from "@/components/archive/archive-preview"
import { archiveDisplayName, defaultArchiveApi } from "@/components/archive/archive-api"
import { saveBlob } from "@/components/archive/archive-page"
import { formatEventDateTime } from "@/components/events/event-time"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { apiRequest } from "@/lib/api/client"
import { hazardUploadItemLabel, type HazardAttachment } from "./types"

interface Workflow {
  part: string
  content: string
  closedAt: string | null
  note: string | null
  document: string | null
  steps: { label: string; done: boolean }[]
  records: { kind: string; day: string; author: string; status: string; result: string | null; summary: string; approver: string | null; approvedAt: string | null }[]
  events: { id: string; reason: string; contractor: string | null; done: boolean; overdue: boolean }[]
  actions: { actor: string; at: string; description: string }[]
  attachments: HazardAttachment[]
}

const recordNames: Record<string, string> = { inspection: "巡视", side_station: "旁站", acceptance: "验收" }
const statusNames: Record<string, string> = { approved: "已审批", returned: "已退回", draft: "草稿", submitted: "待审批" }

export function HazardWorkflowDialog({ projectId, id, permissions, onClose, onSaved, readOnly }: {
  readOnly: boolean
  projectId: string
  id: string
  permissions: ReadonlySet<string>
  onClose: () => void
  onSaved: () => void
}) {
  const path = `/projects/${projectId}/hazards/${id}`
  const [flow, setFlow] = useState<Workflow>()
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void apiRequest<Workflow>(path + "/workflow", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setFlow(result.data)
      else setError(result.error.message)
    })
    return () => controller.abort()
  }, [path])

  const close = async () => {
    setBusy(true)
    setError("")
    try {
      const result = await apiRequest<Workflow>(path + "/close", { method: "POST", body: { note: note.trim() } })
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setFlow(result.data)
      onSaved()
    } finally {
      setBusy(false)
    }
  }
  const download = async (fileId: string, name: string) => {
    setError("")
    const result = await defaultArchiveApi.download(projectId, fileId)
    if (result.ok) saveBlob(result.blob, name)
    else setError(result.error.message)
  }
  const canDownload = permissions.has("project.archive.view")
  const ready = flow?.steps.every((step) => step.done)
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent kind="detail" showCloseButton={!busy}>
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>危大工程跟踪</DialogTitle>
            {flow && <StatusTag status={flow.closedAt ? "已销项" : ready ? "可销项" : "待补齐"} tone={flow.closedAt ? "emerald" : ready ? "sky" : "amber"} />}
          </div>
          {flow && <DialogDescription>{flow.part}</DialogDescription>}
        </DialogHeader>
        {flow && (
          <div className="min-w-0 space-y-3 ly-body [overflow-wrap:anywhere]">
            <p>{flow.content}</p>
            <Section title="销项条件" meta={`${flow.steps.filter(step => step.done).length} / ${flow.steps.length}`}>
              <div className="grid gap-2 sm:grid-cols-2">
                {flow.steps.map((step) => (
                  <div key={step.label} className="flex items-start gap-2 py-1">
                    <StatusTag status={step.done ? "已满足" : "待补齐"} tone={step.done ? "emerald" : "amber"} />
                    <span>{step.label}</span>
                  </div>
                ))}
              </div>
            </Section>
            {flow.closedAt && (
              <Section title="销项意见" meta={formatEventDateTime(flow.closedAt)}>
                <p className="whitespace-pre-wrap">{flow.note}</p>
                {canDownload && flow.document && (
                  <ActionMenu label="销项记录操作" keepMounted>
                    <ArchivePreview projectId={projectId} file={{ id: flow.document, fileName: "危大工程销项记录", extension: "docx" }} />
                    <Button size="sm" variant="outline" onClick={() => flow.document && download(flow.document, "危大工程销项记录.docx")}>
                      下载销项记录
                    </Button>
                  </ActionMenu>
                )}
              </Section>
            )}
            <Section title="现场记录" meta={`${flow.records.length} 条`}>
              <ActionMenu label="填写现场记录">
                {!readOnly && !flow.closedAt && permissions.has("project.record.create") && Object.entries(recordNames).map(([group, name]) => (
                  <a key={group} className={buttonVariants({ variant: "outline", size: "xs" })} href={`/projects/${projectId}/records?group=${group}&hazard=${id}`}>
                    填写{name}
                  </a>
                ))}
              </ActionMenu>
              {!flow.records.length && <p className="text-muted-foreground">暂无关联的现场记录。</p>}
              {flow.records.map((row, i) => (
                <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 last:border-0">
                  <strong className="font-medium">{recordNames[row.kind]}</strong>
                  <StatusTag status={statusNames[row.status] ?? row.status} />
                  <span className="ly-footnote text-muted-foreground">{row.day} · {row.author}</span>
                  {row.approver && <span className="ly-footnote text-muted-foreground">审批人 {row.approver} · {row.approvedAt}</span>}
                  {row.kind === "acceptance" && (row.result === "pass" ? "验收通过" : row.result === "fail" ? "验收未通过" : "未填验收结果")}
                  {row.summary && <p className="basis-full">{row.summary}</p>}
                </div>
              ))}
            </Section>
            <Section title="整改跟踪" meta={`${flow.events.length} 项`}>
              {!flow.events.length && <p className="text-muted-foreground">尚无关联事件</p>}
              {flow.events.map((event) => (
                <div key={event.id} className="flex flex-wrap items-center gap-2 py-1">
                  <span>{event.reason}</span>
                  <span className="text-muted-foreground">{event.contractor}</span>
                  <StatusTag status={event.done ? "已闭环" : event.overdue ? "已逾期" : "未闭环"}
                    tone={event.done ? "emerald" : event.overdue ? "rose" : "amber"} />
                  {permissions.has("project.event.view") && <a className={buttonVariants({ variant: "outline", size: "xs" })} href={`/projects/${projectId}/events?event=${event.id}`}>查看事件</a>}
                </div>
              ))}
            </Section>
            {!!flow.attachments.length && <details className="rounded-lg bg-card p-4">
              <summary className="cursor-pointer font-medium">归档材料（{flow.attachments.length}）</summary>
              {flow.attachments.map((file) => ({
                ...file, fileName: archiveDisplayName(file.fileName), originalName: archiveDisplayName(file.originalName),
              })).map((file) => (
                <div key={file.fileId} className="mt-2 flex flex-wrap gap-2">
                  <span>{hazardUploadItemLabel(file.uploadItem)}</span>
                  <span className="min-w-0 flex-1 break-all">{file.originalName}</span>
                  {canDownload && (
                    <ActionMenu keepMounted>
                      {canPreviewFile(file.extension) && <ArchivePreview projectId={projectId}
                        file={{ id: file.fileId, fileName: file.fileName, extension: file.extension }} />}
                      <Button size="xs" variant="outline" aria-label={`下载 ${file.originalName}`} onClick={() => download(file.fileId, file.originalName)}>
                        下载
                      </Button>
                    </ActionMenu>
                  )}
                </div>
              ))}
            </details>}
            {!!flow.actions.length && <details className="rounded-lg bg-card p-4">
              <summary className="cursor-pointer font-medium">操作记录（{flow.actions.length}）</summary>
              {flow.actions.map((row, i) => (
                <div className="mt-2 break-all border-l-2 pl-2" key={i}>
                  <p>{formatEventDateTime(row.at)}　{row.actor}</p>
                  <p className="text-muted-foreground">{row.description}</p>
                </div>
              ))}
            </details>}
            {!readOnly && !flow.closedAt && permissions.has("project.hazard.manage") && (
              <div className="cspms-form-section space-y-2">
                <p className="text-muted-foreground">{ready ? "销项后锁定档案和关联材料，生成销项记录。" : "请先补齐销项条件，施工状态改为已完成不会自动销项。"}</p>
                {ready && <Textarea aria-required aria-label="销项意见" placeholder="填写销项意见" value={note} maxLength={1000}
                  disabled={busy} onChange={(event) => setNote(event.target.value)} />}
                <Button disabled={!ready || busy || !note.trim()} onClick={close}>确认销项并归档</Button>
              </div>
            )}
          </div>
        )}
        {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  )
}
