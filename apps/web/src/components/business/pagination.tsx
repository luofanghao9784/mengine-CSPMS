import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "cn"

type PaginationProps = {
  /** 总条数；-1 表示加载中。 */
  total?: number
  page?: number
  pageSize?: number
  onPageChange?: (page: number) => void
  className?: string
}

/** 计算分页按钮要展示的页码：首尾固定，当前页左右各一页，其余用省略号折叠。 */
export function pageItems(page: number, pageCount: number): (number | "gap")[] {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1)
  }

  const items: (number | "gap")[] = [1]
  const start = Math.max(2, page - 1)
  const end = Math.min(pageCount - 1, page + 1)

  if (start > 2) items.push("gap")
  for (let current = start; current <= end; current += 1) items.push(current)
  if (end < pageCount - 1) items.push("gap")
  items.push(pageCount)

  return items
}

/** 分页条：显示区间与总条数，页码按钮可用 Tab 聚焦、Enter / 空格切换。 */
function Pagination({
  total = 0,
  page = 1,
  pageSize = 10,
  onPageChange,
  className,
}: PaginationProps) {
  const loading = total < 0
  const safeTotal = Math.max(0, total)
  const pageCount = Math.max(1, Math.ceil(safeTotal / pageSize))
  const current = Math.min(Math.max(1, page), pageCount)
  const from = safeTotal === 0 ? 0 : (current - 1) * pageSize + 1
  const to = Math.min(safeTotal, current * pageSize)

  const summary = loading
    ? "加载中…"
    : safeTotal === 0
      ? "共 0 条"
      : `第 ${from}–${to} 条，共 ${safeTotal} 条`

  return (
    <nav
      data-slot="pagination"
      aria-label="分页"
      className={cn(
        "flex items-center justify-between gap-3 text-xs text-muted-foreground",
        className
      )}
    >
      <span className="tnum">{summary}</span>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="上一页"
          disabled={loading || current <= 1}
          onClick={() => onPageChange?.(current - 1)}
        >
          <ChevronLeft />
        </Button>
        {pageItems(current, loading ? 1 : pageCount).map((item, index) =>
          item === "gap" ? (
            <span key={`gap-${index}`} aria-hidden="true" className="px-1">
              …
            </span>
          ) : (
            <Button
              key={item}
              size="icon-sm"
              variant={item === current ? "outline" : "ghost"}
              aria-label={`第 ${item} 页`}
              aria-current={item === current ? "page" : undefined}
              disabled={loading}
              onClick={() => onPageChange?.(item)}
              className={cn(
                "tnum text-xs",
                item === current && "bg-card font-semibold text-foreground shadow-xs"
              )}
            >
              {item}
            </Button>
          )
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="下一页"
          disabled={loading || current >= pageCount}
          onClick={() => onPageChange?.(current + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </nav>
  )
}

export { Pagination }
export type { PaginationProps }
