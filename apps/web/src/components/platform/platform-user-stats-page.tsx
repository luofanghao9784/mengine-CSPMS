import { useEffect, useState } from "react"

import { EmptyState } from "@/components/business/empty-state"
import { CardGridSkeleton } from "@/components/business/skeletons"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  getPlatformUserStats,
  type PlatformAccountCounts,
  type PlatformTenantUserCount,
  type PlatformUserStats,
} from "@/lib/api/platform-home-stats"
import type { ApiResult } from "@/lib/api/client"

import { formatCount, PlatformStatsError } from "./platform-stats-shared"

export type PlatformUserStatsApi = {
  getPlatformUserStats: () => Promise<ApiResult<PlatformUserStats>>
}

const defaultApi: PlatformUserStatsApi = { getPlatformUserStats }

type LoadState = "loading" | "ready" | "error"

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "请稍后重试"
}

const ACCOUNT_CATEGORIES = [
  {
    key: "supervisionCompany",
    label: "监理公司账号",
    color: "var(--brand-500)",
  },
  {
    key: "ownerUnit",
    label: "建设单位账号",
    color: "#10b981",
  },
  {
    key: "contractorUnit",
    label: "施工单位账号",
    color: "#0ea5e9",
  },
  {
    key: "authorityUnit",
    label: "主管部门账号",
    color: "#f59e0b",
  },
] as const satisfies ReadonlyArray<{
  readonly key: Exclude<keyof PlatformAccountCounts, "total">
  readonly label: string
  readonly color: string
}>

/** 公司账户占比：纯 CSS 环形饼图，不引入图表库。 */
function accountDonutGradient(counts: PlatformAccountCounts): string {
  let cursor = 0
  const parts = ACCOUNT_CATEGORIES.map((category) => {
    const start = (cursor / counts.total) * 360
    cursor += counts[category.key]
    const end = (cursor / counts.total) * 360
    return `${category.color} ${start}deg ${end}deg`
  })
  return `conic-gradient(${parts.join(", ")})`
}

