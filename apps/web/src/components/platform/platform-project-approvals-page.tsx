import { SuccessFeedback } from "@/components/business/success-feedback"
import { FilterActions } from "@/components/list/filter-actions"
import { DetailGrid } from "@/components/business/detail-grid"
import { Section, SearchField, Toolbar } from "@lanyun/ui"
import { FilterSelect } from "@/components/list/filter-select"
import { formatLocalDateTime } from "@/lib/local-date-time"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Eye } from "lucide-react"

import type { PlatformFeeAccount } from "@/lib/api/platform-home-stats"
import { feeBalance, ProjectFeeDialog, Settlement, ReviewHistory, feeText, type ProjectFeeRecord } from "@/components/company/project-fee-dialog"
import { StatusTag } from "@/components/business/status-tag"
import { ListPage, type ListColumn } from "@/components/list"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { apiRequest, type ApiResult } from "@/lib/api/client"
import type { ApiError, NetworkError } from "@/lib/api/errors"
import type { Tone } from "@/lib/status-tones"

export const PLATFORM_PROJECT_STATUSES = [
  "in_progress",
  "closing",
  "closed",
] as const

export type PlatformProjectStatus = (typeof PLATFORM_PROJECT_STATUSES)[number]

/** 立达 §6.10 状态文案：「结束申请」没有「中」字。 */
export const PLATFORM_STATUS_LABELS: Readonly<Record<PlatformProjectStatus, string>> = {
  in_progress: "进行中",
  closing: "结束申请",
  closed: "已结束",
}

const STATUS_TONES: Readonly<Record<PlatformProjectStatus, Tone>> = {
  in_progress: "emerald",
  closing: "sky",
  closed: "gray",
}

export type PlatformProjectRow = {
  id: string
  tenantId: string
  tenantName: string
  tenantActive?: boolean
  canSettle?: boolean
  reviewVersion?: string
  priceReviewRequired?: boolean
  approvedCost?: string | null
  feePerDay?: string | null
  collectedFee?: string | null
  code: string
  name: string
  status: PlatformProjectStatus
  startDate: string
  endDate: string | null
  createdAt: string
  cost: string | null
  applyCost: string | null
  applyRemark: string | null
  contactName: string | null
  contactPhone: string | null
}

export type PlatformProjectStatusEvent = {
  id: string
  fromStatus: PlatformProjectStatus
  toStatus: PlatformProjectStatus
  actorName: string | null
  actorScope: "tenant" | "platform"
  reason: string | null
  at: string
}

export type PlatformProjectDetail = PlatformProjectRow & {
  account?: PlatformFeeAccount
  fees?: ProjectFeeRecord[]
  events: PlatformProjectStatusEvent[]
}

export type PlatformProjectList = {
  items: PlatformProjectRow[]
  total: number
  page: number
  pageSize: number
}

export type PlatformProjectsApi = {
  listProjects: (query: {
    q?: string
    tenantId?: string
    page: number
    pageSize: number
    status?: PlatformProjectStatus
  }) => Promise<ApiResult<PlatformProjectList>>
  getProject: (projectId: string) => Promise<ApiResult<PlatformProjectDetail>>
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createPlatformProjectsApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
): PlatformProjectsApi {
  return {
    listProjects: ({ page, pageSize, status, q, tenantId }) => {
      const search = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
      if (q) search.set("q", q)
      if (tenantId) search.set("tenantId", tenantId)
      if (status !== undefined) search.set("status", status)
      return request<PlatformProjectList>(`/platform/projects?${search.toString()}`)
    },
    getProject: (projectId) =>
      request<PlatformProjectDetail>(`/platform/projects/${encodeURIComponent(projectId)}`),
  }
}

function errorMessage(
  error: ApiError | NetworkError,
  fallback = "操作失败，请稍后重试",
): string {
  return error.message.length > 0 ? error.message : fallback
}

function formatDateTime(value: string): string {
  return formatLocalDateTime(value)
}

function statusTag(status: PlatformProjectStatus) {
  return <StatusTag status={PLATFORM_STATUS_LABELS[status]} tone={STATUS_TONES[status]} />
}

type DetailState = {
  open: boolean
  loading: boolean
  detail: PlatformProjectDetail | null
  error: string | undefined
}

const CLOSED_DETAIL: DetailState = { open: false, loading: false, detail: null, error: undefined }

