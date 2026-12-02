import { useEffect, useState, type ReactNode } from "react"

import { ListPage } from "@/components/list/list-page"
import type { ListColumn, ListLoadState } from "@/components/list/types"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import {
  getPlatformPriceStats,
  type PlatformPriceProject,
  type PlatformPriceStats,
} from "@/lib/api/platform-home-stats"
import type { ApiResult } from "@/lib/api/client"

import { formatCount, PendingValue } from "./platform-stats-shared"

export type PlatformPriceStatsApi = {
  getPlatformPriceStats: (query: {
    page: number
    pageSize: number
  }) => Promise<ApiResult<PlatformPriceStats>>
}

const defaultApi: PlatformPriceStatsApi = { getPlatformPriceStats }

const PAGE_SIZE = 10

type LoadState = "loading" | "ready" | "empty" | "error"

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "请稍后重试"
}

/**
 * 列顺序与列名对齐规格 §6.2：项目编号、项目名称、收费（元/日）、开始时间、结束时间、
 * 员工数、总计收费。收费两项在仓库没有字段，显示「待核」，不以 0 冒充。
 */
const COLUMNS: ListColumn<PlatformPriceProject>[] = [
  {
    id: "code",
    header: "项目编号",
    render: (row) => <span className="text-xs text-foreground tnum">{row.code}</span>,
  },
  {
    id: "name",
    header: "项目名称",
    render: (row) => <span className="text-xs text-foreground">{row.name}</span>,
  },
  {
    id: "feePerDay",
    header: "收费（元/日）",
    className: "text-right",
    render: (row) => <PendingValue label={`收费（元/日）：${row.code}`} />,
  },
  {
    id: "startDate",
    header: "开始时间",
    render: (row) => <span className="text-xs text-foreground tnum">{row.startDate}</span>,
  },
  {
    id: "endDate",
    header: "结束时间",
    render: (row) => (
      <span className="text-xs text-foreground tnum">{row.endDate ?? "—"}</span>
    ),
  },
  {
    id: "memberCount",
    header: "员工数",
    className: "text-right",
    render: (row) => (
      <span className="text-xs text-foreground tnum">{formatCount(row.memberCount)}</span>
    ),
  },
  {
    id: "totalFee",
    header: "总计收费",
    className: "text-right",
    render: (row) => <PendingValue label={`总计收费：${row.code}`} />,
  },
]

function SummaryCard({
  label,
  children,
  description,
}: {
  label: string
  children: ReactNode
  description?: string
}) {
  return (
    <Card role="region" aria-label={label} data-slot="platform-price-summary">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="text-2xl leading-none font-semibold text-foreground tnum">{children}</div>
        {description ? (
          <p className="mt-2 text-xs leading-5 text-muted-foreground">{description}</p>
        ) : null}
      </CardContent>
    </Card>
  )
}

export function PlatformPriceStatsPage({ api = defaultApi }: { api?: PlatformPriceStatsApi }) {
  const [page, setPage] = useState(1)
  const [data, setData] = useState<PlatformPriceStats | null>(null)
  const [loadState, setLoadState] = useState<LoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    let active = true
    setLoadState("loading")
    setLoadError(undefined)
    void Promise.resolve()
      .then(() => api.getPlatformPriceStats({ page, pageSize: PAGE_SIZE }))
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setData(null)
          setLoadError(errorMessage(result.error))
          setLoadState("error")
          return
        }
        setData(result.data)
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      })
      .catch((error: unknown) => {
        if (!active) return
        setData(null)
        setLoadError(
          error instanceof Error && error.message.length > 0 ? error.message : "请稍后重试",
        )
        setLoadState("error")
      })
    return () => {
      active = false
    }
  }, [api, page, refreshKey])

  const listState: ListLoadState =
    loadState === "error" ? "error" : data === null ? "loading" : loadState

  return (
    <div className="mx-auto w-full max-w-[1320px] px-6 py-8" data-slot="platform-price-stats-page">
      <header>
        <h2 className="text-xl leading-7 font-semibold text-foreground">价格统计</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          平台项目价目汇总与项目清单。收费类字段的规格口径与数据来源待核（规格 §6.2），
          本期只展示真实存在的项目编号、名称、起止时间与员工数。
        </p>
      </header>

      {data !== null ? (
        <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <SummaryCard label="项目总数" description="全部状态的项目">
            {formatCount(data.summary.totalProjectCount)}
          </SummaryCard>
          <SummaryCard label="平台使用用户数" description="与用户信息统计同口径">
            {formatCount(data.summary.totalUserCount)}
          </SummaryCard>
          <SummaryCard label="项目价目合计" description="收费字段待核，不估算">
            <PendingValue label="项目价目合计" />
          </SummaryCard>
          <SummaryCard label="总计收费" description="收费字段待核，不估算">
            <PendingValue label="总计收费" />
          </SummaryCard>
        </div>
      ) : null}

      <div className="mt-6">
        <ListPage
          data-slot="platform-price-list"
          loadState={listState}
          columns={COLUMNS}
          rows={data?.items ?? []}
          pagination={{
            total: data?.total ?? 0,
            page: data?.page ?? page,
            pageSize: PAGE_SIZE,
            onPageChange: setPage,
          }}
          errorTitle="统计加载失败"
          errorDescription={loadError ?? "请稍后重试"}
          onRetry={() => setRefreshKey((value) => value + 1)}
          emptyTitle="暂无项目价目数据"
          emptyDescription="平台上还没有项目，新增项目后再查看价目统计。"
        />
      </div>
    </div>
  )
}