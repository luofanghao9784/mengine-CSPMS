import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { FilterSelect } from "@/components/list/filter-select"
import { Toolbar } from "@lanyun/ui"
import { PageHelp } from "@/components/ui/popover"
import { useEffect, useMemo, useState, type FormEvent } from "react"
import { Plus, Settings2 } from "lucide-react"

import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Tag } from "@lanyun/ui"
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
import { HazardWorkflowDialog } from "./hazard-workflow"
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

  const [workflowReadOnly, setWorkflowReadOnly] = useState(false)
  const [workflowId, setWorkflowId] = useState<string>()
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
        id: "content",
        header: "危大工程内容",
        className: "w-60",
        render: (row) => <span className="line-clamp-2 whitespace-pre-wrap" title={row.content}>{row.content || "—"}</span>,
      },
      {
        id: "part",
        header: "危大工程部位",
        render: (row) => <span className="line-clamp-2" title={row.part ?? undefined}>{row.part || "—"}</span>,
      },
      {
        id: "isSuperDanger",
        header: "是否超危大",
        className: "w-20",
        render: (row) => (
          <Tag tone={row.isSuperDanger ? "amber" : "neutral"}>{yesNo(row.isSuperDanger)}</Tag>
        ),
      },
      {
        id: "status",
        header: "状态",
        className: "w-28",
        render: (row) => (
          row.closedAt ? <Tag tone="green">已销项</Tag> : <Select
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
      {
        id: "declarationDate",
        header: "申报日期",
        className: "ly-num ly-r text-right",
        render: (row) => <span className="ly-num">{row.declarationDate}</span>,
      },
      {
        id: "index",
        header: "序号",
        className: "w-12 text-right",
        render: (row) => <span className="tnum">{String(row.index)}</span>,
      },
    ]
    base.push({
      id: "actions",
      header: "操作",
      className: "w-24",
      render: (row) => (
        <ActionMenu>
          <Button size="xs" variant="outline" onClick={() => {
            setWorkflowReadOnly(false)
            setWorkflowId(row.id)
          }}>
            {row.closedAt ? "销项记录" : "进度与销项"}
          </Button>
          {canManage && (
            <Button
              size="xs"
              variant="outline"
              disabled={!!row.closedAt || detailLoadingId === row.id}
              onClick={() => void openEdit(row)}
            >
              <Settings2 className="size-3.5" aria-hidden="true" />
              编辑
            </Button>
          )}
        </ActionMenu>
      ),
    })
    return base
  }, [canManage, detailLoadingId, statusUpdatingId])

  const listLoadState: ListLoadState =
    loadState === "loading" ? "loading" : loadState === "error" ? "error" : "ready"

  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      <h2 className="sr-only">危大管理</h2>

      {categoriesError !== undefined ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          类型字典加载失败：{categoriesError}
          <Button
            className="ml-2"
            size="sm"
            variant="outline"
            onClick={() => setCategoriesToken((value) => value + 1)}
          >
            重试
          </Button>
        </p>
      ) : null}
      {actionError !== undefined ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}
      {listError !== undefined && loadState === "error" ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          危大工程列表加载失败：{listError}
        </p>
      ) : null}

      <ListPage
        primaryColumn="content"
        loadState={listLoadState}
        columns={columns}
        rows={[...items]}
        onRowOpen={(row) => {
          setWorkflowReadOnly(true)
          setWorkflowId(row.id)
        }}
        pagination={{
          page,
          pageSize: PAGE_SIZE,
          total,
          onPageChange: setPage,
        }}
        appliedFilters={{
          onClear: handleReset,
          items: [
            {
              label: "工程类别",
              value: categories.find((item) => item.value === appliedCategory)?.name,
              remove: handleReset,
            },
          ],
        }}
        filters={
          <form
            aria-label="危大工程筛选"
            className="min-w-0"
            onSubmit={handleQuery}
          >
            <Toolbar className="page-toolbar"
              actions={<>
                <PageHelp>记录危险性较大的分部分项工程，附件归档到资料归档对应目录。</PageHelp>
                {canManage ? (
                  <Button type="button" size="sm" disabled={!categoriesReady} onClick={openCreate}>
                    <Plus aria-hidden="true" />
                    新增危大工程
                  </Button>
                ) : null}
              </>}
            >
              <div className="space-y-1">
                <Label htmlFor="hazard-category-filter">筛选类型：</Label>
                <FilterSelect
                  id="hazard-category-filter"
                  className="w-52"
                  value={categoryInput}
                  onValueChange={(value) => setCategoryInput(String(value))}
                  options={[{ value: "all", label: "全部" }, ...categories.map(({value, name}) => ({ value: String(value), label: name }))]}
                />
              </div>
              <FilterActions onReset={handleReset} />
            </Toolbar>
          </form>
        }
        emptyTitle="暂无危大工程记录"
        onRetry={() => setListToken((value) => value + 1)}
      />

      {workflowId && (
        <HazardWorkflowDialog readOnly={workflowReadOnly} id={workflowId} projectId={projectId} permissions={permissions}
          onClose={() => setWorkflowId(undefined)} onSaved={() => setListToken((value) => value + 1)} />
      )}
      {canManage ? (
        <HazardFormDialog
          canPreview={permissions.has("project.archive.view")}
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