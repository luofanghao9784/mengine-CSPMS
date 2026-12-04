import { useEffect, useMemo, useState, type FormEvent } from "react"
import { Download, Eye, FileText, Folder, RotateCcw, Search, Trash2, Upload } from "lucide-react"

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

import { defaultKnowledgeApi } from "./knowledge-api"
import { KnowledgeUploadDialog } from "./knowledge-upload-dialog"
import {
  KNOWLEDGE_PUBLICATION_LABELS,
  type KnowledgeApi,
  type KnowledgeFileItem,
  type KnowledgeFolderNode,
  type KnowledgeScope,
} from "./types"

const PAGE_SIZE = 10
const COMPANY_MANAGE_PERMISSION = "company.knowledge.manage"
const PROJECT_UPLOAD_PERMISSION = "project.archive.upload"

export function formatKnowledgeDateTime(value: string): string {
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

export interface KnowledgePageProps {
  readonly mode: "company" | "project"
  readonly projectId?: string
  readonly permissions: ReadonlySet<string>
  readonly api?: KnowledgeApi
}

interface AppliedQuery {
  readonly from: string
  readonly to: string
  readonly keyword: string
}

const EMPTY_QUERY: AppliedQuery = { from: "", to: "", keyword: "" }

export function KnowledgePage({
  mode,
  projectId,
  permissions,
  api = defaultKnowledgeApi,
}: KnowledgePageProps) {
  const scope: KnowledgeScope = useMemo(
    () => (mode === "company" ? { kind: "company" } : { kind: "project", projectId: projectId ?? "" }),
    [mode, projectId],
  )
  const isCompany = mode === "company"
  const canUpload = permissions.has(
    isCompany ? COMPANY_MANAGE_PERMISSION : PROJECT_UPLOAD_PERMISSION,
  )

  const [folders, setFolders] = useState<readonly KnowledgeFolderNode[]>([])
  const [foldersError, setFoldersError] = useState<string | undefined>()
  const [activeFolder, setActiveFolder] = useState("")
  const [files, setFiles] = useState<readonly KnowledgeFileItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [filesState, setFilesState] = useState<"loading" | "ready" | "error">("loading")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [keyword, setKeyword] = useState("")
  const [applied, setApplied] = useState<AppliedQuery>(EMPTY_QUERY)
  const [refreshToken, setRefreshToken] = useState(0)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [detail, setDetail] = useState<KnowledgeFileItem | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeFileItem | null>(null)
  const [deleteStage, setDeleteStage] = useState<1 | 2>(1)
  const [deleting, setDeleting] = useState(false)
  const [actionError, setActionError] = useState<string | undefined>()

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      const result = await api.listFolders(scope, controller.signal)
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
  }, [api, scope, refreshToken])

  useEffect(() => {
    if (activeFolder.length === 0) return
    const controller = new AbortController()
    setFilesState("loading")
    void (async () => {
      const result = await api.listFiles({
        scope,
        folder: activeFolder,
        from: applied.from,
        to: applied.to,
        keyword: applied.keyword,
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
  }, [api, scope, activeFolder, applied, page, refreshToken])

  const loadState: ListLoadState =
    filesState === "loading"
      ? "loading"
      : filesState === "error"
        ? "error"
        : files.length === 0
          ? "empty"
          : "ready"

  const uploadFolderCode = useMemo(() => {
    const current = folders.find((folder) => folder.code === activeFolder && !folder.readOnly)
    if (current !== undefined) return current.code
    return folders.find((folder) => !folder.readOnly)?.code ?? ""
  }, [activeFolder, folders])

  const handleQuery = (event: FormEvent) => {
    event.preventDefault()
    setApplied({ from, to, keyword: keyword.trim() })
    setPage(1)
  }

  const handleReset = () => {
    setFrom("")
    setTo("")
    setKeyword("")
    setApplied(EMPTY_QUERY)
    setPage(1)
  }

  const handleDownload = async (file: KnowledgeFileItem) => {
    setActionError(undefined)
    const result = await api.download(scope, file.id)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    saveBlob(result.blob, `${file.fileName}.${file.extension}`)
    setDetail((current) =>
      current !== null && current.id === file.id
        ? { ...current, downloadCount: current.downloadCount + 1 }
        : current,
    )
    setRefreshToken((value) => value + 1)
  }

  const handlePreview = async (file: KnowledgeFileItem) => {
    setActionError(undefined)
    const result = await api.preview(scope, file.id)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    const url = URL.createObjectURL(result.blob)
    window.open(url, "_blank", "noopener,noreferrer")
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const handleView = async (file: KnowledgeFileItem) => {
    setActionError(undefined)
    setDetailLoading(true)
    try {
      const result = await api.detail(scope, file.id)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      setDetail(result.data)
    } finally {
      setDetailLoading(false)
    }
  }

  const handleDelete = async () => {
    if (deleteTarget === null) return
    setDeleting(true)
    setActionError(undefined)
    try {
      const result = await api.remove(scope, deleteTarget.id)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      setDeleteTarget(null)
      setDeleteStage(1)
      setDetail((current) => (current?.id === deleteTarget.id ? null : current))
      setRefreshToken((value) => value + 1)
    } finally {
      setDeleting(false)
    }
  }

  const openDelete = (file: KnowledgeFileItem) => {
    setActionError(undefined)
    setDeleteTarget(file)
    setDeleteStage(1)
  }

  const columns: ListColumn<KnowledgeFileItem>[] = [
    {
      id: "fileName",
      header: "文件名",
      render: (row) => (
        <div className="flex items-center gap-2">
          <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
          <span className="font-medium">{row.fileName}</span>
        </div>
      ),
    },
    { id: "uploader", header: "上传人员", render: (row) => row.uploadedByName },
    {
      id: "uploadedAt",
      header: "上传时间",
      render: (row) => <span className="tnum">{formatKnowledgeDateTime(row.uploadedAt)}</span>,
    },
    {
      id: "downloadCount",
      header: "下载量",
      className: "w-20",
      render: (row) => <span className="tnum">{row.downloadCount}</span>,
    },
    {
      id: "extension",
      header: "文件类型",
      className: "w-24",
      render: (row) => <span className="uppercase">{row.extension}</span>,
    },
    {
      id: "download",
      header: isCompany ? "原件" : "下载",
      className: "w-24",
      render: (row) => (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`下载 ${row.fileName}`}
          onClick={() => void handleDownload(row)}
        >
          <Download aria-hidden="true" />
          下载
        </Button>
      ),
    },
    {
      id: "actions",
      header: "操作",
      className: "w-44",
      render: (row) => (
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-label={`查看 ${row.fileName}`}
            onClick={() => void handleView(row)}
          >
            <Eye aria-hidden="true" />
            查看
          </Button>
          {row.canDelete ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`删除 ${row.fileName}`}
              onClick={() => openDelete(row)}
            >
              <Trash2 aria-hidden="true" />
              删除
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const title = isCompany ? "公司知识库" : "规范查询"
  const description = isCompany
    ? "公司知识库与项目规范查询共用同一套目录与文件，按目录查看和下载。"
    : "项目规范查询与公司知识库共用同一套目录与文件，上传固定归入「项目上报文件」。"

  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </header>

      {actionError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
        <aside aria-label="知识库目录" className="rounded-xl bg-card p-2 ring-1 ring-foreground/10">
          {foldersError ? (
            <p role="alert" className="px-2 py-3 text-xs text-destructive">
              目录加载失败：{foldersError}
            </p>
          ) : null}
          {folders.map((folder) => {
            const active = folder.code === activeFolder
            return (
              <button
                key={folder.code}
                type="button"
                aria-current={active ? "page" : undefined}
                className={`flex h-9 w-full items-center gap-2 rounded-lg pr-2 text-left text-sm transition-colors duration-150 ${
                  active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted"
                }`}
                onClick={() => {
                  setActiveFolder(folder.code)
                  setPage(1)
                }}
              >
                <Folder aria-hidden="true" className="ml-2 size-4 shrink-0" />
                <span className="truncate">{folder.name}</span>
                <span className="tnum ml-auto text-xs">{folder.count}</span>
              </button>
            )
          })}
        </aside>

        <div className="min-w-0">
          <ListPage
            loadState={loadState}
            columns={columns}
            rows={[...files]}
            pagination={{ page, pageSize: PAGE_SIZE, total, onPageChange: setPage }}
            emptyTitle="暂无数据"
            emptyDescription="当前目录与查询条件下没有知识库文件。"
            onRetry={() => setRefreshToken((value) => value + 1)}
            filters={
              <form
                aria-label="知识库查询"
                className="flex flex-wrap items-end gap-3 rounded-xl bg-card p-3 ring-1 ring-foreground/10"
                onSubmit={handleQuery}
              >
                <span className="pb-2 text-xs font-medium text-muted-foreground">查询时间：</span>
                <div className="space-y-1">
                  <Label htmlFor="knowledge-from">开始日期</Label>
                  <Input
                    id="knowledge-from"
                    type="date"
                    value={from}
                    onChange={(event) => setFrom(event.target.value)}
                  />
                </div>
                <span className="pb-2 text-xs text-muted-foreground">～</span>
                <div className="space-y-1">
                  <Label htmlFor="knowledge-to">结束日期</Label>
                  <Input
                    id="knowledge-to"
                    type="date"
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                  />
                </div>
                <div className="min-w-48 flex-1 space-y-1">
                  <Label htmlFor="knowledge-keyword">文件名</Label>
                  <Input
                    id="knowledge-keyword"
                    placeholder="输入文件名搜索"
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                  />
                </div>
                <Button type="submit" size="sm">
                  <Search aria-hidden="true" />
                  搜索
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={handleReset}>
                  <RotateCcw aria-hidden="true" />
                  重置
                </Button>
                {canUpload ? (
                  <Button type="button" size="sm" onClick={() => setUploadOpen(true)}>
                    <Upload aria-hidden="true" />
                    上传
                  </Button>
                ) : null}
              </form>
            }
          />
        </div>
      </div>

      <KnowledgeUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        scope={scope}
        folders={folders}
        defaultFolderCode={uploadFolderCode}
        api={api}
        onUploaded={(file) => {
          setActiveFolder(file.folderCode)
          setPage(1)
          setRefreshToken((value) => value + 1)
        }}
      />

      <Dialog open={detail !== null} onOpenChange={(open) => (open ? undefined : setDetail(null))}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>文件查看</DialogTitle>
            <DialogDescription>{detail?.fileName ?? ""}</DialogDescription>
          </DialogHeader>
          {detailLoading ? (
            <p className="text-xs text-muted-foreground">加载中…</p>
          ) : detail !== null ? (
            <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="text-muted-foreground">文件名</dt>
              <dd>{detail.fileName}</dd>
              <dt className="text-muted-foreground">公开方式</dt>
              <dd>
                <Badge variant="secondary">{KNOWLEDGE_PUBLICATION_LABELS[detail.publication]}</Badge>
              </dd>
              <dt className="text-muted-foreground">上传人</dt>
              <dd>{detail.uploadedByName}</dd>
              <dt className="text-muted-foreground">创建时间</dt>
              <dd className="tnum">{formatKnowledgeDateTime(detail.uploadedAt)}</dd>
              <dt className="text-muted-foreground">下载量</dt>
              <dd className="tnum">{detail.downloadCount}</dd>
              <dt className="text-muted-foreground">关键词</dt>
              <dd>{detail.keywords.length > 0 ? detail.keywords.join("、") : "—"}</dd>
            </dl>
          ) : null}
          <DialogFooter>
            {detail !== null && (detail.extension === "pdf" || detail.extension === "jpg") ? (
              <Button variant="outline" type="button" onClick={() => void handlePreview(detail)}>
                <Eye aria-hidden="true" />
                预览文件
              </Button>
            ) : null}
            {detail !== null ? (
              <Button type="button" onClick={() => void handleDownload(detail)}>
                <Download aria-hidden="true" />
                下载文件
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null)
            setDeleteStage(1)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除文件</DialogTitle>
            <DialogDescription>
              {deleteStage === 1
                ? `确定删除文件「${deleteTarget?.fileName ?? ""}」吗？`
                : "再次确认：删除后不可恢复，确定删除吗？"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {deleteStage === 1 ? (
              <>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    setDeleteTarget(null)
                    setDeleteStage(1)
                  }}
                >
                  取消
                </Button>
                <Button variant="destructive" type="button" onClick={() => setDeleteStage(2)}>
                  确定删除
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    setDeleteTarget(null)
                    setDeleteStage(1)
                  }}
                >
                  再想想
                </Button>
                <Button
                  variant="destructive"
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                >
                  确定删除
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}