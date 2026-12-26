import { ActionMenu } from "@/components/business/action-menu"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { Eye } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { PdfPreview } from "./pdf-preview"
import { defaultArchiveApi } from "./archive-api"
import type { ArchiveApi, ArchiveBlobResult, ArchiveFileItem } from "./types"

export function isOfficeDocument(extension: string) {
  return ["doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(extension)
}

interface PreviewSize {
  width: number
  height: number
}

function fitPreview(page: PreviewSize, pdf: boolean) {
  // 预留弹窗标题、内边距、PDF 工具栏及纸张周围的留白。
  const horizontal = pdf ? 64 : 32
  const vertical = pdf ? 176 : 96
  const scale = Math.min(1, (window.innerWidth - 32 - horizontal) / page.width,
    (window.innerHeight - 32 - vertical) / page.height)
  return {
    width: Math.round(page.width * scale) + horizontal,
    height: Math.round(page.height * scale) + vertical,
  }
}

export function canPreviewFile(extension: string, folderCode?: string | null) {
  if (folderCode === "f21" && (extension === "png" || extension === "gif")) return true
  return isOfficeDocument(extension) || extension === "pdf" || extension === "jpg"
}

interface PreviewProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  file: Pick<ArchiveFileItem, "id" | "fileName" | "extension"> & { folderCode?: string | null }
  buttonLabel?: string
}

type PreviewLoader = (id: string) => Promise<ArchiveBlobResult>

export function ArchivePreview({ projectId, api = defaultArchiveApi, received = false, ...props }: PreviewProps & {
  projectId: string
  api?: ArchiveApi
  received?: boolean
}) {
  if (!canPreviewFile(props.file.extension, props.file.folderCode)) return null
  return <FilePreview key={projectId} {...props} load={(id) => api.preview(projectId, id, received)} />
}

// 记录和事件的文件名包含扩展名，原件权限由各自的预览接口检查。
export function AttachmentActions({ id, fileName, load, children }: {
  id: string
  fileName: string
  load?: PreviewLoader
  children: React.ReactNode
}) {
  const dot = fileName.lastIndexOf(".")
  const extension = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : ""
  return (
    <ActionMenu keepMounted>
      {load && ["doc", "docx", "pdf", "jpg", "jpeg", "png"].includes(extension) && (
        <FilePreview file={{ id, fileName: fileName.slice(0, dot), extension }}
          load={load} previewLabel={`预览 ${fileName}`} />
      )}
      {children}
    </ActionMenu>
  )
}

