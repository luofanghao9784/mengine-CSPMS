import type { ReactNode } from "react"

/** 列表数据态：加载中、可展示、空、错误。 */
export type ListLoadState = "loading" | "ready" | "empty" | "error"

export type ListSortDirection = "asc" | "desc"

export type ListSortState = {
  columnId: string
  direction: ListSortDirection
}

export type ListColumn<T> = {
  id: string
  header: string
  /** 是否允许点击表头排序。 */
  sortable?: boolean
  className?: string
  render: (row: T) => ReactNode
}

export type ListPagePagination = {
  total: number
  page: number
  pageSize: number
  onPageChange: (page: number) => void
}