import { useCompactDetail } from "@/components/business/use-compact-detail"
import { FolderDirectory } from "@/components/business/folder-directory"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { OfficeEditButton } from "@/components/archive/office-editor"
import { openBlobPreview } from "@/lib/open-blob-preview"
import { DatePicker, DateRangePicker, Page, SearchField, Select, Toolbar } from "@lanyun/ui"
import { DateRangeFilter, dateRangeLabel } from "@/components/list/date-range-filter"
import { PageHelp } from "@/components/ui/popover"
import { FilePreview, isOfficeDocument } from "@/components/archive/archive-preview"
import { useEffect, useMemo, useState, type FormEvent } from "react"
import { Download, Eye, FileText, Folder, Trash2, Upload } from "lucide-react"

import { clampListPage, ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { formatKnowledgeDateTime, KnowledgeFileDetail } from "@/components/knowledge/knowledge-page"
import {
  type KnowledgeFileItem,
  type KnowledgeFolderNode,
} from "@/components/knowledge/types"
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

import { defaultPlatformKnowledgeApi, type PlatformKnowledgeApi } from "./platform-knowledge-api"
import { PlatformKnowledgeIssueDialog } from "./platform-knowledge-issue-dialog"
import { PlatformKnowledgeUploadDialog } from "./platform-knowledge-upload-dialog"

const PAGE_SIZE = 10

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

export interface PlatformKnowledgePageProps {
  readonly api?: PlatformKnowledgeApi
}

interface AppliedQuery {
  readonly from: string
  readonly to: string
  readonly keyword: string
}

const EMPTY_QUERY: AppliedQuery = { from: "", to: "", keyword: "" }

/**
 * F-92 平台知识管理库（规格 §6.12）。
 *
 * 目录、列表列、筛选、上传/删除/下载、详情与两步删除确认对齐立达平台页；
 * 视觉沿用公司级 ListPage / 弹窗与浅深色 token，不另做平台皮肤。
 */
export function PlatformKnowledgePage({ api = defaultPlatformKnowledgeApi }: PlatformKnowledgePageProps) {
  const [folders, setFolders] = useState<readonly KnowledgeFolderNode[]>([])
  const [foldersError, setFoldersError] = useState<string | undefined>()
  const [activeFolder, setActiveFolder] = useState(() =>
    new URLSearchParams(window.location.search).get("view") === "pending" ? "issued" : "",
  )
  const delivery = activeFolder === "issued"
  const compact = useCompactDetail(delivery)
  const [deliveryCount, setDeliveryCount] = useState(0)
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>([])
  const [company, setCompany] = useState("")
  const [range, setRange] = useState(delivery ? "pending" : "issued")
  const [files, setFiles] = useState<readonly KnowledgeFileItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [filesState, setFilesState] = useState<"loading" | "ready" | "error">("loading")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [keyword, setKeyword] = useState("")
  const [applied, setApplied] = useState<AppliedQuery>(EMPTY_QUERY)
  const [refreshToken, setRefreshToken] = useState(0)
  const [issueFile, setIssueFile] = useState<KnowledgeFileItem | null>(null)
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
      const result = await api.listFolders(controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setFolders(result.data.folders)
        setCompanies(result.data.delivery?.companies ?? [])
        setDeliveryCount(result.data.delivery?.total ?? 0)
        setFoldersError(undefined)
        setActiveFolder((current) =>
          current.length > 0 ? current : (result.data.folders[0]?.code ?? ""),
        )
      } else {
        setFoldersError(result.error.message)
      }
    })()
    return () => controller.abort()
  }, [api, refreshToken])

  useEffect(() => {
    if (activeFolder.length === 0) return
    const controller = new AbortController()
    setFilesState("loading")
    void (async () => {
      const result = await api.listFiles({
        folder: delivery ? range : activeFolder,
        ...(delivery && company && { tenantId: company }),
        from: applied.from,
        to: applied.to,
        keyword: applied.keyword,
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (result.ok) {
        const currentPage = clampListPage(page, result.data.total, PAGE_SIZE)
        if (delivery && page !== currentPage) {
          setPage(currentPage)
          return
        }
        setFiles(result.data.items)
        setTotal(result.data.total)
        setFilesState("ready")
      } else {
        setFilesState("error")
      }
    })()
    return () => controller.abort()
  }, [api, activeFolder, applied, page, refreshToken, delivery, range, company])

  const directory = delivery || deliveryCount
    ? [{ code: "issued", name: "发文跟进", count: deliveryCount, readOnly: true }, ...folders]
    : folders
  const loadState: ListLoadState =
    filesState === "loading"
      ? "loading"
      : filesState === "error"
        ? "error"
        : files.length === 0
          ? "empty"
          : "ready"

  const uploadFolderCode = useMemo(() => {
    const current = folders.find((folder) => folder.code === activeFolder)
    return current?.code ?? folders[0]?.code ?? ""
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
    setCompany("")
    setRange("issued")
    setPage(1)
  }

  const handleDownload = async (file: KnowledgeFileItem) => {
    setActionError(undefined)
    const result = await api.download(file.id)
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
    const result = await api.preview(file.id)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    openBlobPreview(result.blob)
  }

  const handleView = async (file: KnowledgeFileItem) => {
    setActionError(undefined)
    setDetailLoading(true)
    try {
      const result = await api.detail(file.id)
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
      const result = await api.remove(deleteTarget.id)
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

  const fileColumn: ListColumn<KnowledgeFileItem> = {
    id: "fileName",
    header: "文件名",
    render: (row) => (
      <div className="flex items-center gap-2">
        <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium" title={row.fileName}>{row.fileName}</span>
      </div>
    ),
  }
  const columns: ListColumn<KnowledgeFileItem>[] = delivery ? [
    fileColumn,
    {
      id: "receipt", header: "阅读回执",
      render: ({ issue }) => {
        if (!issue) return "—"
        if (!issue.active) return "已撤回"
        if (issue.confirmed != null) return issue.confirmed ? "已读" : "未读"
        return <span className={issue.due ? "text-destructive" : undefined}>已读 {issue.read} / {issue.total}</span>
      },
    },
    { id: "sentAt", header: "送达时间", className: "ly-num ly-r text-right",
      render: (row) => row.issue?.sentAt ? formatKnowledgeDateTime(row.issue.sentAt) : "—" },
    { id: "dueOn", header: company ? "确认截止" : "最早确认截止", className: "ly-num ly-r text-right",
      render: (row) => row.issue?.dueOn ?? "—" },
    { id: "reviewOn", header: "下次跟进", className: "ly-num ly-r text-right",
      render: (row) => row.issue?.reviewOn ?? "—" },
  ] : [
    fileColumn,
    {
      id: "extension",
      header: "文件类型",
      className: "w-24",
      render: (row) => <span className="uppercase">{row.extension}</span>,
    },
    { id: "uploader", header: "上传人员", render: (row) => row.uploadedByName },
    {
      id: "uploadedAt",
      header: "上传时间",
      className: "ly-num ly-r text-right",
      render: (row) => <span className="tnum">{formatKnowledgeDateTime(row.uploadedAt)}</span>,
    },
    {
      id: "downloadCount",
      header: "下载量",
      className: "w-20",
      render: (row) => <span className="tnum">{row.downloadCount}</span>,
    },
    {
      id: "actions",
      header: "操作",
      className: "w-20",
      render: (row) => (
        <ActionMenu keepMounted>
          <OfficeEditButton compact path="/platform/office" fileId={row.id}
            name={row.fileName + "." + row.extension} onSaved={() => setRefreshToken(value => value + 1)} />
          {isOfficeDocument(row.extension) && <FilePreview file={row} load={(id) => api.preview(id)} />}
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
          {api.issues && row.folderCode !== "kb270" && (
            <Button size="xs" variant="outline" onClick={() => setIssueFile(row)}>
              {row.issue ? "发文记录" : "定向发文"}
            </Button>
          )}
          {row.canDelete && <Button
            size="xs"
            variant="outline"
            aria-label={`删除 ${row.fileName}`}
            onClick={() => openDelete(row)}
          >
            <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
            删除
          </Button>}
        </ActionMenu>
      ),
    },
  ]

  return (
    <Page bg="surface" layout="fill">
      <h2 className="sr-only">平台知识管理库</h2>

      {actionError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
        <FolderDirectory
          label="平台知识库目录"
          current={foldersError ? undefined : directory.find((folder) => folder.code === activeFolder)}
          className="rounded-xl bg-card p-2 ring-1 ring-foreground/10"
        >
          {foldersError ? (
            <p role="alert" className="px-2 py-3 ly-footnote text-destructive">
              目录加载失败：{foldersError}
            </p>
          ) : null}
          {directory.map((folder) => {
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
                  if (delivery && folder.code !== "issued") {
                    window.history.replaceState(window.history.state, "", window.location.pathname)
                  }
                  if (delivery !== (folder.code === "issued")) handleReset()
                  setActiveFolder(folder.code)
                  setPage(1)
                }}
              >
                <Folder aria-hidden="true" className="ml-2 size-4 shrink-0" />
                <span className="truncate">{folder.name}</span>
                <span className="tnum ml-auto ly-footnote">{folder.count}</span>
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
            onRowOpen={delivery && api.issues ? setIssueFile : handleView}
            pagination={{ page, pageSize: PAGE_SIZE, total, onPageChange: setPage }}
            emptyTitle={delivery ? (range === "follow" ? "暂无待跟进文件" : range === "pending" ? "暂无待回执文件" : "暂无有效发文") : "暂无数据"}
            emptyDescription={delivery ? undefined : "当前目录与查询条件下没有平台知识库文件。"}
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
              <Toolbar className="page-toolbar"
                actions={!delivery && <>
                  <PageHelp>国标目录对所有公司共享。其他目录可在文件详情中指定接收公司。</PageHelp>
                  <div>
                    <Button type="button" size="sm" onClick={() => setUploadOpen(true)}>
                      <Upload aria-hidden="true" />
                      上传
                    </Button>
                  </div>
                </>}
              >
                <form
                  aria-label="平台知识库查询"
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={handleQuery}
                >
                  {delivery && <>
                    <Select label="回执状态" value={range} onChange={(value) => { setRange(value); setPage(1) }}
                      options={[{ value: "issued", label: "全部有效发文" }, { value: "pending", label: "待回执" }, { value: "follow", label: "待跟进" }]} />
                    <Select label="接收公司" value={company} className="max-w-56" onChange={(value) => { setCompany(value); setPage(1) }}
                      options={[{ value: "", label: "全部接收公司" }, ...companies.map((item) => ({ value: item.id, label: item.name }))]} />
                  </>}
                  {delivery && compact && <>
                    <DatePicker variant="pill" label="开始日期" placeholder="开始日期" value={from || null} max={to || undefined}
                      onChange={(value) => setFrom(value ?? "")} clearable />
                    <DatePicker variant="pill" label="结束日期" placeholder="结束日期" value={to || null} min={from || undefined}
                      onChange={(value) => setTo(value ?? "")} clearable />
                  </>}
                  {delivery && !compact && (
                    <DateRangePicker label="送达日期" placeholder="送达日期" variant="pill" clearable
                      value={from && to ? [from, to] : null}
                      onChange={(dates) => { setFrom(dates?.[0] ?? ""); setTo(dates?.[1] ?? "") }} />
                  )}
                  {!delivery && <DateRangeFilter id="platform-knowledge" from={from} to={to} setFrom={setFrom} setTo={setTo} />}
                  <div className="min-w-36 flex-1 space-y-1">
                    <Label htmlFor="platform-knowledge-keyword">文件名</Label>
                    <SearchField aria-label={undefined}
                      id="platform-knowledge-keyword"
                      placeholder="输入文件名搜索"
                      value={keyword}
                      onChange={(event) => setKeyword(event.target.value)}
                    />
                  </div>
                  <FilterActions onReset={handleReset} />
                </form>
              </Toolbar>
            }
          />
        </div>
      </div>

      {issueFile && api.issues && (
        <PlatformKnowledgeIssueDialog company={delivery ? company : ""} api={api.issues} file={issueFile} saveBlob={saveBlob}
          onClose={() => setIssueFile(null)}
          onSaved={() => {
            setIssueFile(null)
            setRefreshToken((value) => value + 1)
          }} />
      )}
      <PlatformKnowledgeUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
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
            {detail && api.issues && detail.folderCode !== "kb270" && (
              <Button variant="outline" onClick={() => { setDetail(null); setIssueFile(detail) }}>
                {detail.issue ? "发文记录" : "定向发文"}
              </Button>
            )}
            <ActionMenu keepMounted>
              {detail && isOfficeDocument(detail.extension) && <OfficeEditButton path="/platform/office" fileId={detail.id}
                name={detail.fileName + "." + detail.extension} onSaved={() => {
                  setRefreshToken(value => value + 1)
                  void handleView(detail)
                }} />}
              {detail && isOfficeDocument(detail.extension) && (
                <FilePreview file={detail} buttonLabel="预览文件" load={(id) => api.preview(id)} />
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
            </ActionMenu>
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