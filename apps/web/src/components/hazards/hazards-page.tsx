import { useEffect, useMemo, useState, type FormEvent } from "react"
import { Plus, RotateCcw, Search, Settings2 } from "lucide-react"

import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { defaultHazardsApi } from "./hazards-api"
import { HazardFormDialog } from "./hazard-form-dialog"
import type {
  HazardCategory,
  HazardDetail,
  HazardStatus,
  HazardSummary,
  HazardsApi,
} from "./types"
import { HAZARD_STATUS_META, HAZARD_STATUS_OPTIONS } from "./types"

const PAGE_SIZE = 10

export interface HazardsPageProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: HazardsApi
}

function yesNo(value: boolean): string {
  return value ? "是" : "否"
}

export function HazardsPage({
  projectId,
  permissions,
  api = defaultHazardsApi,
}: HazardsPageProps) {
  const canManage = permissions.has("project.hazard.manage")

  const [categories, setCategories] = useState<readonly HazardCategory[]>([])
  const [categoriesReady, setCategoriesReady] = useState(false)
  const [categoriesError, setCategoriesError] = useState<string | undefined>()
  const [categoriesToken, setCategoriesToken] = useState(0)

  const [categoryInput, setCategoryInput] = useState("all")
  const [appliedCategory, setAppliedCategory] = useState<number | undefined>(undefined)
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<readonly HazardSummary[]>([])
  const [total, setTotal] = useState(0)
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading")
  const [listError, setListError] = useState<string | undefined>()
  const [listToken, setListToken] = useState(0)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<"create" | "edit">("create")
  const [editing, setEditing] = useState<HazardDetail | undefined>()
  const [detailLoadingId, setDetailLoadingId] = useState<string | undefined>()
  const [actionError, setActionError] = useState<string | undefined>()
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | undefined>()

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      const result = await api.listTypes(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setCategories(result.data.categories)
        setCategoriesError(undefined)
        setCategoriesReady(true)
      } else {
        setCategoriesError(result.error.message)
        setCategoriesReady(false)
      }
    })()
    return () => controller.abort()
  }, [api, categoriesToken, projectId])

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    void (async () => {
      const result = await api.list({
        projectId,
        ...(appliedCategory === undefined ? {} : { category: appliedCategory }),
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (result.ok) {
        setItems(result.data.items)
        setTotal(result.data.total)
        setListError(undefined)
        setLoadState("ready")
      } else {
        setListError(result.error.message)
        setLoadState("error")
      }
    })()
    return () => controller.abort()
  }, [api, appliedCategory, listToken, page, projectId])

  const handleQuery = (event: FormEvent) => {
    event.preventDefault()
    setAppliedCategory(categoryInput === "all" ? undefined : Number(categoryInput))
    setPage(1)
  }

  const handleReset = () => {
    setCategoryInput("all")
    setAppliedCategory(undefined)
    setPage(1)
  }

  const openCreate = () => {
    setActionError(undefined)
    setEditing(undefined)
    setDialogMode("create")
    setDialogOpen(true)
  }

  const openEdit = async (row: HazardSummary) => {
    if (detailLoadingId !== undefined) return
    setActionError(undefined)
    setDetailLoadingId(row.id)
    try {
      const result = await api.detail(projectId, row.id)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      setEditing(result.data)
      setDialogMode("edit")
      setDialogOpen(true)
    } finally {
      setDetailLoadingId(undefined)
    }
  }

  const handleStatusChange = async (row: HazardSummary, value: string) => {
    const next = Number(value) as HazardStatus
    if (next === row.status) return
    setActionError(undefined)
    setStatusUpdatingId(row.id)
    try {
      const result = await api.updateStatus(projectId, row.id, next)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      setItems((current) =>
        current.map((item) =>
          item.id === row.id ? { ...item, status: result.data.status } : item,
        ),
      )
    } finally {
      setStatusUpdatingId(undefined)
    }
  }

  const columns = useMemo<ListColumn<HazardSummary>[]>(() => {
    const base: ListColumn<HazardSummary>[] = [
      {
        id: "index",
        header: "序号",
        className: "w-16",
        render: (row) => <span className="tnum">{String(row.index)}</span>,
      },
      {
        id: "content",
        header: "危大工程内容",
        className: "min-w-[240px] max-w-[420px]",
        render: (row) => <span className="whitespace-pre-wrap">{row.content}</span>,
      },
      {
        id: "part",
        header: "危大工程部位",
        render: (row) => row.part,
      },
      {
        id: "declarationDate",
        header: "时间（申报日期）",
        className: "w-36",
        render: (row) => <span className="tnum">{row.declarationDate}</span>,
      },
      {
        id: "isSuperDanger",
        header: "是否超危大",
        className: "w-28",
        render: (row) => (
          <Badge variant={row.isSuperDanger ? "secondary" : "outline"}>{yesNo(row.isSuperDanger)}</Badge>
        ),
      },
      {
        id: "status",
        header: "状态",
        className: "w-36",
        render: (row) => (
          <Select
            value={String(row.status)}
            disabled={!canManage || statusUpdatingId === row.id}
            onValueChange={(value) => {
              void handleStatusChange(row, String(value))
            }}
          >
            <SelectTrigger aria-label={`状态 ${row.index}`} className="w-28">
              <SelectValue>{HAZARD_STATUS_META[row.status].label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {HAZARD_STATUS_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ),
      },
    ]
    if (canManage) {
      base.push({
        id: "actions",
        header: "操作",
        className: "w-24",
        render: (row) => (
          <Button
            size="sm"
            variant="ghost"
            disabled={detailLoadingId === row.id}
            onClick={() => void openEdit(row)}
          >
            <Settings2 aria-hidden="true" />
            编辑
          </Button>
        ),
      })
    }
    return base
  }, [canManage, detailLoadingId, statusUpdatingId])

  const listLoadState: ListLoadState =
    loadState === "loading" ? "loading" : loadState === "error" ? "error" : "ready"

  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">危大管理</h2>
          <p className="text-xs text-muted-foreground">
            记录危险性较大的分部分项工程，附件归档到资料归档对应目录。
          </p>
        </div>
        {canManage ? (
          <Button size="sm" disabled={!categoriesReady} onClick={openCreate}>
            <Plus aria-hidden="true" />
            添加记录
          </Button>
        ) : null}
      </header>

      {categoriesError !== undefined ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          类型字典加载失败：{categoriesError}
          <Button
            className="ml-2"
            size="sm"
            variant="ghost"
            onClick={() => setCategoriesToken((value) => value + 1)}
          >
            重试
          </Button>
        </p>
      ) : null}
      {actionError !== undefined ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}
      {listError !== undefined && loadState === "error" ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          危大工程列表加载失败：{listError}
        </p>
      ) : null}

      <ListPage
        loadState={listLoadState}
        columns={columns}
        rows={[...items]}
        pagination={{
          page,
          pageSize: PAGE_SIZE,
          total,
          onPageChange: setPage,
        }}
        filters={
          <form
            aria-label="危大工程筛选"
            className="flex flex-wrap items-end gap-3 rounded-xl bg-card p-3 ring-1 ring-foreground/10"
            onSubmit={handleQuery}
          >
            <div className="space-y-1">
              <Label htmlFor="hazard-category-filter">筛选类型：</Label>
              <Select
                value={categoryInput}
                onValueChange={(value) => setCategoryInput(String(value))}
              >
                <SelectTrigger id="hazard-category-filter" className="w-52">
                  <SelectValue>
                    {categoryInput === "all"
                      ? "全部"
                      : (categories.find((item) => String(item.value) === categoryInput)?.name ??
                        "全部")}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category.value} value={String(category.value)}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
        emptyTitle="暂无危大工程记录"
        emptyDescription="当前筛选条件下没有危大工程记录，可以调整筛选条件或添加记录。"
        onRetry={() => setListToken((value) => value + 1)}
      />

      {canManage ? (
        <HazardFormDialog
          open={dialogOpen}
          onOpenChange={(open) => {
            setDialogOpen(open)
            if (!open) setEditing(undefined)
          }}
          projectId={projectId}
          mode={dialogMode}
          categories={categories}
          {...(editing === undefined ? {} : { detail: editing })}
          api={api}
          onSaved={() => {
            setPage(1)
            setListToken((value) => value + 1)
          }}
        />
      ) : null}
    </div>
  )
}