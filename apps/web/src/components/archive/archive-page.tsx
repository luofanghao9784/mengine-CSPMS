import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react"

import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

import { defaultArchiveApi } from "./archive-api"
import { ArchiveUploadDialog, leafFolderOptions } from "./archive-upload-dialog"
import type { ArchiveApi, ArchiveFileItem, ArchiveFolderNode } from "./types"

const PAGE_SIZE = 10
const UPLOAD_PERMISSION = "project.archive.upload"

export function formatArchiveDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? ""
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`
}

export function shortArchiveFileId(id: string): string {
  return id.slice(0, 8)
}

function publicationLabel(publication: ArchiveFileItem["publication"]): string {
  return publication === "public" ? "公开" : "内部"
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.rel = "noopener"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export interface ArchivePageProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: ArchiveApi
}

interface AppliedRange {
  readonly from: string
  readonly to: string
}

const EMPTY_RANGE: AppliedRange = { from: "", to: "" }

export function ArchivePage({ projectId, permissions, api = defaultArchiveApi }: ArchivePageProps) {
  const [folders, setFolders] = useState<readonly ArchiveFolderNode[]>([])
  const [foldersError, setFoldersError] = useState<string | undefined>()
  const [activeFolder, setActiveFolder] = useState("")
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set())
  const [files, setFiles] = useState<readonly ArchiveFileItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [filesState, setFilesState] = useState<"loading" | "ready" | "error">("loading")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [applied, setApplied] = useState<AppliedRange>(EMPTY_RANGE)
  const [refreshToken, setRefreshToken] = useState(0)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ArchiveFileItem | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [actionError, setActionError] = useState<string | undefined>()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [batchDownloading, setBatchDownloading] = useState(false)

  const canUpload = permissions.has(UPLOAD_PERMISSION)
  const canBatchDownload = permissions.has("project.archive.view")
  const leafOptions = useMemo(() => leafFolderOptions(folders), [folders])
  const defaultUploadFolder = useMemo(() => {
    const current = leafOptions.find((option) => option.code === activeFolder)
    return current?.code ?? leafOptions[0]?.code ?? ""
  }, [activeFolder, leafOptions])

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      const result = await api.listFolders(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setFolders(result.data.folders)
        setFoldersError(undefined)
        setActiveFolder((current) =>
          current.length > 0 ? current : (result.data.folders[0]?.code ?? ""),
        )
      } else {
        setFoldersError(result.error.message)
      }
    })()
    return () => controller.abort()
  }, [api, projectId, refreshToken])

  useEffect(() => {
    if (activeFolder.length === 0) return
    const controller = new AbortController()
    setFilesState("loading")
    void (async () => {
      const result = await api.listFiles({
        projectId,
        folder: activeFolder,
        from: applied.from,
        to: applied.to,
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (result.ok) {
        setFiles(result.data.items)
        setTotal(result.data.total)
        setFilesState("ready")
      } else {
        setFilesState("error")
      }
    })()
    return () => controller.abort()
  }, [api, projectId, activeFolder, applied, page, refreshToken])

  useEffect(() => {
    setSelectedIds(new Set())
  }, [activeFolder, page, applied, refreshToken])

  const loadState: ListLoadState =
    filesState === "loading"
      ? "loading"
      : filesState === "error"
        ? "error"
        : files.length === 0
          ? "empty"
          : "ready"

  const handleQuery = (event: FormEvent) => {
    event.preventDefault()
    setApplied({ from, to })
    setPage(1)
  }

  const handleReset = () => {
    setFrom("")
    setTo("")
    setApplied(EMPTY_RANGE)
    setPage(1)
  }

  const handleDownload = async (file: ArchiveFileItem) => {
    setActionError(undefined)
    const result = await api.download(projectId, file.id)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    saveBlob(result.blob, `${file.fileName}.${file.extension}`)
  }

  const handlePreview = async (file: ArchiveFileItem) => {
    setActionError(undefined)
    const result = await api.preview(projectId, file.id)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    const url = URL.createObjectURL(result.blob)
    window.open(url, "_blank", "noopener,noreferrer")
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const handleBatchDownload = async () => {
    setActionError(undefined)
    const fileIds = [...selectedIds]
    if (fileIds.length === 0) return
    setBatchDownloading(true)
    try {
      const result = await api.batchDownload(projectId, fileIds)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      saveBlob(result.blob, result.fileName)
      setSelectedIds(new Set())
    } finally {
      setBatchDownloading(false)
    }
  }

  const handleDelete = async () => {
    if (deleteTarget === null) return
    setDeleting(true)
    setActionError(undefined)
    try {
      const result = await api.remove(projectId, deleteTarget.id)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      setDeleteTarget(null)
      setRefreshToken((value) => value + 1)
    } finally {
      setDeleting(false)
    }
  }

  const columns: ListColumn<ArchiveFileItem>[] = [
    {
      id: "id",
      header: "ID",
      className: "w-24",
      render: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{shortArchiveFileId(row.id)}</span>
      ),
    },
    {
      id: "fileName",
      header: "文件名",
      render: (row) => (
        <div className="flex items-center gap-2">
          <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
          <span className="font-medium">{row.fileName}</span>
          <span className="text-xs text-muted-foreground">{row.extension}</span>
        </div>
      ),
    },
    { id: "uploader", header: "上传人员", render: (row) => row.uploadedByName },
    {
      id: "uploadedAt",
      header: "上传时间",
      render: (row) => <span className="tnum">{formatArchiveDateTime(row.uploadedAt)}</span>,
    },
    {
      id: "downloadCount",
      header: "下载量",
      className: "w-20",
      render: (row) => <span className="tnum">{String(row.downloadCount)}</span>,
    },
    {
      id: "publication",
      header: "公开方式",
      render: (row) => (
        <Badge variant={row.publication === "public" ? "outline" : "secondary"}>
          {publicationLabel(row.publication)}
        </Badge>
      ),
    },
    {
      id: "actions",
      header: "操作",
      className: "w-56",
      render: (row) => (
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-label={`下载 ${row.fileName}`}
            onClick={() => void handleDownload(row)}
          >
            <Download aria-hidden="true" />
            下载
          </Button>
          {row.extension === "pdf" || row.extension === "jpg" ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`预览 ${row.fileName}`}
              onClick={() => void handlePreview(row)}
            >
              <Eye aria-hidden="true" />
              预览
            </Button>
          ) : null}
          {row.canDelete && canUpload ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`删除 ${row.fileName}`}
              onClick={() => setDeleteTarget(row)}
            >
              <Trash2 aria-hidden="true" />
              删除
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const toggleFolder = (code: string) => {
    setExpandedFolders((current) => {
      const next = new Set(current)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  const renderFolder = (folder: ArchiveFolderNode, depth: number) => {
    const active = folder.code === activeFolder
    const hasChildren = folder.children !== undefined && folder.children.length > 0
    const expanded = expandedFolders.has(folder.code)
    return (
      <div key={folder.code}>
        <div className="flex items-center gap-0.5">
          {hasChildren ? (
            <button
              type="button"
              aria-label={`${expanded ? "折叠目录" : "展开目录"} ${folder.name}`}
              aria-expanded={expanded}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted"
              onClick={() => toggleFolder(folder.code)}
            >
              {expanded ? (
                <ChevronDown aria-hidden="true" className="size-3.5" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-3.5" />
              )}
            </button>
          ) : (
            <span aria-hidden="true" className="size-7 shrink-0" />
          )}
          <button
            type="button"
            aria-current={active ? "page" : undefined}
            className={`flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg pr-2 text-sm transition-colors duration-150 ${
              active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted"
            }`}
            style={{ paddingLeft: `${depth * 12 + 4}px` }}
            onClick={() => {
              setActiveFolder(folder.code)
              setPage(1)
            }}
          >
            {active ? (
              <FolderOpen aria-hidden="true" className="size-4 shrink-0" />
            ) : (
              <Folder aria-hidden="true" className="size-4 shrink-0" />
            )}
            <span className="truncate">{folder.name}</span>
            <span className="tnum ml-auto text-xs">{folder.count}</span>
          </button>
        </div>
        {hasChildren && expanded ? (
          <div>{folder.children?.map((child) => renderFolder(child, depth + 1))}</div>
        ) : null}
      </div>
    )
  }

  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">资料归档</h2>
          <p className="text-xs text-muted-foreground">按目录归档项目资料，公开方式决定可见范围。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canBatchDownload ? (
            <Button
              type="button"
              variant="outline"
              disabled={selectedIds.size === 0 || batchDownloading}
              onClick={() => void handleBatchDownload()}
            >
              <Download aria-hidden="true" />
              批量下载{selectedIds.size > 0 ? `（${selectedIds.size}）` : ""}
            </Button>
          ) : null}
          {canUpload ? (
            <Button type="button" onClick={() => setUploadOpen(true)}>
              <Upload aria-hidden="true" />
              上传资料
            </Button>
          ) : null}
        </div>
      </header>

      {actionError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
        <aside aria-label="资料目录" className="rounded-xl bg-card p-2 ring-1 ring-foreground/10">
          {foldersError ? (
            <p role="alert" className="px-2 py-3 text-xs text-destructive">
              目录加载失败：{foldersError}
            </p>
          ) : null}
          {folders.map((folder) => renderFolder(folder, 0))}
        </aside>

        <div className="min-w-0">
          <ListPage
            loadState={loadState}
            columns={columns}
            rows={[...files]}
            selectable={canBatchDownload}
            selectedIds={selectedIds}
            onSelectedIdsChange={setSelectedIds}
            pagination={{
              page,
              pageSize: PAGE_SIZE,
              total,
              onPageChange: setPage,
            }}
            emptyTitle="暂无资料"
            emptyDescription="当前目录与查询时间下没有可见的资料文件。"
            onRetry={() => setRefreshToken((value) => value + 1)}
            filters={
              <form
                aria-label="资料查询"
                className="flex flex-wrap items-end gap-3 rounded-xl bg-card p-3 ring-1 ring-foreground/10"
                onSubmit={handleQuery}
              >
                <span className="pb-2 text-xs font-medium text-muted-foreground">查询时间</span>
                <div className="space-y-1">
                  <Label htmlFor="archive-from">开始日期</Label>
                  <Input
                    id="archive-from"
                    type="date"
                    value={from}
                    onChange={(event) => setFrom(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="archive-to">结束日期</Label>
                  <Input
                    id="archive-to"
                    type="date"
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                  />
                </div>
                <Button type="submit" size="sm">
                  <Search aria-hidden="true" />
                  查询
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={handleReset}>
                  <RotateCcw aria-hidden="true" />
                  重置
                </Button>
              </form>
            }
          />
        </div>
      </div>

      <ArchiveUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        projectId={projectId}
        folders={folders}
        defaultFolderCode={defaultUploadFolder}
        api={api}
        onUploaded={(file) => {
          setActiveFolder(file.folderCode)
          setPage(1)
          setRefreshToken((value) => value + 1)
        }}
      />

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除资料？</DialogTitle>
            <DialogDescription>
              将删除「{deleteTarget?.fileName ?? ""}」的记录与服务器文件，删除后无法恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" type="button" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              type="button"
              disabled={deleting}
              onClick={() => void handleDelete()}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}