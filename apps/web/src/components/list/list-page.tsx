import type { ReactNode } from "react"
import { ArrowDown, ArrowUp, ArrowUpDown, RotateCcw } from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { TableSkeleton } from "@/components/business/skeletons"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cn } from "cn"

import type { ListColumn, ListLoadState, ListPagePagination, ListSortState } from "./types"

export type ListPageProps<T extends { id: string }> = {
  loadState: ListLoadState
  columns: ListColumn<T>[]
  rows: T[]
  pagination: ListPagePagination
  /** 筛选条等内容，渲染在表格上方。 */
  filters?: ReactNode
  /** 加载中时骨架行数。 */
  skeletonRows?: number
  errorTitle?: string
  errorDescription?: string
  onRetry?: () => void
  emptyTitle?: string
  emptyDescription?: string
  sort?: ListSortState
  onSortChange?: (sort: ListSortState) => void
  /** 当前页勾选的行 id。 */
  selectedIds?: ReadonlySet<string>
  onSelectedIdsChange?: (ids: Set<string>) => void
  /** 是否展示行勾选列。 */
  selectable?: boolean
  /** 单行是否可勾选；返回 false 的行勾选框禁用，也不会被「全选当前页」选中。默认全部可选。 */
  isRowSelectable?: (row: T) => boolean
  className?: string
  "data-slot"?: string
}

/** 将页码限制在合法区间，供分页与用例断言。 */
export function clampListPage(page: number, total: number, pageSize: number): number {
  const pageCount = Math.max(1, Math.ceil(Math.max(0, total) / pageSize))
  return Math.min(Math.max(1, page), pageCount)
}

function sortIcon(direction: ListSortState["direction"] | undefined, active: boolean) {
  if (!active) return <ArrowUpDown className="size-3.5 opacity-50" aria-hidden="true" />
  return direction === "asc" ? (
    <ArrowUp className="size-3.5" aria-hidden="true" />
  ) : (
    <ArrowDown className="size-3.5" aria-hidden="true" />
  )
}

/**
 * 列表页通用模板：筛选条 + 表格 + 分页，以及加载 / 空 / 错误三态。
 * 全部为受控组件，不发请求。
 */
