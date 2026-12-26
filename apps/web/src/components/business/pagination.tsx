import { ListFoot, Pagination as NativePagination } from "@lanyun/ui"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "cn"

export type PaginationProps = {
  /** 总条数为负数表示正在获取。 */
  total?: number
  page?: number
  pageSize?: number
  onPageChange?: (page: number) => void
  className?: string
}

export function Pagination({ total = 0, page = 1, pageSize = 10, onPageChange, className }: PaginationProps) {
  const size = Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 10
  const current = Math.max(1, Math.min(page, Math.ceil(total / size)))

  return (
    <div data-slot="pagination" data-single={total <= size || undefined}>
      <ListFoot className={cn("cspms-pager", className)}>
        {total > 0 ? (
          <NativePagination page={current} pageSize={size} total={total} onChange={onPageChange} />
        ) : (
          // 原生分页在空数据时会显示「第 1–0 条」，此时不提供可点击页码。
          <nav aria-label="分页" className="ly-pager">
            <span>{total < 0 ? "加载中…" : "共 0 条"}</span>
            <button type="button" aria-label="上一页" disabled><ChevronLeft /></button>
            <button type="button" aria-current="page" aria-label="第 1 页" disabled>1</button>
            <button type="button" aria-label="下一页" disabled><ChevronRight /></button>
          </nav>
        )}
      </ListFoot>
    </div>
  )
}
