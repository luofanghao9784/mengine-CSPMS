import { useEffect, useRef, useState } from "react"
import { FilePenLine } from "lucide-react"

import { apiRequest } from "@/lib/api/client"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { isOfficeDocument } from "./archive-preview"

interface Session {
  server: string
  revision: number
  config: {
    token: string
    document: { key: string; title: string; fileType: string }
  }
}

interface DocsApi {
  DocEditor: new (id: string, options: Record<string, unknown>) => { destroyEditor(): void }
}

let loading: Promise<DocsApi> | undefined
function loadEditor(server: string) {
  if (loading) return loading
  loading = new Promise<DocsApi>((resolve, reject) => {
    const script = document.createElement("script")
    script.src = server + "/web-apps/apps/api/documents/api.js"
    script.onload = () => {
      const docs = (window as Window & { DocsAPI?: DocsApi }).DocsAPI
      if (docs) resolve(docs)
      else reject(new Error("文档服务未就绪"))
    }
    script.onerror = () => reject(new Error("无法连接文档服务"))
    document.head.append(script)
  }).catch(error => {
    loading = undefined
    throw error
  })
  return loading
}

interface SavedFile {
  fileName: string
  sizeBytes: number
}

interface Props {
  path: string
  fileId: string
  name: string
  eventId?: string
  compact?: boolean
  tenantId?: string
  onSaved?: (file: SavedFile) => void
}

export function isOfficeFileName(name: string) {
  return isOfficeDocument(name.split(".").pop()?.toLowerCase() ?? "")
}

export function OfficeEditButton(props: Props) {
  if (!isOfficeFileName(props.name)) return null
  return <EditorButton key={props.path + props.fileId} {...props} />
}

function EditorButton({ path, fileId, name, eventId, tenantId, compact, onSaved }: Props) {
  const [editable, setEditable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    void apiRequest<{ editable: boolean }>(path, {
      method: "POST", tenantId, body: { fileId, eventId, action: "check" }, signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setEditable(result.ok && result.data.editable)
    })
    return () => controller.abort()
  }, [path, fileId, eventId, tenantId])

  async function open() {
    setBusy(true)
    setError("")
    const result = await apiRequest<Session>(path, { method: "POST", tenantId, body: { fileId, eventId, action: "open" } })
    setBusy(false)
    if (result.ok) setSession(result.data)
    else setError(result.error.message)
  }

  if (!editable) return null
  return (
    <>
      <Button type="button" size="xs" variant="outline"
        aria-label={compact ? "在线编辑 " + name : "在线编辑"} data-hint="在线编辑与协作"
        disabled={busy} onClick={() => void open()}>
        <FilePenLine className="size-3.5" aria-hidden="true" />
        在线编辑
      </Button>
      {error && (
        <Dialog open onOpenChange={(open) => { if (!open) setError("") }}>
          <DialogContent kind="message">
            <DialogHeader>
              <DialogTitle>无法打开在线编辑</DialogTitle>
              <DialogDescription>{error}</DialogDescription>
            </DialogHeader>
          </DialogContent>
        </Dialog>
      )}
      {session && <EditorDialog path={path} fileId={fileId} eventId={eventId} tenantId={tenantId} session={session}
        onClose={saved => {
          setSession(undefined)
          if (saved) onSaved?.(saved)
        }} />}
    </>
  )
}

interface EditorDialogProps {
  path: string
  fileId: string
  eventId: string | undefined
  session: Session
  tenantId: string | undefined
  onClose: (saved?: SavedFile) => void
}

