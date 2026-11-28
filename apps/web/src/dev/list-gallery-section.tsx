import { useMemo, useState, type ReactNode } from "react"
import { Search } from "lucide-react"

import { BatchBar, clampListPage, ListPage } from "@/components/list"
import type { ListColumn, ListLoadState, ListSortState } from "@/components/list"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { StatusTag } from "@/components/business/status-tag"

type DemoRow = {
  id: string
  code: string
  name: string
  status: "进行中" | "已结束"
}

const ALL_ROWS: DemoRow[] = Array.from({ length: 48 }, (_, index) => ({
  id: `L-${String(index + 1).padStart(4, "0")}`,
  code: `测试编码-${index + 1}（演示）`,
  name: `测试列表项-${index + 1}（演示）`,
  status: index % 3 === 0 ? "已结束" : "进行中",
}))

const formGroups: FormDialogGroup[] = [
  { id: "basic", title: "基本信息（演示）", description: "必填项在保存时校验。" },
  { id: "extra", title: "补充（演示）" },
]

const formFields: FormDialogField[] = [
  { id: "title", groupId: "basic", label: "标题（演示）", required: true, placeholder: "测试-标题（演示）" },
  { id: "owner", groupId: "basic", label: "负责人（演示）", placeholder: "测试-负责人（演示）" },
  { id: "note", groupId: "extra", label: "备注（演示）", type: "textarea", placeholder: "可留空（演示）" },
]

function ListSection({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="rounded-xl bg-card p-6 ring-1 ring-foreground/10">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      <div className="mt-5">{children}</div>
    </section>
  )
}

/**
 * 列表页模板示例（F-11），挂在 `/components` 开发示例页。
 */
export function ListGallerySection() {
  const [loadState, setLoadState] = useState<ListLoadState>("ready")
  const [keyword, setKeyword] = useState("")
  const [statusFilter, setStatusFilter] = useState<"all" | DemoRow["status"]>("all")
  const [page, setPage] = useState(1)
  const [sort, setSort] = useState<ListSortState>({ columnId: "code", direction: "asc" })
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [allowDelete, setAllowDelete] = useState(true)

  const [formOpen, setFormOpen] = useState(false)
  const [formValues, setFormValues] = useState<FormDialogValues>({ title: "", owner: "", note: "" })
  const [formDirty, setFormDirty] = useState(false)

  const pageSize = 10

  const filtered = useMemo(() => {
    let list = ALL_ROWS
    if (keyword.trim()) {
      const q = keyword.trim().toLowerCase()
      list = list.filter((row) => row.name.toLowerCase().includes(q) || row.code.toLowerCase().includes(q))
    }
    if (statusFilter !== "all") {
      list = list.filter((row) => row.status === statusFilter)
    }
    list.sort((a, b) => {
      const dir = sort.direction === "asc" ? 1 : -1
      const left = sort.columnId === "name" ? a.name : a.code
      const right = sort.columnId === "name" ? b.name : b.code
      return left.localeCompare(right, "zh-CN") * dir
    })
    return list
  }, [keyword, sort, statusFilter])

  const total = filtered.length
  const safePage = clampListPage(page, total, pageSize)
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize)

  const columns: ListColumn<DemoRow>[] = [
    { id: "code", header: "编码", sortable: true, render: (row) => row.code },
    { id: "name", header: "名称", sortable: true, render: (row) => row.name },
    {
      id: "status",
      header: "状态",
      render: (row) => <StatusTag status={row.status} />,
    },
  ]

  const effectiveLoadState: ListLoadState =
    loadState === "ready" && total === 0 ? "empty" : loadState

  return (
    <div id="list-templates" className="grid gap-5">
      <ListSection
        title="列表页模板（F-11）"
        hint="ListPage 三态、分页、排序与勾选；BatchBar 批量操作；FormDialog 分组表单。数据均为（演示）。"
      >
        <div className="mb-4 flex flex-wrap gap-2">
          <Button size="sm" variant={loadState === "loading" ? "default" : "outline"} onClick={() => setLoadState("loading")}>
            模拟加载
          </Button>
          <Button size="sm" variant={loadState === "error" ? "default" : "outline"} onClick={() => setLoadState("error")}>
            模拟错误
          </Button>
          <Button size="sm" variant={loadState === "ready" ? "default" : "outline"} onClick={() => setLoadState("ready")}>
            模拟正常
          </Button>
          <Button size="sm" variant="outline" onClick={() => setFormOpen(true)}>
            打开表单弹窗
          </Button>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-3.5 accent-primary"
              checked={allowDelete}
              onChange={(event) => setAllowDelete(event.target.checked)}
            />
            假 can(delete) 为 true
          </label>
        </div>

        <BatchBar
          selectedIds={selectedIds}
          totalSelectable={total}
          onSelectAll={() => setSelectedIds(new Set(filtered.map((row) => row.id)))}
          onDeselectAll={() => setSelectedIds(new Set())}
          actions={[
            {
              id: "delete",
              label: "批量删除",
              visible: allowDelete,
              requireConfirm: true,
              confirmTitle: "确认批量删除（演示）",
              confirmDescription: "将删除已选记录（演示），不可撤销。",
              variant: "destructive",
              onAction: () => setSelectedIds(new Set()),
            },
          ]}
        />

        <ListPage
          loadState={effectiveLoadState}
          columns={columns}
          rows={pageRows}
          sort={sort}
          onSortChange={(next) => {
            setSort(next)
            setPage(1)
          }}
          selectable
          selectedIds={selectedIds}
          onSelectedIdsChange={setSelectedIds}
          onRetry={() => setLoadState("ready")}
          filters={
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-[12rem] flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="pl-8"
                  placeholder="搜索名称或编码（演示）"
                  value={keyword}
                  onChange={(event) => {
                    setKeyword(event.target.value)
                    setPage(1)
                  }}
                />
              </div>
              <Select
                value={statusFilter}
                onValueChange={(value) => {
                  setStatusFilter(value as typeof statusFilter)
                  setPage(1)
                }}
              >
                <SelectTrigger className="w-[10rem]">
                  <SelectValue placeholder="状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="进行中">进行中</SelectItem>
                  <SelectItem value="已结束">已结束</SelectItem>
                </SelectContent>
              </Select>
            </div>
          }
          pagination={{
            total,
            page,
            pageSize,
            onPageChange: setPage,
          }}
        />
      </ListSection>

      <FormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        title="新建记录（演示）"
        description="取消 / 暂存 / 保存三按钮；脏数据关闭会二次确认。"
        groups={formGroups}
        fields={formFields}
        values={formValues}
        dirty={formDirty}
        onFieldChange={(fieldId, value) => {
          setFormValues((prev) => ({ ...prev, [fieldId]: value }))
          setFormDirty(true)
        }}
        onCancel={() => {
          setFormValues({ title: "", owner: "", note: "" })
          setFormDirty(false)
        }}
        onDraft={(values) => {
          setFormValues(values)
          setFormDirty(false)
        }}
        onSave={() => {
          setFormValues({ title: "", owner: "", note: "" })
          setFormDirty(false)
        }}
      />
    </div>
  )
}