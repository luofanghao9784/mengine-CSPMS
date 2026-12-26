import { List, ListHead, ListRow, Loader, type ListColumn as NativeColumn } from "@lanyun/ui"
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { RotateCcw } from "lucide-react"

import { FilterSummary, type FilterSummaryProps } from "./filter-summary"
import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { cn } from "cn"

import type { ListColumn, ListLoadState, ListPagePagination, ListSortState } from "./types"

export type ListPageProps<T extends { id: string }> = {
  loadState: ListLoadState
  columns: ListColumn<T>[]
  /** 窄屏下与行操作一起排在首行的列。台账等固定列清单保留横向滚动。 */
  primaryColumn?: string
  rows: T[]
  pagination: ListPagePagination
  /** 筛选条等内容，渲染在表格上方。 */
  filters?: ReactNode
  appliedFilters?: FilterSummaryProps
  emptyAction?: { label: string; run: () => void }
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
  canOpenRow?: (row: T) => boolean
  onRowOpen?: (row: T) => void
  isRowSelectable?: (row: T) => boolean
  stickyFirst?: boolean
  className?: string
  "data-slot"?: string
}

/** 将页码限制在合法区间，供分页与用例断言。 */
export function clampListPage(page: number, total: number, pageSize: number): number {
  const pageCount = Math.max(1, Math.ceil(Math.max(0, total) / pageSize))
  return Math.min(Math.max(1, page), pageCount)
}

// 岚云表头和数据行共用轨道。长文本列分配剩余宽度，日期和操作列保持可读宽度。
const columnWidths: Record<string, number> = {
  index: 48, id: 84, name: 128, phone: 112, tel: 112, contactPhone: 112, idCard: 160,
  status: 96, gender: 56, role: 124, actions: 104, downloadCount: 64, workerCount: 76,
  memberCount: 76, projectCount: 76, createdAt: 156, uploadedAt: 156, decidedAt: 156,
  submittedAt: 156, recordDate: 100, startDate: 100, endDate: 100, period: 176,
  summary: 200, fileName: 212, content: 180, targetSummary: 180, creditCode: 152,
  tenantName: 156, accounts: 108, linkedProjects: 152, project: 152, party: 136,
  position: 92, validUntil: 100, certNo: 136, uploader: 92, source: 92, folderName: 140,
  publication: 80, declarationDate: 100, totalFee: 140, applicant: 84, amount: 144, previousAmount: 144,
  contactName: 88, chiefSupervisor: 92, createdBy: 92, attachment: 84,
}

const countColumns = new Set(["memberCount", "workerCount", "projectCount", "downloadCount"])

const secondaryColumns = new Set(["createdAt", "uploadedAt", "downloadCount", "index", "creditCode", "certNo"])

const longColumns = new Set([
  "summary", "content", "fileName", "project", "party", "tenant", "tenantName",
  "linkedProjects", "folderName", "stage", "part",
])

function columnTrack<T>({ id, header, className }: ListColumn<T>, primary?: string) {
  const width = className?.match(/(?:^| )w-(\d+)(?: |$)/u)?.[1]
  const base = width ? Number(width) * 4 : columnWidths[id] ?? 112
  const min = Math.max(base, Math.min(header.length * 12 + 12, 240))
  if (id === "actions" || id === "index" || id === "id" || id === "period") return { min, track: `${min}px` }
  // 日期保留可读宽度，剩余空间优先给项目、事项和文件名。
  const weight = id === primary ? 3 : longColumns.has(id) ? 2 : 1
  return { min, track: `minmax(${min}px, ${weight}fr)` }
}

/**
 * 列表页通用模板：筛选条 + 表格 + 分页，以及加载 / 空 / 错误三态。
 * 全部为受控组件，不发请求。
 */