function EditorDialog({ path, fileId, eventId, tenantId, session, onClose }: EditorDialogProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [closed, setClosed] = useState(false)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(session.revision)
  const [message, setMessage] = useState("正在连接文档服务…")
  const { key, title, fileType } = session.config.document
  const [syncing, setSyncing] = useState(false)
  const [savedFile, setSavedFile] = useState<SavedFile>()
  const [exitAfterSave, setExitAfterSave] = useState(false)
  const changes = useRef(0)
  const persisted = useRef(0)
  const requested = useRef<{ after: number; time: number; changes: number } | null>(null)

  useEffect(() => {
    if (closed || !container) return
    let disposed = false
    let editor: InstanceType<DocsApi["DocEditor"]> | undefined
    void loadEditor(session.server).then(docs => {
      if (disposed) return
      const node = document.createElement("div")
      node.id = "office-" + key
      container.replaceChildren(node)
      editor = new docs.DocEditor(node.id, {
        ...session.config, width: "100%", height: "100%",
        events: {
          onDocumentReady: () => {
            setReady(true)
            setMessage("已连接 · 支持多人协作")
          },
          onDocumentStateChange: (event: { data: boolean }) => {
            setSyncing(event.data)
            if (event.data) changes.current += 1
            setMessage(event.data ? "正在同步修改…" : "已同步到编辑器")
          },
          onError: () => setError("编辑器加载或同步失败，请检查文档服务后重新打开。"),
        },
      })
    }).catch(() => {
      if (!disposed) setError("无法加载在线编辑器，请检查文档服务。")
    })
    return () => {
      disposed = true
      editor?.destroyEditor()
      container?.replaceChildren()
    }
  }, [session, key, closed, container])

  useEffect(() => {
    if (!ready || closed) return
    const abort = new AbortController()
    let checking = false
    const interval = window.setInterval(async () => {
      if (checking) return
      checking = true
      const response = await apiRequest<{ revision: number; failed: boolean; file: SavedFile }>(path, {
        method: "POST", tenantId, body: { fileId, eventId, key, action: "state" }, signal: abort.signal,
      })
      checking = false
      if (abort.signal.aborted) return
      if (!response.ok) {
        if ("status" in response.error && [401, 403].includes(response.error.status)) {
          setClosed(true)
          setSaving(false)
          setExitAfterSave(false)
        }
        setError(response.error.message)
        return
      }
      if (response.data.failed || (requested.current && Date.now() - requested.current.time > 30000)) {
        setError("尚未确认保存成功，请保留当前窗口并重试。")
        setSaving(false)
        setExitAfterSave(false)
        requested.current = null
      } else if (response.data.revision > (requested.current?.after ?? revision)) {
        if (requested.current) persisted.current = requested.current.changes
        setSavedFile(response.data.file)
        setRevision(response.data.revision)
        setMessage("已保存到岚云")
        setError("")
        setSaving(false)
        requested.current = null
      }
    }, saving ? 1000 : 5000)
    return () => {
      abort.abort()
      window.clearInterval(interval)
    }
  }, [ready, closed, path, fileId, eventId, tenantId, key, revision, saving])

  useEffect(() => {
    if (!exitAfterSave || saving || closed || syncing) return
    if (persisted.current === changes.current) onClose(savedFile)
    else setExitAfterSave(false)
  }, [exitAfterSave, saving, closed, syncing, onClose, savedFile])

  async function save(exit = false) {
    const version = changes.current
    setSaving(true)
    setExitAfterSave(exit)
    setError("")
    const response = await apiRequest<{ revision: number; error: number }>(path, {
      method: "POST", tenantId, body: { fileId, eventId, key, action: "save" },
    })
    if (!response.ok || response.data.error !== 0) {
      setSaving(false)
      setExitAfterSave(false)
      if (response.ok && response.data.error === 4) {
        setMessage("没有待保存的修改")
        if (exit && changes.current === version) onClose(savedFile)
      } else {
        setError(response.ok ? "暂时无法保存，请稍后重试。" : response.error.message)
      }
      return
    }
    requested.current = { after: response.data.revision, time: Date.now(), changes: version }
  }

  function exit() {
    if (saving) return
    if (!closed && ready && (syncing || changes.current !== persisted.current)) {
      if (!syncing) void save(true)
      return
    }
    onClose(savedFile)
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) exit() }}>
      <DialogContent kind="preview" showCloseButton={false}
        className="h-[96dvh] w-[98vw] max-w-none grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-2 overflow-hidden sm:max-w-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <DialogHeader className="min-w-0 flex-1">
            <DialogTitle className="truncate">{title}</DialogTitle>
            <DialogDescription aria-live="polite">
              {error || (saving ? "正在保存到岚云…" : message)}
              {fileType.length === 3 && " · 旧版格式保存时可能转换为新版格式"}
            </DialogDescription>
          </DialogHeader>
          {error && !saving && !closed && (
            <Button type="button" size="sm" variant="outline" onClick={() => onClose(savedFile)}>直接关闭</Button>
          )}
          <Button type="button" size="sm" variant="outline" disabled={saving || (syncing && !closed)}
            onClick={exit}>退出编辑</Button>
          <Button type="button" size="sm" disabled={saving || syncing || !ready || closed}
            onClick={() => void save()}>保存到岚云</Button>
        </div>
        <div ref={setContainer} className="min-h-0 overflow-hidden rounded-lg border bg-muted" />
      </DialogContent>
    </Dialog>
  )
}
