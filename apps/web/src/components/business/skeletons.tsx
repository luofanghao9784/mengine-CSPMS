import { Skeleton } from "@/components/ui/skeleton"
import {
  Card,
  CardContent,
  CardHeader,
} from "@/components/ui/card"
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
    <div data-slot="table-skeleton" aria-hidden="true" className={cn("divide-y divide-border", className)}>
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

type CardGridSkeletonProps = {
  /** 卡片数量，默认 3。 */
  cards?: number
  className?: string
}

/** 卡片网格骨架：公司首页等项目卡片的加载占位。 */
function CardGridSkeleton({ cards = 3, className }: CardGridSkeletonProps) {
  return (
    <div
      data-slot="card-grid-skeleton"
      aria-busy="true"
      className={cn("grid gap-4 lg:grid-cols-2 2xl:grid-cols-3", className)}
    >
      {Array.from({ length: cards }, (_, index) => (
        <Card key={index} className="min-h-80">
          <CardHeader>
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-3 w-24" />
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-5/6" />
            <Skeleton className="h-20 w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

export { TableSkeleton, CardGridSkeleton }
export type { TableSkeletonProps, CardGridSkeletonProps }
