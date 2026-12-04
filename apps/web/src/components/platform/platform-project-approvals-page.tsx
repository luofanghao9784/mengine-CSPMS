import { useCallback, useEffect, useMemo, useState } from "react"
import { Search } from "lucide-react"

import { EmptyState } from "@/components/business/empty-state"
import { StatusTag } from "@/components/business/status-tag"
import { ListPage, type ListColumn } from "@/components/list"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { apiRequest, type ApiResult } from "@/lib/api/client"
import type { ApiError, NetworkError } from "@/lib/api/errors"
import type { Tone } from "@/lib/status-tones"

/** 平台审批队列：与后端 PLATFORM_APPROVAL_QUEUES 一一对应。 */
export type PlatformApprovalQueue = "new" | "price" | "close"

export const PLATFORM_APPROVAL_QUEUE_TITLES: Readonly<Record<PlatformApprovalQueue, string>> = {
  new: "新增项目申请",
  price: "价格商议申请",
  close: "项目结束申请",
}

export const PLATFORM_PROJECT_STATUSES = [
  "pending_approval",
  "negotiating",
  "in_progress",
  "closing",
  "closed",
] as const

export type PlatformProjectStatus = (typeof PLATFORM_PROJECT_STATUSES)[number]

/** 立达 §6.10 状态文案：「结束申请」没有「中」字。 */
export const PLATFORM_STATUS_LABELS: Readonly<Record<PlatformProjectStatus, string>> = {
  pending_approval: "待审批",
  negotiating: "商议中",
  in_progress: "进行中",
  closing: "结束申请",
  closed: "已结束",
}

const STATUS_TONES: Readonly<Record<PlatformProjectStatus, Tone>> = {
  pending_approval: "amber",
  negotiating: "violet",
  in_progress: "emerald",
  closing: "sky",
  closed: "gray",
}

export type PlatformProjectRow = {
  id: string
  tenantId: string
  tenantName: string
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
  events: PlatformProjectStatusEvent[]
}

export type PlatformProjectList = {
  items: PlatformProjectRow[]
  total: number
  page: number
  pageSize: number
}

export type PlatformApprovalDecision = {
  queue: PlatformApprovalQueue
  action: "approve" | "negotiate"
}

export type PlatformApprovalDecisionResult = {
  project: { id: string; status: PlatformProjectStatus }
  event: {
    id: string
    fromStatus: PlatformProjectStatus
    toStatus: PlatformProjectStatus
    actorUserId: string | null
    actorScope: "tenant" | "platform"
    reason: string | null
    at: string
  }
}

export type PlatformProjectsApi = {
  listQueue: (query: {
    queue: PlatformApprovalQueue
    page: number
    pageSize: number
  }) => Promise<ApiResult<PlatformProjectList>>
  listProjects: (query: {
    page: number
    pageSize: number
    status?: PlatformProjectStatus
  }) => Promise<ApiResult<PlatformProjectList>>
  getProject: (projectId: string) => Promise<ApiResult<PlatformProjectDetail>>
  decide: (
    projectId: string,
    input: PlatformApprovalDecision,
  ) => Promise<ApiResult<PlatformApprovalDecisionResult>>
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createPlatformProjectsApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
): PlatformProjectsApi {
  return {
    listQueue: ({ queue, page, pageSize }) => {
      const search = new URLSearchParams({
        queue,
        page: String(page),
        pageSize: String(pageSize),
      })
      return request<PlatformProjectList>(`/platform/project-approvals?${search.toString()}`)
    },
    listProjects: ({ page, pageSize, status }) => {
      const search = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
      if (status !== undefined) search.set("status", status)
      return request<PlatformProjectList>(`/platform/projects?${search.toString()}`)
    },
    getProject: (projectId) =>
      request<PlatformProjectDetail>(`/platform/projects/${encodeURIComponent(projectId)}`),
    decide: (projectId, input) =>
      request<PlatformApprovalDecisionResult>(
        `/platform/project-approvals/${encodeURIComponent(projectId)}/decision`,
        { method: "POST", body: input },
      ),
  }
}

function errorMessage(
  error: ApiError | NetworkError,
  fallback = "操作失败，请稍后重试",
): string {
  return error.message.length > 0 ? error.message : fallback
}

function formatDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString("zh-CN", { hour12: false })
}

