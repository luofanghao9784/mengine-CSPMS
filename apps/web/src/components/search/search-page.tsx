import { archiveDisplayName } from "@/components/archive/archive-api"
import { ActionMenu } from "@/components/business/action-menu"
import { OfficeEditButton } from "@/components/archive/office-editor"
import { SearchField, Segmented, Toolbar } from "@lanyun/ui"
import { FilterSummary } from "@/components/list/filter-summary"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { FilterSelect } from "@/components/list/filter-select"
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react"
import { Download, FileText, Search } from "lucide-react"

import { defaultKnowledgeApi } from "@/components/knowledge/knowledge-api"
import { ArchivePreview, FilePreview, isOfficeDocument, canPreviewFile } from "@/components/archive/archive-preview"
import { formatArchiveDateTime } from "@/components/archive/archive-page"
import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"

import { defaultSearchApi } from "./search-api"
import type { SearchApi, SearchFileItem } from "./types"

const PAGE_SIZE = 10
const MAX_QUERY_CHARS = 50
const MAX_TERMS = 5
const DOWNLOAD_PERMISSION = "project.archive.view"

interface SearchScopeDef {
  readonly id: "all" | "project" | "company" | "platform"
  readonly label: string
}

const SEARCH_SCOPES: readonly SearchScopeDef[] = [
  { id: "all", label: "全部" },
  { id: "project", label: "项目资料" },
  { id: "company", label: "公司知识库" },
  { id: "platform", label: "平台知识库" },
]

const scopeOptions = SEARCH_SCOPES.map(({ id, label }) => ({ value: id, label }))

export function searchTermsOf(query: string): string[] {
  return query
    .trim()
    .split(/\s+/u)
    .map((term) => term.trim())
    .filter((term) => term.length > 0)
}

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/gu

function escapeRegExp(value: string): string {
  return value.replace(REGEX_SPECIAL, "\\$&")
}

/** 高亮命中词：拆成安全文本段渲染，不用 dangerouslySetInnerHTML。 */
export function highlightSearchText(text: string, terms: readonly string[]): ReactNode {
  const patterns = terms.filter((term) => term.length > 0).map(escapeRegExp)
  if (patterns.length === 0) return text
  const parts = text.split(new RegExp(`(${patterns.join("|")})`, "giu"))
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <mark key={`${index}-${part}`} className="rounded bg-tone-amber-bg px-1 text-tone-amber-fg">
        {part}
      </mark>
    ) : (
      part
    ),
  )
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

export interface SearchPageProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: SearchApi
}

