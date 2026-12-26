import { FolderDirectory } from "@/components/business/folder-directory"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { Button as PrimaryButton, IconButton, SearchField, Stack, Toolbar, toast } from "@lanyun/ui"
import { DateRangeFilter, dateRangeLabel } from "@/components/list/date-range-filter"
import { PageHelp } from "@/components/ui/popover"
import { ArchivePreview, canPreviewFile } from "@/components/archive/archive-preview"
import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  Share2,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Folder,
  FolderOpen,
  Trash2,
  Upload,
} from "lucide-react"

import { BatchBar, ListPage } from "@/components/list"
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

import { PublicationDialog } from "./archive-publication"
import { PreviewCache } from "./preview-cache"
import { archiveDisplayName, defaultArchiveApi } from "./archive-api"
import { ArchiveUploadDialog, findFolderPath, leafFolderOptions } from "./archive-upload-dialog"
import type { ArchiveApi, ArchiveFileItem, ArchiveFolderNode } from "./types"

const PAGE_SIZE = 10
const UPLOAD_PERMISSION = "project.archive.upload"

export function formatArchiveDateTime(value: string, showSeconds = false): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: showSeconds ? "2-digit" : undefined,
    hourCycle: "h23",
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? ""
  const formatted = `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`
  return showSeconds ? `${formatted}:${part("second")}` : formatted
}

function publicationLabel(publication: ArchiveFileItem["publication"]): string {
  if (publication === "specific") return "特定"
  return publication === "public" ? "公开" : "内部"
}