/** 公司账户统计：总量 + 四类账号占比；没有账号时显示空态。 */
function AccountCountsCard({ counts }: { counts: PlatformAccountCounts }) {
  return (
    <Card role="region" aria-label="公司账户统计" data-slot="platform-user-accounts">
      <CardHeader>
        <CardTitle>公司账户统计</CardTitle>
        <CardDescription>按平台现有公司账号与外部单位账号聚合</CardDescription>
      </CardHeader>
      <CardContent>
        {counts.total === 0 ? (
          <EmptyState
            title="暂无公司账户数据"
            description="平台上还没有监理公司、建设、施工或主管单位账号。"
          />
        ) : (
          <>
            <div className="flex flex-col items-center gap-5 sm:flex-row">
              <div
                aria-hidden="true"
                className="relative size-28 shrink-0 rounded-full"
                style={{ background: accountDonutGradient(counts) }}
              >
                <div className="absolute inset-[18px] flex flex-col items-center justify-center rounded-full bg-card">
                  <span className="text-xl leading-none font-semibold text-foreground tnum">
                    {formatCount(counts.total)}
                  </span>
                  <span className="mt-1 text-[10px] text-muted-foreground">总平台账号</span>
                </div>
              </div>
              <dl className="grid w-full gap-2">
                {ACCOUNT_CATEGORIES.map((category) => (
                  <div
                    key={category.key}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
                  >
                    <dt className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className="size-2 rounded-full"
                        style={{ backgroundColor: category.color }}
                      />
                      {category.label}
                    </dt>
                    <dd className="text-sm font-medium text-foreground tnum">
                      {formatCount(counts[category.key])}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** 平台使用用户数：总量 + 按公司账号数的条形列表。 */
function UsageCard({
  totalUserCount,
  activeUserCount,
  byTenant,
}: {
  totalUserCount: number
  activeUserCount: number
  byTenant: readonly PlatformTenantUserCount[]
}) {
  const maxUserCount = byTenant.reduce((max, row) => Math.max(max, row.userCount), 0)

  return (
    <Card role="region" aria-label="平台使用用户数" data-slot="platform-user-usage">
      <CardHeader>
        <CardTitle>平台使用用户数</CardTitle>
        <CardDescription>用户账号总数与启用情况，按监理公司分组</CardDescription>
      </CardHeader>
      <CardContent>
        {totalUserCount === 0 ? (
          <EmptyState title="暂无用户数据" description="平台还没有任何用户账号。" />
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-border px-3 py-2">
                <dt className="text-xs text-muted-foreground">用户总数</dt>
                <dd className="mt-1 text-xl font-semibold text-foreground tnum">
                  {formatCount(totalUserCount)}
                </dd>
              </div>
              <div className="rounded-lg border border-border px-3 py-2">
                <dt className="text-xs text-muted-foreground">启用用户数</dt>
                <dd className="mt-1 text-xl font-semibold text-foreground tnum">
                  {formatCount(activeUserCount)}
                </dd>
              </div>
            </dl>
            {byTenant.length === 0 ? (
              <p className="mt-4 text-xs text-muted-foreground">暂无公司成员账号。</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {byTenant.map((row) => (
                  <li key={row.tenantId} data-slot="platform-user-tenant">
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="truncate text-foreground">{row.name}</span>
                      <span className="shrink-0 text-muted-foreground tnum">
                        {formatCount(row.userCount)}（启用 {formatCount(row.activeUserCount)}）
                      </span>
                    </div>
                    <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-brand-500"
                        style={{
                          width: `${maxUserCount === 0 ? 0 : (row.userCount / maxUserCount) * 100}%`,
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** 客户分布：中国地图成本高，第一期用 TOP 列表代替（PENDING-CONFIRM PC-19）。 */
function CustomerTopCard({ rows }: { rows: readonly PlatformTenantUserCount[] }) {
  const maxUserCount = rows.reduce((max, row) => Math.max(max, row.userCount), 0)

  return (
    <Card
      role="region"
      aria-label="客户分布 TOP5"
      data-slot="platform-user-customer-top"
      className="xl:col-span-2"
    >
      <CardHeader>
        <CardTitle>客户分布 TOP5</CardTitle>
        <CardDescription>
          第一期用 TOP 列表代替中国地图（PC-19），不引入地图依赖，也不编造省份数据。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <EmptyState
            title="暂无客户分布数据"
            description="平台上还没有监理公司账号，无法生成客户分布 TOP 列表。"
          />
        ) : (
          <ol className="space-y-3">
            {rows.map((row, index) => (
              <li
                key={row.tenantId}
                data-slot="platform-customer-top-row"
                className="flex items-center gap-3"
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground tnum">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="truncate text-foreground">{row.name}</span>
                    <span className="shrink-0 text-muted-foreground tnum">
                      {formatCount(row.userCount)} 个账号
                    </span>
                  </div>
                  <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-brand-500"
                      style={{
                        width: `${maxUserCount === 0 ? 0 : (row.userCount / maxUserCount) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}

export function PlatformUserStatsPage({ api = defaultApi }: { api?: PlatformUserStatsApi }) {
  const [data, setData] = useState<PlatformUserStats | null>(null)
  const [loadState, setLoadState] = useState<LoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    let active = true
    setLoadState("loading")
    setLoadError(undefined)
    void Promise.resolve()
      .then(() => api.getPlatformUserStats())
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setData(null)
          setLoadError(errorMessage(result.error))
          setLoadState("error")
          return
        }
        setData(result.data)
        setLoadState("ready")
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
  }, [api, refreshKey])

  return (
    <div className="mx-auto w-full max-w-[1320px] px-6 py-8" data-slot="platform-user-stats-page">
      <header>
        <h2 className="text-xl leading-7 font-semibold text-foreground">用户信息统计</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          数据范围：全部平台账号与用户。立达界面的「时间范围」未见接口时间参数（规格 §6.1），
          本期不加无效筛选控件，口径待核。
        </p>
      </header>

      <div className="mt-6">
        {loadState === "error" ? (
          <PlatformStatsError
            message={loadError ?? "请稍后重试"}
            onRetry={() => setRefreshKey((value) => value + 1)}
          />
        ) : loadState === "loading" || data === null ? (
          <CardGridSkeleton cards={3} />
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            <AccountCountsCard counts={data.accountCounts} />
            <UsageCard
              totalUserCount={data.usage.totalUserCount}
              activeUserCount={data.usage.activeUserCount}
              byTenant={data.usage.byTenant}
            />
            <CustomerTopCard rows={data.customerTop} />
          </div>
        )}
      </div>
    </div>
  )
}