export function FilePreview({ file, load, buttonLabel, previewLabel, open: controlledOpen, onOpenChange }: PreviewProps & {
  load: PreviewLoader
  previewLabel?: string
}) {
  const request = useEffectEvent(load)
  const [localOpen, setLocalOpen] = useState(false)
  const open = controlledOpen ?? localOpen
  const setOpen = onOpenChange ?? setLocalOpen
  const [size, setSize] = useState<PreviewSize>()
  const [automaticSize, setAutomaticSize] = useState<PreviewSize>()
  const [maximized, setMaximized] = useState(false)
  const [compatibility, setCompatibility] = useState(false)
  const dragStart = useRef({ x: 0, y: 0, width: 0, height: 0 })
  const [resizing, setResizing] = useState(false)
  const [url, setUrl] = useState("")
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const { id, extension, fileName } = file
  const office = isOfficeDocument(extension)

  useEffect(() => {
    if (!open) return
    let current = true
    let objectUrl = ""
    setAutomaticSize(undefined)
    setError("")
    setUrl("")
    setText("")
    async function load() {
      const result = await request(id)
      if (!current) return
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      if (office && !result.blob.type.startsWith("application/pdf")) {
        if (!result.blob.type.startsWith("text/plain")) {
          setError("未收到有效的文档预览，请重试")
          return
        }
        const value = await result.blob.text()
        if (current) setText(value)
      } else {
        if (result.pageSize) setAutomaticSize(fitPreview(result.pageSize, true))
        objectUrl = URL.createObjectURL(result.blob)
        setUrl(objectUrl)
      }
    }
    void load().catch(() => { if (current) setError("加载预览失败，请稍后重试") })
    return () => {
      current = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [open, id, extension, office, previewAttempt])

  const rows = extension === "xlsx" && text ? text.split("\n") : []
  const showTable = rows.length > 0 && rows.length <= 500 && text.length < 100_000
  const initialSize = !url && !text ? { width: 480, height: 320 } : automaticSize
  return (
    <>
      {buttonLabel ? (
        <Button type="button" variant="outline" size="xs" className="max-w-full"
          aria-label={buttonLabel.toLowerCase() === fileName.toLowerCase() + "." + extension ? "预览 " + buttonLabel : buttonLabel}
          onClick={() => setOpen(true)}>
          <Eye aria-hidden="true" />
          <span className="truncate">{buttonLabel}</span>
        </Button>
      ) : (
        <Button type="button" size="xs" variant="outline" aria-label={previewLabel ?? `预览 ${fileName}`} onClick={() => setOpen(true)}>
          <Eye className="size-3.5" aria-hidden="true" />
          预览
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent kind="preview"
          className="h-[86dvh] max-h-[calc(100dvh-1rem)] min-h-[min(320px,90dvh)] w-[94vw] max-w-[calc(100vw-1rem)] min-w-[min(420px,94vw)] grid-cols-1 grid-rows-[auto_minmax(0,1fr)] overflow-hidden transition-none sm:max-w-[calc(100vw-1rem)]"
          style={maximized ? { width: "100vw", height: "100dvh" } : size ?? initialSize}
        >
          <DialogHeader className="min-w-0">
            <div className="flex min-w-0 items-center gap-2 pr-9">
              <DialogTitle className="min-w-0 flex-1 truncate" data-hint={`${fileName}.${extension}`}>{fileName}.{extension}</DialogTitle>
              <Button type="button" variant="outline" size="xs" onClick={() => setMaximized(!maximized)}>
                {maximized ? "还原" : "最大化"}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <DialogDescription>{text ? "仅显示正文，查看完整排版请下载原件。" : office ? "ONLYOFFICE · 只读预览" : "文件预览"}</DialogDescription>
              {url && (office || extension === "pdf") && navigator.pdfViewerEnabled !== false && (
                <Button type="button" variant="outline" size="xs" onClick={() => setCompatibility(!compatibility)}>
                  {compatibility ? "浏览器阅读" : "兼容阅读"}
                </Button>
              )}
            </div>
          </DialogHeader>
          {error ? (
            <div className="flex flex-col items-center justify-center gap-3 text-center">
              <p role="alert" className="ly-body text-destructive">{error}</p>
              <Button type="button" size="sm" onClick={() => setPreviewAttempt((attempt) => attempt + 1)}>
                重新预览
              </Button>
            </div>
          ) :
            showTable ? (
              <div role="region" aria-label="文件内容" tabIndex={0} className="min-w-0 overflow-auto rounded-lg border">
                <table className="w-full border-collapse text-left ly-body"> {/* lanyun-ui-check-ignore 按源文件逐格展示制表符文档，保留单元格语义 */}
                  <tbody>
                    {rows.map((line, row) => (
                      <tr key={row} className="even:bg-muted/40">
                        {line.split("\t").map((value, column) => (
                          <td key={column} className="min-w-20 max-w-96 border px-3 py-2 align-top">
                            <div className="w-max max-w-80 whitespace-normal break-words">{value}</div>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : text ? (
              <pre className="min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-4 font-sans ly-body leading-7 [tab-size:8]">{text}</pre>
            ) : url && (office || extension === "pdf") ? (
              <PdfPreview url={url} fit={!!automaticSize} title={fileName} compatibility={compatibility}
                className="h-full min-h-0 w-full min-w-0 rounded-lg border data-[resizing]:pointer-events-none" resizing={resizing} />
            ) : url ? (
              <img
                src={url}
                alt={fileName}
                className="h-full min-h-0 w-full min-w-0 object-contain"
                onLoad={({ currentTarget }) => setAutomaticSize(fitPreview({
                  width: currentTarget.naturalWidth,
                  height: currentTarget.naturalHeight,
                }, false))}
              />
            ) : <p role="status">{office ? "正在生成文档预览…" : "正在加载预览…"}</p>}
          {!maximized && (
            <button
              type="button"
              aria-label="调整预览窗口大小"
              data-hint="拖动或按方向键调整大小，双击恢复默认"
              className="absolute bottom-0 right-0 size-6 touch-none cursor-nwse-resize text-muted-foreground hover:text-foreground focus-visible:ring-2"
              onPointerDown={(event) => {
                const box = event.currentTarget.parentElement
                if (!box || event.button !== 0 || !event.isPrimary) return
                dragStart.current = {
                  x: event.clientX, y: event.clientY,
                  width: box.offsetWidth, height: box.offsetHeight,
                }
                event.currentTarget.setPointerCapture(event.pointerId)
                setResizing(true)
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
                // 弹窗始终居中，两侧同步伸缩。
                const start = dragStart.current
                setSize({
                  width: Math.max(0, start.width + 2 * (event.clientX - start.x)),
                  height: Math.max(0, start.height + 2 * (event.clientY - start.y)),
                })
              }}
              onLostPointerCapture={() => setResizing(false)}
              onDoubleClick={() => setSize(undefined)}
              onKeyDown={(event) => {
                const box = event.currentTarget.parentElement
                if (!box || !event.key.startsWith("Arrow")) return
                event.preventDefault()
                const dx = event.key === "ArrowRight" ? 32 : event.key === "ArrowLeft" ? -32 : 0
                const dy = event.key === "ArrowDown" ? 32 : event.key === "ArrowUp" ? -32 : 0
                setSize({ width: box.offsetWidth + dx, height: box.offsetHeight + dy })
              }}
            >
              <span className="absolute bottom-1 right-1 size-3 rounded-br-sm border-b-2 border-r-2" />
            </button>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