export function saveBlob(blob: Blob, fileName: string): void {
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
  const [folderSearch, setFolderSearch] = useState("")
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
  const [sharingTarget, setSharingTarget] = useState<ArchiveFileItem | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ArchiveFileItem | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | undefined>()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [batchDownloading, setBatchDownloading] = useState(false)

  const canUpload = permissions.has(UPLOAD_PERMISSION)
  const canBatchDownload = permissions.has("project.archive.view")
  const defaultUploadFolder = useMemo(() => {
    const current = findFolderPath(folders, activeFolder)?.at(-1)
    return leafFolderOptions(current ? [current] : folders)[0]?.code ?? ""
  }, [activeFolder, folders])

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      const result = await api.listFolders(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setFolders(result.data.folders)
        setFoldersError(undefined)
        const requested = new URLSearchParams(window.location.search).get("folder")
        const path = requested ? findFolderPath(result.data.folders, requested) : null
        if (path && refreshToken === 0) {
          setExpandedFolders(new Set(path.slice(0, -1).map((node) => node.code)))
        }
        setActiveFolder((current) => current || path?.at(-1)?.code || result.data.folders[0]?.code || "")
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
        setFiles(result.data.items.map(file => ({ ...file, fileName: archiveDisplayName(file.fileName) })))
        setTotal(result.data.total)
        setFilesState("ready")
      } else {
        setFilesState("error")
      }
    })()
    return () => controller.abort()
  }, [api, projectId, activeFolder, applied, page, refreshToken])

  useEffect(() => {
    setPreviewId(null)
    setSelectedIds(new Set())
  }, [projectId, activeFolder, page, applied, refreshToken])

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
      id: "fileName",
      header: "文件名",
      render: (row) => (
        <div className="flex min-w-36 items-start gap-2 py-1">
          <FileText aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-1 whitespace-normal break-all">
            <span className="line-clamp-2 font-medium" title={`${row.fileName}.${row.extension}`}>{row.fileName}.{row.extension}</span>
            {row.remark && (
              <p className="line-clamp-2 ly-footnote text-muted-foreground" title={row.remark}>{row.remark}</p>
            )}
          </div>
        </div>
      ),
    },
    {
      id: "publication",
      header: "公开方式",
      className: "w-20",
      render: (row) => (
        <Badge variant={row.publication === "public" ? "outline" : "secondary"}>
          {publicationLabel(row.publication)}
        </Badge>
      ),
    },
    {
      id: "uploader",
      header: "上传人员 / 时间",
      className: "w-32",
      render: (row) => (
        <div className="space-y-1">
          <div className="max-w-40 whitespace-normal break-all">{row.uploadedByName}</div>
          <div className="tnum ly-footnote text-muted-foreground">{formatArchiveDateTime(row.uploadedAt, true)}</div>
        </div>
      ),
    },
    {
      id: "downloadCount",
      header: "下载量",
      className: "w-16",
      render: (row) => <span className="tnum">{String(row.downloadCount)}</span>,
    },
    {
      id: "actions",
      header: "操作",
      className: "w-20",
      render: (row) => (
        <ActionMenu keepMounted>
          {canPreviewFile(row.extension, row.folderCode) && (
            <ArchivePreview
              projectId={projectId}
              file={row}
              api={api}
              open={previewId === row.id}
              onOpenChange={(open) => setPreviewId(open ? row.id : null)}
            />
          )}
          <Button
            size="xs"
            variant="outline"
            aria-label={`下载 ${row.fileName}`}
            onClick={() => void handleDownload(row)}
          >
            <Download className="size-3.5" aria-hidden="true" />
            下载
          </Button>
          {row.canChangePublication && canUpload && (
            <Button size="xs" variant="outline" onClick={() => setSharingTarget(row)}
              aria-label={`调整范围 ${row.fileName}`}>
              <Share2 className="size-3.5" aria-hidden="true" />
              调整范围
            </Button>
          )}
          {row.canDelete && canUpload ? (
            <Button
              size="xs"
              variant="outline"
              aria-label={`删除 ${row.fileName}`}
              onClick={() => setDeleteTarget(row)}
            >
              <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
              删除
            </Button>
          ) : null}
        </ActionMenu>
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

  const keyword = folderSearch.trim().toLowerCase()
  // 搜索只临时展开命中的路径，清空后恢复原先的目录展开状态。
  const renderFolder = (folder: ArchiveFolderNode, showBranch = false): React.ReactNode => {
    const active = folder.code === activeFolder
    const hasChildren = folder.children !== undefined && folder.children.length > 0
    const matched = showBranch || folder.name.toLowerCase().includes(keyword)
    const expanded = keyword ? true : expandedFolders.has(folder.code)
    const children = expanded ? folder.children?.map((child) => renderFolder(child, matched)) : []
    if (!matched && !children?.some(Boolean)) return null
    return (
      <div key={folder.code}>
        <div className="flex items-center gap-1">
          {hasChildren ? (
            <IconButton
              size="sm"
              disabled={Boolean(keyword)}
              label={`${expanded ? "折叠目录" : "展开目录"} ${folder.name}`}
              aria-expanded={expanded}
              onClick={() => toggleFolder(folder.code)}
            >
              {expanded ? (
                <ChevronDown aria-hidden="true" className="size-3.5" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-3.5" />
              )}
            </IconButton>
          ) : (
            <span aria-hidden="true" className="size-7 shrink-0" />
          )}
          <button
            type="button"
            data-hint={folder.name}
            data-folder-choice=""
            aria-current={active ? "page" : undefined}
            className={`flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg pl-1 pr-2 text-sm transition-colors duration-150 ${
              active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted"
            }`}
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
            <span className="tnum ml-auto ly-footnote">{folder.count}</span>
          </button>
        </div>
        {hasChildren && expanded ? (
          <div className="pl-3">{children}</div>
        ) : null}
      </div>
    )
  }

  const directory = folders.map((folder) => renderFolder(folder))
  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      <h2 className="sr-only">资料归档</h2>

      {actionError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}

      <div className="archive-layout grid items-start gap-4 lg:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1fr)]">
        <FolderDirectory
          label="资料目录"
          current={foldersError ? undefined : findFolderPath(folders, activeFolder)?.at(-1)}
          className="min-w-0"
        >
          <Stack gap="sm">
            <Stack direction="row">
              <SearchField aria-label="搜索资料目录" placeholder="搜索资料目录" value={folderSearch}
                onChange={(event) => setFolderSearch(event.target.value)} />
            </Stack>
            {foldersError ? (
              <p role="alert" className="ly-footnote text-destructive">
                目录加载失败：{foldersError}
              </p>
            ) : null}
            <div className="lg:max-h-[calc(100dvh-10rem)] lg:overflow-y-auto">
              {directory}
              {keyword && !directory.some(Boolean) && <p role="status" className="ly-footnote">没有匹配的目录</p>}
            </div>
          </Stack>
        </FolderDirectory>

        <div className="min-w-0">
          <ListPage
            primaryColumn="fileName"
            loadState={loadState}
            columns={columns}
            canOpenRow={(row) => canPreviewFile(row.extension, row.folderCode)}
            onRowOpen={(row) => setPreviewId(row.id)}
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
            onRetry={() => setRefreshToken((value) => value + 1)}
            appliedFilters={{
              onClear: handleReset,
              items: [
                {
                  label: "日期",
                  value: dateRangeLabel(applied.from, applied.to),
                  remove: () => {
                    setFrom("")
                    setTo("")
                    setApplied({ ...applied, from: "", to: "" })
                    setPage(1)
                  },
                },
              ],
            }}
            filters={
              <form
                aria-label="资料查询"
                className="min-w-0"
                onSubmit={handleQuery}
              >
                <Toolbar className="page-toolbar"
                  actions={<>
                    <PageHelp>按目录归档项目资料，公开方式决定可见范围。</PageHelp>
                    {canBatchDownload && permissions.has("project.approval.decide") && <PreviewCache key={projectId} projectId={projectId} />}
                    {canUpload ? (
                      <PrimaryButton
                        variant="primary"
                        icon={<Upload size={14} strokeWidth={1.6} aria-hidden="true" />}
                        disabled={!defaultUploadFolder || Boolean(foldersError)}
                        onClick={() => setUploadOpen(true)}
                      >
                        上传资料
                      </PrimaryButton>
                    ) : null}
                  </>}
                >
                  <DateRangeFilter id="archive" from={from} to={to} setFrom={setFrom} setTo={setTo} />
                  <FilterActions onReset={handleReset} />
                </Toolbar>
              </form>
            }
          />
          <BatchBar
            selectedIds={selectedIds}
            onDeselectAll={() => setSelectedIds(new Set())}
            actions={[
              {
                id: "download",
                label: `批量下载（${selectedIds.size}）`,
                visible: canBatchDownload,
                loading: batchDownloading,
                onAction: handleBatchDownload,
              },
            ]}
          />
        </div>
      </div>

      {canUpload && uploadOpen && (
        <ArchiveUploadDialog
          open
          onOpenChange={setUploadOpen}
          projectId={projectId}
          folders={folders}
          defaultFolderCode={defaultUploadFolder}
          api={api}
          onUploaded={(file) => {
            toast(`已归档「${file.fileName}」`, { tone: "success" })
            const path = findFolderPath(folders, file.folderCode)
            if (path) {
              const parents = path.slice(0, -1).map((folder) => folder.code)
              setExpandedFolders((current) => new Set([...current, ...parents]))
            }
            setActiveFolder(file.folderCode)
            setPage(1)
            setRefreshToken((value) => value + 1)
          }}
        />
      )}

      {sharingTarget && (
        <PublicationDialog projectId={projectId} file={sharingTarget} api={api}
          onClose={() => setSharingTarget(null)}
          onSaved={() => {
            setSharingTarget(null)
            setRefreshToken((value) => value + 1)
          }} />
      )}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null)
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>确认删除资料？</DialogTitle>
            <DialogDescription>
              将删除「{deleteTarget?.fileName ?? ""}」的记录与服务器文件，删除后无法恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" type="button" disabled={deleting} onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="default"
              type="button"
              loading={deleting}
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