import { archiveDisplayName } from "@/components/archive/archive-api"
import { ActionMenu } from "@/components/business/action-menu"
import { useState } from "react"

import { ArchivePreview, AttachmentActions, canPreviewFile } from "@/components/archive/archive-preview"
import type { ArchiveApi } from "@/components/archive/types"
import { createDailyRecordsApi, previewRecordAttachment } from "@/components/daily-records/daily-records-api"
import { createEventsApi } from "@/components/events/events-api"
import { Button } from "@/components/ui/button"

interface FileRef {
  id: string
  name: string
  kind: "record" | "event" | "archive"
  event?: string
}

// 登录跳转会清除片段。只在当前页面内暂存入口，附件本身仍由各业务接口逐个鉴权。
const entrance = typeof window === "undefined" ? undefined : {
  path: window.location.pathname,
  hash: window.location.hash,
}

function readFiles(hash: string): FileRef[] {
  if (!hash.startsWith("#files=")) return []
  try {
    const bytes = atob(hash.slice(7).replaceAll("-", "+").replaceAll("_", "/"))
    const files: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0))))
    const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu
    if (!Array.isArray(files) || !files.every((file) =>
      file && typeof file.name === "string" && uuid.test(file.id) &&
      (file.kind === "archive" || file.kind === "record" || (file.kind === "event" && uuid.test(file.event))),
    )) return []
    return files.map(file => ({ ...file, name: archiveDisplayName(file.name) }))
  } catch {
    return []
  }
}

export function LedgerFileLinks({ projectId, permissions, archiveApi, save }: {
  permissions: ReadonlySet<string>
  projectId: string
  archiveApi: ArchiveApi
  save: (blob: Blob, name: string) => void
}) {
  const [hash, setHash] = useState(() => window.location.hash ||
    (entrance?.path === "/projects/" + projectId + "/ledger" ? entrance.hash : ""))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  if (!hash.startsWith("#files=")) return null
  const files = readFiles(hash).filter(file => permissions.has("project." + file.kind + ".view"))
  async function download(file: FileRef) {
    setBusy(true)
    setError("")
    try {
      const result = file.kind === "archive"
        ? await archiveApi.download(projectId, file.id)
        : file.kind === "record"
          ? await createDailyRecordsApi().downloadRecordAttachment?.(projectId, file.id)
          : await createEventsApi().downloadAttachment(projectId, file.event!, file.id)
      if (!result?.ok) {
        setError(result?.error.message ?? "无法下载该文件")
        return
      }
      save(result.blob, file.name)
    } catch {
      setError("文件下载失败，请检查网络后重试")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-2 rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">台账关联文件</h2>
        <Button variant="outline" size="sm" onClick={() => {
          setHash("")
          if (entrance) entrance.hash = ""
          window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search)
        }}>关闭</Button>
      </div>
      {files.length === 0 && <p role="alert">文件链接无效或没有查看权限。</p>}
      {files.map((file) => {
        const dot = file.name.lastIndexOf(".")
        const extension = file.name.slice(dot + 1).toLowerCase()
        const downloadButton = (
          <Button variant="outline" size="sm" disabled={busy} aria-label={`下载 ${file.name}`} onClick={() => download(file)}>
            下载
          </Button>
        )
        return (
          <div key={file.kind + file.id} className="flex items-center gap-1">
            <span className="min-w-0 flex-1 break-all">{file.name}</span>
            {file.kind === "archive" ? (
              <ActionMenu keepMounted>
                {canPreviewFile(extension) && (
                  <ArchivePreview projectId={projectId} api={archiveApi}
                    file={{ id: file.id, fileName: file.name.slice(0, dot), extension }} />
                )}
                {downloadButton}
              </ActionMenu>
            ) : (
              <AttachmentActions id={file.id} fileName={file.name} load={(id) => file.kind === "record"
                ? previewRecordAttachment(projectId, id)
                : createEventsApi().previewAttachment(projectId, file.event!, id)}>
                {downloadButton}
              </AttachmentActions>
            )}
          </div>
        )
      })}
      {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
    </section>
  )
}