function ListPage<T extends { id: string }>({
  loadState,
  columns,
  rows,
  pagination,
  filters,
  skeletonRows = 6,
  errorTitle = "加载失败",
  errorDescription = "列表暂时无法显示，请稍后重试。",
  onRetry,
  emptyTitle = "暂无数据",
  emptyDescription = "当前筛选条件下没有记录，可以调整筛选条件后重试。",
  sort,
  onSortChange,
  selectedIds,
  onSelectedIdsChange,
  selectable = false,
  isRowSelectable,
  className,
  "data-slot": dataSlot = "list-page",
}: ListPageProps<T>) {
  const selectionEnabled = selectable && Boolean(onSelectedIdsChange)
  const selected = selectedIds ?? new Set<string>()
  const rowSelectable = (row: T) => isRowSelectable?.(row) ?? true
  const selectablePageIds = rows.filter(rowSelectable).map((row) => row.id)
  const allPageSelected =
    selectablePageIds.length > 0 && selectablePageIds.every((id) => selected.has(id))
  const somePageSelected = selectablePageIds.some((id) => selected.has(id))

  const toggleRow = (id: string, checked: boolean) => {
    if (!onSelectedIdsChange) return
    const row = rows.find((candidate) => candidate.id === id)
    if (row === undefined || !rowSelectable(row)) return
    const next = new Set(selected)
    if (checked) next.add(id)
    else next.delete(id)
    onSelectedIdsChange(next)
  }

  const toggleAllPage = (checked: boolean) => {
    if (!onSelectedIdsChange) return
    const next = new Set(selected)
    for (const id of selectablePageIds) {
      if (checked) next.add(id)
      else next.delete(id)
    }
    onSelectedIdsChange(next)
  }

  const handleSort = (columnId: string) => {
    if (!onSortChange) return
    if (sort?.columnId === columnId) {
      onSortChange({
        columnId,
        direction: sort.direction === "asc" ? "desc" : "asc",
      })
      return
    }
    onSortChange({ columnId, direction: "asc" })
  }

  const showTableBody = loadState === "ready" && rows.length > 0
  const showEmpty = loadState === "empty" || (loadState === "ready" && rows.length === 0)

  const paginationTotal =
    loadState === "loading" ? -1 : loadState === "error" ? 0 : pagination.total

  const safePage = clampListPage(pagination.page, Math.max(0, pagination.total), pagination.pageSize)

  return (
    <section
      data-slot={dataSlot}
      aria-labelledby={`${dataSlot}-caption`}
      className={cn("flex flex-col gap-4", className)}
    >
      {filters ? <div data-slot="list-page-filters">{filters}</div> : null}

      <div className="overflow-hidden rounded-xl ring-1 ring-foreground/10">
        {loadState === "loading" ? (
          <TableSkeleton rows={skeletonRows} columnWidths={[40, 96, 160, 120, 96]} />
        ) : null}

        {loadState === "error" ? (
          <div
            data-slot="list-page-error"
            role="alert"
            className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
          >
            <p className="text-sm font-medium text-foreground">{errorTitle}</p>
            <p className="max-w-sm text-xs text-muted-foreground">{errorDescription}</p>
            {onRetry ? (
              <Button size="sm" variant="outline" onClick={onRetry}>
                <RotateCcw className="size-3.5" aria-hidden="true" />
                重试
              </Button>
            ) : null}
          </div>
        ) : null}

        {showEmpty ? (
          <EmptyState title={emptyTitle} description={emptyDescription} />
        ) : null}

        {showTableBody ? (
          <Table>
            <caption id={`${dataSlot}-caption`} className="sr-only">
              数据列表
            </caption>
            <TableHeader>
              <TableRow>
                {selectionEnabled ? (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="全选当前页"
                      checked={allPageSelected}
                      aria-checked={allPageSelected ? true : somePageSelected ? "mixed" : false}
                      disabled={isRowSelectable !== undefined && selectablePageIds.length === 0}
                      onCheckedChange={(value) => toggleAllPage(value === true)}
                    />
                  </TableHead>
                ) : null}
                {columns.map((column) => {
                  const active = sort?.columnId === column.id
                  const ariaSort = column.sortable
                    ? active
                      ? sort.direction === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                    : undefined

                  if (column.sortable && onSortChange) {
                    return (
                      <TableHead key={column.id} className={column.className} aria-sort={ariaSort}>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-left font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                          onClick={() => handleSort(column.id)}
                        >
                          {column.header}
                          {sortIcon(sort?.direction, active)}
                          <span className="sr-only">
                            {active
                              ? sort.direction === "asc"
                                ? "升序，点击改为降序"
                                : "降序，点击改为升序"
                              : "未排序，点击升序"}
                          </span>
                        </button>
                      </TableHead>
                    )
                  }

                  return (
                    <TableHead key={column.id} className={column.className} aria-sort={ariaSort}>
                      {column.header}
                    </TableHead>
                  )
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} data-state={selected.has(row.id) ? "selected" : undefined}>
                  {selectionEnabled ? (
                    <TableCell>
                      <Checkbox
                        aria-label={`选择 ${row.id}`}
                        checked={selected.has(row.id)}
                        disabled={!rowSelectable(row)}
                        onCheckedChange={(value) => toggleRow(row.id, value === true)}
                      />
                    </TableCell>
                  ) : null}
                  {columns.map((column) => (
                    <TableCell key={column.id} className={column.className}>
                      {column.render(row)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </div>

      <Pagination
        total={paginationTotal}
        page={safePage}
        pageSize={pagination.pageSize}
        onPageChange={pagination.onPageChange}
      />
    </section>
  )
}

export { ListPage }