export function SearchPage({ projectId, permissions, api = defaultSearchApi }: SearchPageProps) {
  const [scope, setScope] = useState<SearchScopeDef["id"]>("all")
  const [query, setQuery] = useState("")
  const [appliedQuery, setAppliedQuery] = useState<string | null>(null)
  const [searchToken, setSearchToken] = useState(0)
  const [items, setItems] = useState<readonly SearchFileItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [state, setState] = useState<"loading" | "ready" | "error">("ready")
  const [formError, setFormError] = useState<string | undefined>()
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | undefined>()

  const compact = useCompactDetail(true)
  const changeScope = (value: string) => {
    const next = SEARCH_SCOPES.find((option) => option.id === value)
    if (!next) return
    setScope(next.id)
    setPage(1)
    setActionError(undefined)
  }

  const canReadKnowledge = permissions.has("project.standard.view")
  const canDownload = (row: SearchFileItem) =>
    row.source === "project" ? permissions.has(DOWNLOAD_PERMISSION) : canReadKnowledge
  const highlightedTerms = useMemo(
    () => (appliedQuery === null ? [] : searchTermsOf(appliedQuery)),
    [appliedQuery],
  )

  useEffect(() => {
    if (appliedQuery === null) return
    setPreviewId(null)
    const controller = new AbortController()
    setState("loading")
    void (async () => {
      const result = await api.searchFiles({
        projectId,
        scope,
        q: appliedQuery,
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (result.ok) {
        setItems(result.data.items.map(file => ({ ...file, fileName: archiveDisplayName(file.fileName) })))
        setTotal(result.data.total)
        setState("ready")
      } else {
        setState("error")
      }
    })()
    return () => controller.abort()
  }, [api, projectId, appliedQuery, scope, page, searchToken])

  const clearQuery = () => {
    setQuery("")
    setAppliedQuery(null)
    setItems([])
    setTotal(0)
    setPage(1)
    setFormError(undefined)
    setActionError(undefined)
  }

  const resetSearch = () => {
    clearQuery()
    setScope("all")
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = query.trim()
    if (trimmed.length === 0) {
      setFormError("请输入检索关键词")
      return
    }
    if ([...trimmed].length > MAX_QUERY_CHARS) {
      setFormError(`检索关键词不超过 ${MAX_QUERY_CHARS} 字`)
      return
    }
    if (searchTermsOf(trimmed).length > MAX_TERMS) {
      setFormError(`检索关键词最多 ${MAX_TERMS} 个`)
      return
    }
    setFormError(undefined)
    setActionError(undefined)
    setPage(1)
    setAppliedQuery(trimmed)
    setSearchToken((value) => value + 1)
  }

  const handleDownload = async (file: SearchFileItem) => {
    setActionError(undefined)
    const result = await api.download(projectId, file.id, file.source)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    saveBlob(result.blob, `${file.fileName}.${file.extension}`)
  }

  const loadState: ListLoadState =
    appliedQuery === null
      ? "empty"
      : state === "loading"
        ? "loading"
        : state === "error"
          ? "error"
          : items.length === 0
            ? "empty"
            : "ready"

  const columns: ListColumn<SearchFileItem>[] = [
    {
      id: "fileName",
      header: "文件名",
      render: (row) => (
        <div className="flex items-center gap-2">
          <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 whitespace-normal break-all">
            <div className="flex items-start gap-2">
              <span className="line-clamp-2 font-medium" title={row.fileName}>{highlightSearchText(row.fileName, highlightedTerms)}</span>
              <span className="shrink-0 ly-footnote text-muted-foreground">{row.extension}</span>
            </div>
            {row.excerpt && (
              <p className="mt-1 line-clamp-2 ly-footnote leading-5 text-muted-foreground" title={row.excerpt}>
                {highlightSearchText(row.excerpt, highlightedTerms)}
              </p>
            )}
          </div>
        </div>
      ),
    },
    { id: "folderName", header: "所在目录", render: (row) => <span className="line-clamp-2" title={row.folderName}>{row.folderName}</span> },
    {
      id: "source",
      header: "来源",
      render: (row) => SEARCH_SCOPES.find((item) => item.id === row.source)?.label,
    },
    { id: "uploader", header: "上传人员", render: (row) => row.uploadedByName },
    {
      id: "uploadedAt",
      header: "上传时间",
      className: "ly-num ly-r text-right",
      render: (row) => <span className="tnum">{formatArchiveDateTime(row.uploadedAt)}</span>,
    },
    {
      id: "downloadCount",
      header: "下载量",
      className: "w-20",
      render: (row) => <span className="tnum">{String(row.downloadCount)}</span>,
    },
    {
      id: "actions",
      header: "操作",
      className: "w-20",
      render: (row) =>
        canDownload(row) ? (
          <ActionMenu keepMounted>
            {row.source === "company" && isOfficeDocument(row.extension) && (
              <OfficeEditButton compact path={"/projects/" + projectId + "/office/knowledge"}
                fileId={row.id} name={row.fileName + "." + row.extension} onSaved={() => setSearchToken(value => value + 1)} />
            )}
            {canPreviewFile(row.extension, row.source === "project" ? row.folderCode : undefined) && (row.source === "project" ? (
              <ArchivePreview
                projectId={projectId}
                file={row}
                open={previewId === row.id}
                onOpenChange={(open) => setPreviewId(open ? row.id : null)}
              />
            ) : (
              <FilePreview
                file={row}
                load={(id) => defaultKnowledgeApi.preview({ kind: "project", projectId }, id)}
                open={previewId === row.id}
                onOpenChange={(open) => setPreviewId(open ? row.id : null)}
              />
            ))}
            <Button
              size="xs"
              variant="outline"
              aria-label={`下载 ${row.fileName}`}
              onClick={() => void handleDownload(row)}
            >
              <Download className="size-3.5" aria-hidden="true" />
              下载
            </Button>
          </ActionMenu>
        ) : null,
    },
  ]

  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      <h2 className="sr-only">全域搜索</h2>

      <form
        aria-label="资料检索"
        className="min-w-0"
        onSubmit={handleSubmit}
      >
        <Toolbar className="page-toolbar search-toolbar"
          lead={
            compact ? (
              <FilterSelect
                aria-label="搜索范围"
                value={scope}
                options={canReadKnowledge ? scopeOptions : scopeOptions.filter(({ value }) => value === "all" || value === "project")}
                onValueChange={changeScope}
              />
            ) : canReadKnowledge ? (
              <Segmented label="搜索范围" value={scope} items={scopeOptions} onChange={changeScope} />
            ) : (
              <div className="flex flex-col gap-2">
                <div role="group" aria-label="搜索范围" className="view-segments flex-wrap">
                  {SEARCH_SCOPES.map((item) => (
                    <Button
                      key={item.id}
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-pressed={scope === item.id}
                      disabled={item.id === "company" || item.id === "platform"}
                      onClick={() => changeScope(item.id)}
                    >
                      {item.label}
                    </Button>
                  ))}
                </div>
                <p className="ly-footnote text-muted-foreground">当前账号仅可搜索项目资料。</p>
              </div>
            )
          }
          actions={<>
            <Button type="button" variant="secondary" onClick={resetSearch}>重置</Button>
            <Button type="submit">
              <Search aria-hidden="true" />
              检索数据
            </Button>
          </>}
        >
          <div className="min-w-0 basis-60 grow space-y-1">
            <Label htmlFor="search-query">检索关键词</Label>
            <SearchField aria-label={undefined}
              id="search-query"
              value={query}
              placeholder="输入文件名、关键词或正文"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </Toolbar>
      </form>

      <FilterSummary
        showClear={false}
        onClear={resetSearch}
        items={[
          {
            label: "搜索范围",
            value: scope === "all" ? "" : SEARCH_SCOPES.find((item) => item.id === scope)?.label,
            remove: () => {
              setScope("all")
              setPage(1)
            },
          },
          {
            label: "关键词",
            value: appliedQuery ?? "",
            remove: clearQuery,
          },
        ]}
      />
      {formError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          {formError}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}

      <ListPage
        primaryColumn="fileName"
        loadState={loadState}
        columns={columns}
        canOpenRow={(row) => canDownload(row) && canPreviewFile(row.extension)}
        onRowOpen={(row) => setPreviewId(row.id)}
        rows={[...items]}
        pagination={{
          page,
          pageSize: PAGE_SIZE,
          total,
          onPageChange: setPage,
        }}
        emptyTitle={appliedQuery === null ? "尚未检索" : "没有匹配的资料"}
        emptyDescription={appliedQuery === null ? undefined : "换一个关键词，或确认文件是否已上传。"}
        onRetry={() => setSearchToken((value) => value + 1)}
      />
    </div>
  )
}