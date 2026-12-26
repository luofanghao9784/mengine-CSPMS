import { FolderDirectory } from "@/components/business/folder-directory"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { DetailGrid } from "@/components/business/detail-grid"
import { OfficeEditButton } from "@/components/archive/office-editor"
import { openBlobPreview } from "@/lib/open-blob-preview"
import { Page, SearchField, Section, Tag, Toolbar } from "@lanyun/ui"
import { DateRangeFilter, dateRangeLabel } from "@/components/list/date-range-filter"
import { PageHelp } from "@/components/ui/popover"
import { FilePreview, isOfficeDocument } from "@/components/archive/archive-preview"
import { useEffect, useMemo, useState, type FormEvent } from "react"
import { Download, Eye, FileText, Folder, Trash2, Upload } from "lucide-react"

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

export function KnowledgeFileDetail({ file }: { file: KnowledgeFileItem }) {
  if (file.receipt) {
    return (
      <Section title={file.fileName} meta={`第 ${file.receipt.version} 版`} className="break-all">
        <DetailGrid items={[
          { label: "文件", value: file.originalName, wide: true },
          { label: "发文人", value: file.uploadedByName },
          { label: "发文时间", value: formatKnowledgeDateTime(file.uploadedAt) },
          ...(file.receipt.dueOn ? [{ label: "确认截止", value: file.receipt.dueOn }] : []),
          { label: "公司回执", value: file.receipt.readAt
            ? `${file.receipt.readerName} · ${formatKnowledgeDateTime(file.receipt.readAt)} 已读` : "未确认", wide: true },
        ]} />
      </Section>
    )
  }
  return (
    <Section title={file.fileName} meta={file.extension.toUpperCase()} className="[overflow-wrap:anywhere]">
      <DetailGrid items={[
        { label: "公开方式", value: <Badge variant="secondary">{KNOWLEDGE_PUBLICATION_LABELS[file.publication] ?? file.publication}</Badge> },
        { label: "上传人", value: file.uploadedByName },
        { label: "创建时间", value: formatKnowledgeDateTime(file.uploadedAt) },
        { label: "下载量", value: file.downloadCount },
        { label: "关键词", value: file.keywords.join("、"), wide: true },
      ]} />
    </Section>
  )
}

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
  const [folderSearch, setFolderSearch] = useState("")
  const [activeFolder, setActiveFolder] = useState("")
  const inbox = isCompany && activeFolder === "platform-inbox"
  const [acknowledging, setAcknowledging] = useState(false)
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
          result.data.folders.some((item) => item.code === current) ? current : (result.data.folders[0]?.code ?? ""),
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

  function reportFileError(file: KnowledgeFileItem, message: string) {
    setActionError(message)
    if (file.receipt) {
      setDetail((current) => current?.id === file.id ? null : current)
      setRefreshToken((value) => value + 1)
    }
  }

  const handleDownload = async (file: KnowledgeFileItem) => {
    setActionError(undefined)
    const result = await api.download(scope, file.id)
    if (!result.ok) return reportFileError(file, result.error.message)
    saveBlob(result.blob, file.receipt ? file.originalName : `${file.fileName}.${file.extension}`)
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
    if (!result.ok) return reportFileError(file, result.error.message)
    openBlobPreview(result.blob)
  }

  const handleView = async (file: KnowledgeFileItem) => {
    setActionError(undefined)
    setDetailLoading(true)
    try {
      const result = await api.detail(scope, file.id)
      if (!result.ok) return reportFileError(file, result.error.message)
      setDetail(result.data)
    } finally {
      setDetailLoading(false)
    }
  }

  async function acknowledge() {
    if (!detail?.receipt || !isCompany || !canUpload || !api.acknowledge || acknowledging) return
    setAcknowledging(true)
    setActionError(undefined)
    try {
      const result = await api.acknowledge(detail.id)
      if (!result.ok) setActionError(result.error.message)
      setDetail(null)
      setRefreshToken((value) => value + 1)
    } finally {
      setAcknowledging(false)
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
          <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="line-clamp-2 min-w-0 font-medium" title={row.fileName}>{row.fileName}</span>
          {row.receipt && <span className="ly-footnote text-muted-foreground">第 {row.receipt.version} 版
            {row.receipt.dueOn && !row.receipt.readAt && ` · ${row.receipt.dueOn} 截止`}</span>}
        </div>
      ),
    },
    {
      id: "extension",
      header: "文件类型",
      className: "w-24",
      render: (row) => <span className="uppercase">{row.extension}</span>,
    },
    { id: "uploader", header: inbox ? "发文人" : "上传人员", render: (row) => row.uploadedByName },
    {
      id: "uploadedAt",
      header: inbox ? "发文时间" : "上传时间",
      className: "ly-num ly-r text-right",
      render: (row) => <span className="tnum">{formatKnowledgeDateTime(row.uploadedAt)}</span>,
    },
    {
      id: "downloadCount",
      header: inbox ? "公司回执" : "下载量",
      className: "w-20",
      render: (row) => row.receipt
        ? <Tag tone={row.receipt.readAt ? "green" : row.receipt.overdue ? "red" : "amber"}>
            {row.receipt.readAt ? "已读" : row.receipt.overdue ? "已逾期" : "待确认"}
          </Tag>
        : <span className="tnum">{row.downloadCount}</span>,
    },
    {
      id: "actions",
      header: "操作",
      className: "w-20",
      render: (row) => (
        <ActionMenu keepMounted>
          {row.canDelete && <OfficeEditButton compact path={isCompany ? "/company/office" : "/projects/" + projectId + "/office/knowledge"} fileId={row.id}
            name={row.fileName + "." + row.extension} onSaved={() => setRefreshToken(value => value + 1)} />}
          {isOfficeDocument(row.extension) && <FilePreview file={row} load={(id) => api.preview(scope, id)} />}
          <Button
            size="xs"
            variant="outline"
            aria-label={`下载 ${row.fileName}`}
            onClick={() => void handleDownload(row)}
          >
            <Download className="size-3.5" aria-hidden="true" />
            下载
          </Button>
          <Button
            size="xs"
            variant="outline"
            aria-label={`查看 ${row.fileName}`}
            onClick={() => void handleView(row)}
          >
            <Eye className="size-3.5" aria-hidden="true" />
            查看
          </Button>
          {row.canDelete ? (
            <Button
              size="xs"
              variant="outline"
              aria-label={`删除 ${row.fileName}`}
              onClick={() => openDelete(row)}
            >
              <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
              删除
            </Button>
          ) : null}
        </ActionMenu>
      ),
    },
  ]

  const title = isCompany ? "公司知识库" : "规范查询"
  const description = isCompany
    ? "平台来文由公司管理员确认已读。其余目录与项目规范查询共享。"
    : "此处可查看公司共享文件，上传的文件归入「项目上报文件」。"

  const visibleFolders = isCompany ? folders : folders.filter((folder) =>
    folder.name.toLowerCase().includes(folderSearch.trim().toLowerCase()),
  )
  return (
    <Page bg="surface" layout="fill">
      <h2 className="sr-only">{title}</h2>

      {actionError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
        <FolderDirectory
          label="知识库目录"
          current={foldersError ? undefined : folders.find((folder) => folder.code === activeFolder)}
          className="rounded-xl bg-card p-2 ring-1 ring-foreground/10"
        >
          {foldersError ? (
            <p role="alert" className="px-2 py-3 ly-footnote text-destructive">
              目录加载失败：{foldersError}
            </p>
          ) : null}
          {!isCompany && (
            <SearchField aria-label="搜索规范目录" placeholder="搜索规范目录" className="mb-2 w-full"
              value={folderSearch} onChange={(event) => setFolderSearch(event.target.value)} />
          )}
          {!isCompany && folderSearch.trim() && !visibleFolders.length && (
            <p role="status" className="ly-footnote">没有匹配的目录</p>
          )}
          {visibleFolders.map((folder) => {
            const active = folder.code === activeFolder
            return (
              <button
                key={folder.code}
                type="button"
                data-folder-choice=""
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
                <span className="tnum ml-auto ly-footnote">{folder.unread ? `${folder.unread} 待确认` : folder.count}</span>
              </button>
            )
          })}
        </FolderDirectory>

        <div className="min-w-0">
          <ListPage
            primaryColumn="fileName"
            loadState={loadState}
            columns={columns}
            rows={[...files]}
            onRowOpen={handleView}
            pagination={{ page, pageSize: PAGE_SIZE, total, onPageChange: setPage }}
            emptyTitle="暂无数据"
            emptyDescription="当前目录与查询条件下没有知识库文件。"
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
                {
                  label: "文件名",
                  value: applied.keyword,
                  remove: () => {
                    setKeyword("")
                    setApplied({ ...applied, keyword: "" })
                    setPage(1)
                  },
                },
              ],
            }}
            filters={
              <form
                aria-label="知识库查询"
                className="min-w-0"
                onSubmit={handleQuery}
              >
                <Toolbar className="page-toolbar"
                  actions={<>
                    <PageHelp>{description}</PageHelp>
                    {canUpload && !inbox ? (
                      <Button type="button" size="sm" onClick={() => setUploadOpen(true)}>
                        <Upload aria-hidden="true" />
                        上传
                      </Button>
                    ) : null}
                  </>}
                >
                  <DateRangeFilter id="knowledge" from={from} to={to} setFrom={setFrom} setTo={setTo} />
                  <div className="min-w-48 flex-1 space-y-1">
                    <Label htmlFor="knowledge-keyword">文件名</Label>
                    <SearchField aria-label={undefined}
                      id="knowledge-keyword"
                      placeholder="输入文件名搜索"
                      value={keyword}
                      onChange={(event) => setKeyword(event.target.value)}
                    />
                  </div>
                  <FilterActions onReset={handleReset} />
                </Toolbar>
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

      <Dialog open={detail !== null} onOpenChange={(open) => { if (!open && !acknowledging) setDetail(null) }}>
        <DialogContent kind="detail" closeLabel="关闭面板">
          <DialogHeader>
            <DialogTitle>文件查看</DialogTitle>
          </DialogHeader>
          {detailLoading ? (
            <p className="ly-footnote text-muted-foreground">加载中…</p>
          ) : detail !== null ? (
            <KnowledgeFileDetail file={detail} />
          ) : null}
          <DialogFooter className="flex-wrap">
            {detail?.receipt ? (
              <>
                {isOfficeDocument(detail.extension) && (
                  <FilePreview file={detail} buttonLabel="预览文件" load={(id) => api.preview(scope, id)} />
                )}
                {(detail.extension === "pdf" || detail.extension === "jpg") && (
                  <Button variant="outline" onClick={() => void handlePreview(detail)}>预览文件</Button>
                )}
                <Button variant="outline" onClick={() => void handleDownload(detail)}>下载文件</Button>
                {isCompany && canUpload && !detail.receipt.readAt && api.acknowledge && (
                  <Button loading={acknowledging} onClick={() => void acknowledge()}>确认已读</Button>
                )}
              </>
            ) : <ActionMenu keepMounted>
              {detail && detail.canDelete && isOfficeDocument(detail.extension) && <OfficeEditButton path={isCompany ? "/company/office" : "/projects/" + projectId + "/office/knowledge"} fileId={detail.id}
                name={detail.fileName + "." + detail.extension} onSaved={() => {
                  setRefreshToken(value => value + 1)
                  void handleView(detail)
                }} />}
              {detail && isOfficeDocument(detail.extension) && (
                <FilePreview file={detail} buttonLabel="预览文件" load={(id) => api.preview(scope, id)} />
              )}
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
            </ActionMenu>}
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
        <DialogContent kind="alert">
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
                  variant="outline"
                  type="button"
                  onClick={() => {
                    setDeleteTarget(null)
                    setDeleteStage(1)
                  }}
                >
                  取消
                </Button>
                <Button variant="default" type="button" onClick={() => setDeleteStage(2)}>
                  确定删除
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => {
                    setDeleteTarget(null)
                    setDeleteStage(1)
                  }}
                >
                  再想想
                </Button>
                <Button
                  variant="default"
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
    </Page>
  )
}