function DetailFields({ detail }: { detail: PlatformProjectDetail }) {
  return (
    <>
      <Section title={detail.name} actions={statusTag(detail.status)}>
        <DetailGrid items={[
          { label: "所属公司", value: detail.tenantName },
          { label: "联系人", value: detail.contactName },
          { label: "联系方式", value: detail.contactPhone },
          { label: "创建时间", value: formatDateTime(detail.createdAt) },
          { label: "项目信息", value: detail.applyRemark, wide: true },
        ]} />
      </Section>
      <Section title="项目费用">
        <DetailGrid items={[
          { label: "公司使用费", value: feeText(detail.cost) },
          { label: "原申请价", value: feeText(detail.applyCost) },
          { label: "参考日单价", value: feeText(detail.feePerDay) },
          { label: "平台核准价", value: detail.approvedCost == null ? "未定价" : feeText(detail.approvedCost) },
          { label: "核对结果", value: feeBalance(detail.approvedCost, detail.collectedFee ?? (detail.account?.terms.length ? "0" : null)) },
          { label: "累计实收", value: feeText(detail.collectedFee) },
        ]} />
      </Section>
    </>
  )
}

export interface PlatformProjectsPageProps {
  api?: PlatformProjectsApi
  pageSize?: number
}

export function PlatformProjectsPage({ api: injectedApi, pageSize = 10 }: PlatformProjectsPageProps) {
  const api = useMemo(() => injectedApi ?? createPlatformProjectsApi(), [injectedApi])
  const [tenantId, setTenantId] = useState(() => new URLSearchParams(window.location.search).get("tenantId") ?? "")
  const [statusInput, setStatusInput] = useState<string>("all")
  const [appliedStatus, setAppliedStatus] = useState<string>("all")
  const [keyword, setKeyword] = useState("")
  const [query, setQuery] = useState("")
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<PlatformProjectRow[]>([])
  const [total, setTotal] = useState(0)
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [refreshKey, setRefreshKey] = useState(0)
  useEffect(() => {
    let active = true
    setLoadState("loading")
    setLoadError(undefined)
    void api
      .listProjects({
        page,
        pageSize,
        q: query || undefined,
        tenantId: tenantId || undefined,
        status:
          appliedStatus === "all" ? undefined : (appliedStatus as PlatformProjectStatus),
      })
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setItems([])
          setTotal(0)
          setLoadError(errorMessage(result.error))
          setLoadState("error")
          return
        }
        setItems(result.data.items)
        setTotal(result.data.total)
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      })
    return () => {
      active = false
    }
  }, [api, page, pageSize, appliedStatus, query, tenantId, refreshKey])

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), [])

  const [detailState, setDetailState] = useState<DetailState>(CLOSED_DETAIL)
  const detailRequest = useRef(0)
  const [billingProject, setBillingProject] = useState<PlatformProjectRow | null>(null)
  const [saved, setSaved] = useState("")
  const openDetail = useCallback(
    async (projectId: string) => {
      setSaved("")
      setDetailState({ open: true, loading: true, detail: null, error: undefined })
      const requestId = ++detailRequest.current
      const result = await api.getProject(projectId)
      if (requestId !== detailRequest.current) return
      setDetailState(
        result.ok
          ? { open: true, loading: false, detail: result.data, error: undefined }
          : {
              open: true,
              loading: false,
              detail: null,
              error: errorMessage(result.error, "获取详情失败"),
            },
      )
    },
    [api],
  )

  function closeDetail() {
    detailRequest.current += 1
    setDetailState(CLOSED_DETAIL)
  }

  const columns = useMemo<ListColumn<PlatformProjectRow>[]>(() => {
    return [
      {
        id: "name", header: "项目名称", render: (row) => (
          <span className="block truncate font-medium" title={row.name}>{row.name}</span>
        ),
      },
      { id: "status", header: "状态", render: (row) => statusTag(row.status) },
      { id: "tenantName", header: "所属公司", render: (row) => <span className="block truncate" title={row.tenantName}>{row.tenantName}</span> },
      {
        id: "approvedCost", header: "平台核准价（元）", className: "ly-num ly-r text-right",
        render: (row) => row.approvedCost == null ? "未定价" : feeText(row.approvedCost),
      },
      {
        id: "collectedFee",
        header: "累计实收（元）",
        className: "ly-num ly-r text-right",
        render: (row) => feeText(row.collectedFee),
      },
      {
        id: "actions",
        header: "操作",
        className: "w-44",
        render: (row) => (
          <div className="flex items-center gap-2">
            <Button size="xs" variant="outline" onClick={() => void openDetail(row.id)}>
              <Eye className="size-3.5" aria-hidden="true" />
              查看详情
            </Button>
            {(row.canSettle ?? (row.tenantActive && ["in_progress", "closing", "closed"].includes(row.status))) && (
              <Button size="xs" variant="outline" onClick={() => {
                setSaved("")
                setBillingProject(row)
              }}>{row.priceReviewRequired ? "核价登记" : row.tenantActive ? "收费登记" : "办理结算"}</Button>
            )}
          </div>
        ),
      },
    ]
  }, [openDetail])

  const resetFilters = () => {
    setQuery("")
    setKeyword("")
    setTenantId("")
    window.history.replaceState(window.history.state, "", window.location.pathname)
    setStatusInput("all")
    setAppliedStatus("all")
    setPage(1)
  }

  const filters = (
    <form
      className="min-w-0"
      onSubmit={(event) => {
        event.preventDefault()
        setPage(1)
        setAppliedStatus(statusInput)
        setQuery(keyword.trim())
        refresh()
      }}
    >
      <Toolbar className="page-toolbar"
      >
        <div className="space-y-1">
          <label htmlFor="platform-project-status" className="ly-footnote text-muted-foreground">
            项目状态
          </label>
          <FilterSelect
            id="platform-project-status"
            className="w-40"
            value={statusInput}
            onValueChange={(value) => setStatusInput(value ?? "all")}
            options={[{ value: "all", label: "全部" }, ...PLATFORM_PROJECT_STATUSES.map((status) => ({ value: status, label: PLATFORM_STATUS_LABELS[status] }))]}
          />
        </div>
        <SearchField aria-label="公司或项目" className="w-60" placeholder="公司或项目名称" value={keyword} maxLength={120}
          onChange={(e) => setKeyword(e.target.value)} />
        <FilterActions onReset={resetFilters} />
      </Toolbar>
    </form>
  )

  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      <h2 className="sr-only">项目收费</h2>
      {tenantId && <p className="ly-body text-muted-foreground">
        当前仅显示{items[0]?.tenantName ?? "所选公司"}的项目，重置后查看全部公司。
      </p>}

      {saved && <SuccessFeedback message={saved} />}
      <ListPage
        primaryColumn="name"
        loadState={loadState}
        columns={columns}
        rows={items}
        onRowOpen={(row) => void openDetail(row.id)}
        pagination={{ total, page, pageSize, onPageChange: setPage }}
        appliedFilters={{
          onClear: resetFilters,
          items: [
            {
              label: "项目状态",
              value: appliedStatus === "all" ? "" : PLATFORM_STATUS_LABELS[appliedStatus as PlatformProjectStatus],
              remove: () => {
                setAppliedStatus("all")
                setStatusInput("all")
                setPage(1)
              },
            },
            {
              label: "关键词",
              value: query,
              remove: () => {
                setQuery("")
                setKeyword("")
                setPage(1)
              },
            },
          ],
        }}
        filters={filters}
        errorTitle="加载失败"
        errorDescription={loadError ?? "请稍后重试。"}
        onRetry={refresh}
        emptyTitle="暂无数据"
        emptyDescription="当前筛选条件下没有项目。"
      />

      <Dialog open={detailState.open} onOpenChange={(open) => { if (!open) closeDetail() }}>
        <DialogContent kind="detail">
          <DialogHeader>
            <DialogTitle>项目详情</DialogTitle>
            <DialogDescription>只读详情，不提供修改。</DialogDescription>
          </DialogHeader>
          {detailState.loading && <p role="status" className="ly-body text-muted-foreground">正在加载项目信息…</p>}
          {detailState.error && <p role="alert" className="ly-body text-destructive">{detailState.error}</p>}
          {detailState.detail && (
            <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
              <DetailFields detail={detailState.detail} />
              <Settlement account={detailState.detail.account} />
              <ReviewHistory events={detailState.detail.events} fees={detailState.detail.fees} />
            </div>
          )}
        </DialogContent>
      </Dialog>
      {billingProject && (
        <ProjectFeeDialog
          project={billingProject}
          mode="billing"
          onClose={() => setBillingProject(null)}
          onSaved={(message) => {
            setBillingProject(null)
            setSaved(message)
            refresh()
          }}
        />
      )}
    </div>
  )
}