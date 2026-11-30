import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react"
import { Download, FileText, Search } from "lucide-react"

import { formatArchiveDateTime } from "@/components/archive/archive-page"
import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
  readonly pending?: true
}

const SEARCH_SCOPES: readonly SearchScopeDef[] = [
  { id: "all", label: "全部" },
  { id: "project", label: "项目资料" },
  { id: "company", label: "公司知识库", pending: true },
  { id: "platform", label: "平台知识库", pending: true },
]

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
      <mark key={`${index}-${part}`} className="rounded bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-500/30">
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
  const [actionError, setActionError] = useState<string | undefined>()

  const canDownload = permissions.has(DOWNLOAD_PERMISSION)
  const highlightedTerms = useMemo(
    () => (appliedQuery === null ? [] : searchTermsOf(appliedQuery)),
    [appliedQuery],
  )

  useEffect(() => {
    if (appliedQuery === null) return
    const controller = new AbortController()
    setState("loading")
    void (async () => {
      const result = await api.searchFiles({
        projectId,
        q: appliedQuery,
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (result.ok) {
        setItems(result.data.items)
        setTotal(result.data.total)
        setState("ready")
      } else {
        setState("error")
      }
    })()
    return () => controller.abort()
  }, [api, projectId, appliedQuery, page, searchToken])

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
    const result = await api.download(projectId, file.id)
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
          <span className="font-medium">
            {highlightSearchText(row.fileName, highlightedTerms)}
          </span>
          <span className="text-xs text-muted-foreground">{row.extension}</span>
        </div>
      ),
    },
    { id: "folderName", header: "所在目录", render: (row) => row.folderName },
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
      id: "actions",
      header: "操作",
      className: "w-28",
      render: (row) =>
        canDownload ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`下载 ${row.fileName}`}
            onClick={() => void handleDownload(row)}
          >
            <Download aria-hidden="true" />
            下载
          </Button>
        ) : null,
    },
  ]

  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">全域搜索</h2>
          <p className="text-xs text-muted-foreground">按文件名与关键词检索本项目资料。</p>
        </div>
      </header>

      <div className="flex flex-col gap-2">
        <div role="group" aria-label="搜索范围" className="flex flex-wrap items-center gap-2">
          {SEARCH_SCOPES.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={scope === item.id ? "default" : "outline"}
              aria-pressed={scope === item.id}
              disabled={item.pending === true}
              onClick={() => setScope(item.id)}
            >
              {item.label}
              {item.pending === true ? "（待接入）" : ""}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">目前仅含项目资料。</p>
      </div>

      <form
        aria-label="资料检索"
        className="flex flex-wrap items-end gap-3 rounded-xl bg-card p-3 ring-1 ring-foreground/10"
        onSubmit={handleSubmit}
      >
        <div className="min-w-[240px] flex-1 space-y-1">
          <Label htmlFor="search-query">检索关键词</Label>
          <Input
            id="search-query"
            value={query}
            placeholder="输入文件名或关键词"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button type="submit">
          <Search aria-hidden="true" />
          检索数据
        </Button>
      </form>

      {formError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {formError}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={[...items]}
        pagination={{
          page,
          pageSize: PAGE_SIZE,
          total,
          onPageChange: setPage,
        }}
        emptyTitle={appliedQuery === null ? "尚未检索" : "没有匹配的资料"}
        emptyDescription={
          appliedQuery === null
            ? "输入文件名或关键词，点击「检索数据」开始搜索。"
            : "换一个关键词，或到资料归档页确认文件是否已上传。"
        }
        onRetry={() => setSearchToken((value) => value + 1)}
      />
    </div>
  )
}