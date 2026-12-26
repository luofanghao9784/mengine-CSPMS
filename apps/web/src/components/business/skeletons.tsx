import { Loader, Panel, Skeleton as LanyunSkeleton } from "@lanyun/ui"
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
            <LanyunSkeleton
              key={column}
              height={14}
              width={column === lastColumn ? Math.max(24, width - row * 18) : width}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

/** 首次进入看板时保留卡片标题，尚未确定页面内容时只显示加载标志。 */
function DashboardLoading({ title }: { title?: string }) {
  const indicator = (
    <div aria-busy="true" className="grid min-h-52 place-items-center">
      <Loader />
    </div>
  )
  return title ? <Panel title={title}>{indicator}</Panel> : indicator
}

export { TableSkeleton, DashboardLoading }
export type { TableSkeletonProps }