function formatMoney(value: string | null): string {
  return value === null || value.length === 0 ? "—" : value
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
  const rows: readonly { readonly label: string; readonly value: string }[] = [
    { label: "项目名称", value: detail.name },
    { label: "项目编号", value: detail.code },
    { label: "申请公司", value: detail.tenantName },
    { label: "联系人", value: detail.contactName ?? "—" },
    { label: "联系方式", value: detail.contactPhone ?? "—" },
    { label: "当前费用", value: formatMoney(detail.cost) },
    { label: "申请费用", value: formatMoney(detail.applyCost) },
    { label: "项目信息", value: detail.applyRemark ?? "—" },
    { label: "项目状态", value: PLATFORM_STATUS_LABELS[detail.status] },
    { label: "创建时间", value: formatDateTime(detail.createdAt) },
  ]
  return (
    <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-2 text-sm">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="break-words text-foreground">{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

export interface PlatformProjectQueuePageProps {
  queue: PlatformApprovalQueue
  api?: PlatformProjectsApi
  pageSize?: number
}

/**
 * F-89 平台审批队列（规格 §6.4～§6.6）：列表列照立达，
 * 「审核」弹窗展示项目信息并提供 同意 / 商议；结束申请只有 同意。
 */
export function PlatformProjectQueuePage({
  queue,
  api: injectedApi,
  pageSize = 10,
}: PlatformProjectQueuePageProps) {
  const api = useMemo(() => injectedApi ?? createPlatformProjectsApi(), [injectedApi])
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<PlatformProjectRow[]>([])
  const [total, setTotal] = useState(0)
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [refreshKey, setRefreshKey] = useState(0)
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(null)
  const [detailState, setDetailState] = useState<DetailState>(CLOSED_DETAIL)
  const [deciding, setDeciding] = useState(false)

  useEffect(() => {
    let active = true
    setLoadState("loading")
    setLoadError(undefined)
    void api.listQueue({ queue, page, pageSize }).then((result) => {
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
  }, [api, queue, page, pageSize, refreshKey])

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), [])

  const openDetail = useCallback(
    async (projectId: string) => {
      setDetailState({ open: true, loading: true, detail: null, error: undefined })
      const result = await api.getProject(projectId)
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

  const closeDetail = useCallback(() => {
    setDetailState(CLOSED_DETAIL)
  }, [])

  const runDecision = useCallback(
    async (action: "approve" | "negotiate") => {
      const detail = detailState.detail
      if (detail === null || deciding) return
      setDeciding(true)
      const result = await api.decide(detail.id, { queue, action })
      setDeciding(false)
      if (!result.ok) {
        setDetailState((current) => ({
          ...current,
          error: errorMessage(result.error, "提交失败"),
        }))
        return
      }
      setFeedback({
        kind: "success",
        message:
          action === "approve"
            ? `项目「${detail.name}」已同意，当前状态：${PLATFORM_STATUS_LABELS[result.data.project.status]}`
            : `项目「${detail.name}」已转商议`,
      })
      closeDetail()
      refresh()
    },
    [api, queue, detailState.detail, deciding, closeDetail, refresh],
  )

  const columns = useMemo<ListColumn<PlatformProjectRow>[]>(() => {
    return [
      { id: "name", header: "项目名称", render: (row) => row.name },
      { id: "tenantName", header: "申请公司", render: (row) => row.tenantName },
      { id: "contactName", header: "联系人", render: (row) => row.contactName ?? "—" },
      { id: "contactPhone", header: "联系方式", render: (row) => row.contactPhone ?? "—" },
      {
        id: "cost",
        header: "收费",
        className: "tnum",
        render: (row) => formatMoney(row.applyCost ?? row.cost),
      },
      {
        id: "actions",
        header: "操作",
        render: (row) => (
          <Button size="sm" variant="outline" onClick={() => void openDetail(row.id)}>
            审核
          </Button>
        ),
      },
    ]
  }, [openDetail])

  return (
    <div className="mx-auto flex max-w-[1180px] flex-col gap-4">
      <h2 className="text-xl leading-7 font-semibold text-foreground">
        {PLATFORM_APPROVAL_QUEUE_TITLES[queue]}
      </h2>

      {feedback ? (
        <p
          role={feedback.kind === "error" ? "alert" : "status"}
          className={
            feedback.kind === "error"
              ? "rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
              : "rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700"
          }
        >
          {feedback.message}
        </p>
      ) : null}

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={items}
        pagination={{ total, page, pageSize, onPageChange: setPage }}
        errorTitle="加载失败"
        errorDescription={loadError ?? "请稍后重试。"}
        onRetry={refresh}
        emptyTitle="暂无数据"
        emptyDescription={`当前没有${PLATFORM_APPROVAL_QUEUE_TITLES[queue]}。`}
      />

      <Dialog
        open={detailState.open}
        onOpenChange={(open) => {
          if (!open) closeDetail()
        }}
      >
        <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>审核</DialogTitle>
            <DialogDescription>{PLATFORM_APPROVAL_QUEUE_TITLES[queue]}</DialogDescription>
          </DialogHeader>
          {detailState.loading ? (
            <p className="text-sm text-muted-foreground" role="status">
              正在加载项目信息…
            </p>
          ) : null}
          {detailState.detail !== null ? <DetailFields detail={detailState.detail} /> : null}
          {detailState.error !== undefined ? (
            <p role="alert" className="text-sm text-destructive">
              {detailState.error}
            </p>
          ) : null}
          {!detailState.loading && detailState.detail === null && detailState.error === undefined ? (
            <EmptyState title="没有项目信息" description="请刷新列表后重试。" />
          ) : null}
          {queue === "price" ? (
            <p className="text-xs text-muted-foreground">
              「商议」在商议中阶段的流转规格待核（PC-7），当前按钮不可用，不会改变项目状态。
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={closeDetail}>
              取消
            </Button>
            {queue === "price" ? (
              <Button
                variant="outline"
                disabled
                title="「商议」在商议中阶段的流转规格待核（PC-7）"
              >
                商议（待核）
              </Button>
            ) : queue === "new" ? (
              <Button
                variant="outline"
                disabled={deciding || detailState.detail === null}
                onClick={() => void runDecision("negotiate")}
              >
                商议
              </Button>
            ) : null}
            <Button
              disabled={deciding || detailState.detail === null}
              onClick={() => void runDecision("approve")}
            >
              同意
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export interface PlatformProjectsPageProps {
  api?: PlatformProjectsApi
  pageSize?: number
}

/**
 * F-89 全系统项目管理（规格 §6.10）：五态筛选、只读详情。
 * 列名与状态文案照立达（「结束申请」无「中」字）；不提供改 remark 的写操作。
 */
export function PlatformProjectsPage({ api: injectedApi, pageSize = 10 }: PlatformProjectsPageProps) {
  const api = useMemo(() => injectedApi ?? createPlatformProjectsApi(), [injectedApi])
  const [statusInput, setStatusInput] = useState<string>("all")
  const [appliedStatus, setAppliedStatus] = useState<string>("all")
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<PlatformProjectRow[]>([])
  const [total, setTotal] = useState(0)
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [refreshKey, setRefreshKey] = useState(0)
  const [detailState, setDetailState] = useState<DetailState>(CLOSED_DETAIL)

  useEffect(() => {
    let active = true
    setLoadState("loading")
    setLoadError(undefined)
    void api
      .listProjects({
        page,
        pageSize,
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
  }, [api, page, pageSize, appliedStatus, refreshKey])

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), [])

  const openDetail = useCallback(
    async (projectId: string) => {
      setDetailState({ open: true, loading: true, detail: null, error: undefined })
      const result = await api.getProject(projectId)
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

  const closeDetail = useCallback(() => setDetailState(CLOSED_DETAIL), [])

  const columns = useMemo<ListColumn<PlatformProjectRow>[]>(() => {
    return [
      { id: "name", header: "项目名称", render: (row) => row.name },
      { id: "tenantName", header: "申请公司", render: (row) => row.tenantName },
      {
        id: "createdAt",
        header: "创建时间",
        render: (row) => <span className="tnum">{formatDateTime(row.createdAt)}</span>,
      },
      { id: "status", header: "状态", render: (row) => statusTag(row.status) },
      {
        id: "actions",
        header: "操作",
        render: (row) => (
          <Button size="sm" variant="outline" onClick={() => void openDetail(row.id)}>
            审核
          </Button>
        ),
      },
    ]
  }, [openDetail])

  const filters = (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        setPage(1)
        setAppliedStatus(statusInput)
      }}
    >
      <div className="space-y-1">
        <label htmlFor="platform-project-status" className="text-xs text-muted-foreground">
          项目状态
        </label>
        <Select value={statusInput} onValueChange={(value) => setStatusInput(value ?? "all")}>
          <SelectTrigger id="platform-project-status" className="w-40">
            <SelectValue placeholder="全部" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部</SelectItem>
            {PLATFORM_PROJECT_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {PLATFORM_STATUS_LABELS[status]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button type="submit" size="sm" variant="outline">
        <Search className="size-3.5" aria-hidden="true" />
        查询
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          setStatusInput("all")
          setAppliedStatus("all")
          setPage(1)
        }}
      >
        重置
      </Button>
    </form>
  )

  return (
    <div className="mx-auto flex max-w-[1180px] flex-col gap-4">
      <h2 className="text-xl leading-7 font-semibold text-foreground">全系统项目管理</h2>

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={items}
        pagination={{ total, page, pageSize, onPageChange: setPage }}
        filters={filters}
        errorTitle="加载失败"
        errorDescription={loadError ?? "请稍后重试。"}
        onRetry={refresh}
        emptyTitle="暂无数据"
        emptyDescription="当前筛选条件下没有项目。"
      />

      <Dialog
        open={detailState.open}
        onOpenChange={(open) => {
          if (!open) closeDetail()
        }}
      >
        <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>项目详情</DialogTitle>
            <DialogDescription>只读详情，不提供修改。</DialogDescription>
          </DialogHeader>
          {detailState.loading ? (
            <p className="text-sm text-muted-foreground" role="status">
              正在加载项目信息…
            </p>
          ) : null}
          {detailState.detail !== null ? <DetailFields detail={detailState.detail} /> : null}
          {detailState.error !== undefined ? (
            <p role="alert" className="text-sm text-destructive">
              {detailState.error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={closeDetail}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}