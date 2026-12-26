import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "@/components/ui/popover"
import { ChevronRight } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { useEffect, useState } from "react"

import { EmptyState } from "@/components/business/empty-state"
import { DashboardLoading } from "@/components/business/skeletons"
import { DonutChart, Grid, Page, Panel, RankList, Stack, Stat } from "@lanyun/ui"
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
    label: "监理公司",
    tone: "blue",
  },
  {
    key: "ownerUnit",
    label: "建设单位",
    tone: "green",
  },
  {
    key: "contractorUnit",
    label: "施工单位",
    tone: "purple",
  },
  {
    key: "authorityUnit",
    label: "主管部门",
    tone: "amber",
  },
] as const satisfies ReadonlyArray<{
  readonly key: Exclude<keyof PlatformAccountCounts, "total">
  readonly label: string
  readonly tone: string
}>

function unitCount(key: typeof ACCOUNT_CATEGORIES[number]["key"], count: number) {
  if (key === "authorityUnit") {
    return (
      <Popover>
        <PopoverTrigger render={<Button size="xs" variant="link" />} aria-label="查看主管部门">
          {formatCount(count)}
        </PopoverTrigger>
        <PopoverPortal>
          <PopoverPositioner align="end">
            <PopoverContent className="action-menu grid w-max p-1">
              <a className={buttonVariants({ variant: "ghost" })} href="/platform/authority/province">省级主管部门</a>
              <a className={buttonVariants({ variant: "ghost" })} href="/platform/authority/city">市级主管部门</a>
              <a className={buttonVariants({ variant: "ghost" })} href="/platform/authority/district">区级主管部门</a>
            </PopoverContent>
          </PopoverPositioner>
        </PopoverPortal>
      </Popover>
    )
  }
  const paths = {
    supervisionCompany: "/platform/company/accounts",
    ownerUnit: "/platform/construction/accounts",
    contractorUnit: "/platform/build/accounts",
  }
  return <a href={paths[key]} className="text-primary hover:underline">{formatCount(count)}</a>
}

function AccountCountsCard({ counts }: { counts: PlatformAccountCounts }) {
  return (
    <div role="region" aria-label="单位统计" data-slot="platform-user-accounts">
      <Panel title="单位统计">
        {counts.total === 0 ? (
          <EmptyState
            title="暂无数据"
            description="暂无已登记单位。"
          />
        ) : (
          <div className="account-chart">
            <DonutChart
              label={["单位总数" + formatCount(counts.total), ...ACCOUNT_CATEGORIES.map(({ key, label }) => label + formatCount(counts[key]))].join("，")}
              total={formatCount(counts.total)}
              totalLabel="单位总数"
              format={formatCount}
              data={ACCOUNT_CATEGORIES.map(({ key, label, tone }) => ({ label, tone, value: counts[key], display: unitCount(key, counts[key]) }))}
            />
          </div>
        )}
      </Panel>
    </div>
  )
}

/** 接口按公司成员数排序，客户前五名是同一份列表的前五行。 */
function CompanyRanking({ rows }: { rows: readonly PlatformTenantUserCount[] }) {
  return (
    <section aria-label="各公司成员数" data-slot="platform-user-customer-top">
      <h4 className="ly-body-strong mb-2">各公司成员数</h4>
      {rows.length === 0 ? (
        <EmptyState
          title="暂无数据"
          description="暂无监理公司。"
        />
      ) : (
        <RankList items={rows.map((row) => ({
          label: (
            <a className="inline-flex min-w-0 items-center gap-1 text-foreground hover:text-primary focus-visible:text-primary"
              href={`/platform/home/prices?tenantId=${encodeURIComponent(row.tenantId)}`}
              title={`查看${row.name}的项目明细`}>
              <span className="truncate">{row.name}</span>
              <ChevronRight size={14} strokeWidth={1.6} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            </a>
          ),
          value: row.userCount,
          display: row.staffCount == null ? formatCount(row.userCount) : (
            <a className="hover:text-primary hover:underline" href={`/platform/users?tenantId=${encodeURIComponent(row.tenantId)}`}
              title={`员工 ${formatCount(row.staffCount)} · 外部联系人 ${formatCount(row.contactCount ?? 0)} · 可用 ${formatCount(row.activeUserCount)}`}>
              {formatCount(row.userCount)}
            </a>
          ),
        }))} />
      )}
      {rows.length > 0 && (
        <details className="mt-3 ly-footnote text-muted-foreground">
          <summary className="w-fit cursor-pointer">统计口径</summary>
          <p className="mt-1">
            平台用户按账号去重。公司、成员和账号均启用才计入可用人数，外部联系人还需所属单位启用。
          </p>
          <p>同一用户在不同公司分别计入成员数。</p>
        </details>
      )}
    </section>
  )
}

function UsageCard({ usage }: { usage: PlatformUserStats["usage"] }) {
  return (
    <Panel title="平台使用用户数">
      {usage.totalUserCount === 0 ? (
        <>
          <div data-slot="platform-user-usage">
            <EmptyState title="暂无数据" description="平台还没有任何用户账号。" />
          </div>
          <CompanyRanking rows={usage.byTenant} />
        </>
      ) : (
        <Stack gap="lg" data-slot="platform-user-usage">
          <Grid columns={2}>
            <Stat label="用户总数" value={formatCount(usage.totalUserCount)} />
            <Stat label="可用用户数" value={formatCount(usage.activeUserCount)} />
          </Grid>
          <CompanyRanking rows={usage.byTenant} />
        </Stack>
      )}
    </Panel>
  )
}

export function PlatformUserStatsPage({ api = defaultApi }: { api?: PlatformUserStatsApi }) {
  const [loadedAt, setLoadedAt] = useState("")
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
        setLoadedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }))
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
    <Page bg="paper" width="full" layout="flow">
      <Stack direction="row" justify="between" gap="sm" wrap>
        <h2 className="sr-only">用户信息统计</h2>
        <Stack direction="row" gap="sm">
          {data && <span className="ly-footnote text-muted-foreground">读取于 {loadedAt}</span>}
          {loadState !== "error" && (
            <Button size="sm" variant="outline" loading={loadState === "loading"}
              onClick={() => setRefreshKey((key) => key + 1)}>刷新</Button>
          )}
        </Stack>
        <a href="/platform/home/prices?view=companies" className={buttonVariants({ variant: "outline", size: "sm" })}>
          查看各公司经营数据
        </a>
      </Stack>

      <div data-slot="platform-user-stats-page">
        {loadState === "error" ? (
          <PlatformStatsError
            message={loadError ?? "请稍后重试"}
            onRetry={() => setRefreshKey((value) => value + 1)}
          />
        ) : (
          <Grid columns="minmax(0, 1fr) minmax(0, 1.25fr)" gap="lg">
            {data ? <AccountCountsCard counts={data.accountCounts} /> : <DashboardLoading title="单位统计" />}
            {data ? (
              <div role="region" aria-label="平台使用用户数">
                <UsageCard usage={data.usage} />
              </div>
            ) : <DashboardLoading title="平台使用用户数" />}
          </Grid>
        )}
      </div>
    </Page>
  )
}