function ListPage<T extends { id: string }>({
  loadState,
  columns,
  primaryColumn,
  rows,
  pagination,
  filters,
  appliedFilters,
  emptyAction,
  errorTitle = "加载失败",
  errorDescription = "列表暂时无法显示，请稍后重试。",
  onRetry,
  emptyTitle = "暂无数据",
  emptyDescription,
  sort,
  onSortChange,
  selectedIds,
  onSelectedIdsChange,
  selectable = false,
  onRowOpen,
  canOpenRow,
  isRowSelectable,
  className,
  stickyFirst,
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
  const filtered = appliedFilters?.items.some((item) => item.value)
  const showEmpty = loadState === "empty" || (loadState === "ready" && rows.length === 0)

  const paginationTotal = loadState === "loading" ? -1 : pagination.total

  const safePage = clampListPage(pagination.page, Math.max(0, pagination.total), pagination.pageSize)

  const headers: NativeColumn[] = columns.map((column) => ({
    key: column.id,
    label: column.header,
    sortable: Boolean(onSortChange && column.sortable),
    align: countColumns.has(column.id) || column.className?.includes("text-right") ? "end" : "start",
  }))
  const tracks = columns.map(column => columnTrack(column, primaryColumn))
  if (selectionEnabled) {
    tracks.unshift({ min: 24, track: "24px" })
    headers.unshift({
      key: "selection",
      label: (
        <Checkbox
          aria-label="全选当前页"
          checked={allPageSelected}
          indeterminate={somePageSelected && !allPageSelected}
          disabled={isRowSelectable !== undefined && selectablePageIds.length === 0}
          onCheckedChange={(value) => toggleAllPage(value === true)}
        />
      ),
    })
  }
  // 两侧留白各 12px，相邻列间距 12px。
  const minWidth = tracks.reduce((sum, item) => sum + item.min + 12, 12)
  const body = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)

  // 目录树、侧栏和权限都会改变可用宽度或列数，只有整行放不下时才折行。
  useLayoutEffect(() => {
    const element = body.current
    if (!primaryColumn || !element || typeof ResizeObserver === "undefined") return
    const measure = () => setCompact(element.clientWidth < minWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [minWidth, primaryColumn])

  return (
    <section
      data-slot={dataSlot}
      aria-busy={loadState === "loading"}
      aria-label="数据列表"
      className={cn("cspms-list flex min-w-0 flex-col", primaryColumn && compact && "identity-list", className)}
    >
      {filters ? <div data-slot="list-page-filters">{filters}</div> : null}

      {/* 工具栏已有重置时，条件条只保留逐项移除。 */}
      {appliedFilters && <FilterSummary {...appliedFilters} showClear={!filters} />}
      <div ref={body} className="cspms-list-body" data-state={loadState}>
        {loadState === "loading" ? (
          <div className="grid min-h-52 place-items-center">
            <Loader label="正在读取列表…" />
          </div>
        ) : null}

        {loadState === "error" ? (
          <div
            data-slot="list-page-error"
            role="alert"
            className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
          >
            <p className="ly-body font-medium text-foreground">{errorTitle}</p>
            <p className="max-w-sm ly-footnote text-muted-foreground">{errorDescription}</p>
            {onRetry ? (
              <Button type="button" size="sm" variant="outline" onClick={onRetry}>
                <RotateCcw className="size-3.5" aria-hidden="true" />
                重试
              </Button>
            ) : null}
          </div>
        ) : null}

        {showEmpty ? (
          <EmptyState
            title={filtered ? "没有符合条件的记录" : emptyTitle}
            description={filtered ? undefined : emptyDescription}
            actionLabel={filtered ? "查看全部记录" : emptyAction?.label}
            onAction={filtered ? appliedFilters?.onClear : emptyAction?.run}
          />
        ) : null}

        {showTableBody ? (
          <List
            label="数据列表"
            columns={tracks.map((item) => item.track).join(" ")}
            minWidth={minWidth}
            stickyFirst={stickyFirst}
            className="cspms-data"
          >
            <ListHead
              columns={headers}
              sort={sort && { key: sort.columnId, dir: sort.direction }}
              onSort={handleSort}
            />
            {rows.map((row, index) => {
              const label = "name" in row ? row.name : "fileName" in row ? row.fileName : undefined
              const open = canOpenRow && !canOpenRow(row) ? undefined : onRowOpen
              return (
                <ListRow
                  data-slot="table-row"
                  selected={selected.has(row.id)}
                  key={row.id}
                  data-state={selected.has(row.id) ? "selected" : undefined}
                  className={open ? "cursor-pointer" : undefined}
                  tabIndex={open ? 0 : undefined}
                  onKeyDown={open && ((event) => {
                    // 只处理行自身的按键，行内输入、复选框与菜单保留各自的交互。
                    if (event.target !== event.currentTarget || event.defaultPrevented || event.nativeEvent.isComposing ||
                        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                    if (event.key === "Enter") {
                      event.preventDefault()
                      if (!event.repeat) open(row)
                    } else if (event.key === " " && selectionEnabled) {
                      event.preventDefault()
                      if (!event.repeat && rowSelectable(row)) toggleRow(row.id, !selected.has(row.id))
                    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                      const siblings = event.currentTarget.parentElement
                      if (!siblings) return
                      const targets = Array.from(siblings.querySelectorAll<HTMLElement>(
                        ':scope > [data-slot="table-row"][tabindex="0"]',
                      ))
                      const index = targets.indexOf(event.currentTarget)
                      let destination = index + (event.key === "ArrowDown" ? 1 : -1)
                      if (event.key === "Home") destination = 0
                      if (event.key === "End") destination = targets.length - 1
                      const next = targets[destination]
                      if (!next) return
                      event.preventDefault()
                      next.focus({ preventScroll: true })
                      next.scrollIntoView?.({ block: "nearest", inline: "nearest" })
                    }
                  })}
                  onClick={open && ((event) => {
                    const target = event.target as Element
                    // 操作列中的控件、浮层和选中文字不触发行详情。
                    if (!event.currentTarget.contains(target) || event.defaultPrevented) return
                    if (target.closest("[data-row-control], [contenteditable], [role=group], button, a, label, input, textarea, select, [role=checkbox], [role=switch], [role=combobox], [role=button]")) return
                    if (target.ownerDocument.getSelection()?.isCollapsed === false) return
                    open(row)
                  })}
                >
                  {selectionEnabled ? (
                    <div role="cell" data-slot="table-cell" data-row-control="">
                      <Checkbox
                        aria-label={typeof label === "string" && label ? "选择 " + label : "选择第 " + (index + 1) + " 行"}
                        checked={selected.has(row.id)}
                        disabled={!rowSelectable(row)}
                        onCheckedChange={(value) => toggleRow(row.id, value === true)}
                      />
                    </div>
                  ) : null}
                  {columns.map((column) => (
                    <div
                      key={column.id}
                      role="cell"
                      data-slot="table-cell"
                      data-column={column.id}
                      data-label={column.header}
                      data-primary={column.id === primaryColumn || undefined}
                      className={cn(
                        column.className,
                        countColumns.has(column.id) && "ly-num ly-r text-right",
                        secondaryColumns.has(column.id) && column.id !== primaryColumn && "ly-footnote text-muted-foreground",
                      )}
                    >
                      {column.render(row)}
                    </div>
                  ))}
                </ListRow>
              )
            })}
          </List>
        ) : null}
      </div>

      {loadState !== "error" && paginationTotal !== 0 && (
        <Pagination
          total={paginationTotal}
          page={safePage}
          pageSize={pagination.pageSize}
          onPageChange={(next) => {
            if (next !== safePage && selectionEnabled && selected.size) onSelectedIdsChange?.(new Set())
            pagination.onPageChange(next)
          }}
        />
      )}
    </section>
  )
}

export { ListPage }