import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "cn"

type TableSkeletonProps = {
  rows?: number
  /** 每列占位宽度（px），最后一列逐行递减以模拟长短不一的文本。 */
  columnWidths?: number[]
  rowClassName?: string
  className?: string
}

/** 表格骨架占位：行高与真实表格一致，避免数据到达时版面跳动。 */
function TableSkeleton({
  rows = 6,
  columnWidths = [40, 64, 120, 140, 320, 64, 48, 72],
  rowClassName = "h-11",
  className,
}: TableSkeletonProps) {
  const lastColumn = columnWidths.length - 1

  return (
    <div data-slot="table-skeleton" aria-hidden="true" className={cn("divide-y", className)}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className={cn("flex items-center gap-6 px-4", rowClassName)}>
          {columnWidths.map((width, column) => (
            <Skeleton
              key={column}
              className="h-3.5 rounded"
              style={{
                width: column === lastColumn ? `${Math.max(24, width - row * 18)}px` : `${width}px`,
              }}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

export { TableSkeleton }
export type { TableSkeletonProps }
