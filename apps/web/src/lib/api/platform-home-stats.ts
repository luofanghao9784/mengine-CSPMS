import { apiRequest, type ApiResult } from "./client"

/** 与后端 `getPlatformUserStats` 响应一致。 */
export type PlatformAccountCounts = {
  total: number
  supervisionCompany: number
  ownerUnit: number
  contractorUnit: number
  authorityUnit: number
}

export type PlatformTenantUserCount = {
  tenantId: string
  name: string
  userCount: number
  staffCount?: number
  contactCount?: number
  activeUserCount: number
}

export type PlatformUserStats = {
  accountCounts: PlatformAccountCounts
  usage: {
    totalUserCount: number
    activeUserCount: number
    byTenant: PlatformTenantUserCount[]
  }
  customerTop: PlatformTenantUserCount[]
}

export const FEE_OPERATIONS = {
  receipt: "收款",
  refund: "退款",
  adjustment: "调账",
  rate: "日单价",
  schedule: "账期",
}

export type FeeTerm = { dueDate: string; amount: string }
export const PROMISE_LABELS = {
  pending: "待回款", partial: "部分到账", broken: "逾期未兑现", paid: "已兑现", paidLate: "逾期兑现",
  replaced: "已改约", withdrawn: "已撤销", changed: "账目变更已结束",
}

type PromiseProgress = {
  promiseOn?: string | null
  promiseAmount?: string | null
  promiseState?: keyof typeof PROMISE_LABELS | null
}

export type PlatformFeeAccount = PromiseProgress & {
  promiseLeft?: string | null
  today: string
  checked: boolean
  settled: boolean
  remaining: string | null
  overdue: string | null
  reviewOn: string | null
  nextDueDate: string | null
  nextAmount: string | null
  contacts: (PromiseProgress & {
    promisePaid?: string | null
    withdrawPromise?: boolean
    id: string
    actor: string
    at: string
    note: string
    approved: string
    collected: string | null
    remaining: string | null
    overdue: string
    dueDate: string | null
    reviewOn: string | null
  })[]
  terms: (FeeTerm & { remaining: string; overdue: boolean })[]
  refundSources: {
    id: string | null
    occurredOn: string | null
    amount: string | null
    available: string
    note: string | null
  }[]
}

export type BillingState = "overdue" | "review" | "missing" | "below" | "matched" | "above"

export const AGING_LABELS = {
  notDue: "未逾期", age30: "逾期1–30天", age60: "逾期31–60天", age90: "逾期61–90天", over90: "逾期超90天",
}

export type ReceivableAnalysis = {
  aging: Record<keyof typeof AGING_LABELS, { count: number; amount: string }>
  monthDue: string
  monthSettled: string
  monthLeft: string
  nextMonth: string
  upcoming: string
  dueToday: string
  promised: string
  promiseLeft: string
  broken: string
  remaining: string
  overdue: string
  unplanned: string
  unverified: number
}

export const COLLECTION_LABELS = {
  outstanding: "全部未收",
  overdue: "已逾期",
  chase: "待催收",
  broken: "承诺逾期未兑现",
  promised: "有效回款承诺",
  today: "今日到期",
  upcoming: "未来7天到期",
  nextMonth: "下月账期",
  ...AGING_LABELS,
  unplanned: "未排账期",
  unverified: "实收待核实",
  review: "跟进到期",
  scheduled: "跟进中",
  month: "本月账期",
  settled: "已结清",
  excess: "多收",
  unchecked: "待对账",
  checked: "已对账",
  all: "全部已核价",
}
export type Collection = keyof typeof COLLECTION_LABELS

export type PlatformPriceQuery = {
  collection?: Collection
  tenantId?: string
  q?: string
  status?: string
  billing?: BillingState
  companyPage?: number
  historyPage?: number
  from?: string
  to?: string
  page: number
  pageSize: number
}

export type PlatformPriceTotals = {
  totalProjectCount: number
  approvedCount: number
  collectedCount: number
  totalCost: string | null
  totalAllCost: string | null
  inProgress: number
  closing: number
  closed: number
  overdue: number
  overdueAmount: string | null
  review: number
  remaining: string | null
  missing: number
  below: number
  above: number
  matched: number
  monthDue: string
  dueToday: string
  upcoming: string
  unplanned: number
  unverified: number
  unverifiedCost: string | null
  checked: number
  priced: number
  pairedCount: number
  pairedCost: string | null
  pairedFee: string | null
  collectionRate: string | null
}

export type CompanyPriceTotals = PlatformPriceTotals & { id: string; name: string; active: boolean }

export type PlatformPriceProject = PromiseProgress & {
  promiseLeft?: string | null
  followActor?: string | null
  rangeAmount?: string | null
  tenantActive?: boolean
  canSettle?: boolean
  billing?: BillingState | null
  tenantName?: string
  status?: string
  cost?: string | null
  priceReviewRequired?: boolean
  nextDueDate?: string | null
  nextAmount?: string | null
  dueToday?: string | null
  upcoming?: string | null
  monthDue?: string | null
  overdueDays?: number | null
  reviewOn?: string | null
  reviewDue?: boolean
  unplanned?: boolean
  checked?: boolean
  settled?: boolean
  overdueAmount?: string | null
  remaining?: string | null
  approvedCost?: string | null
  id: string
  code: string
  name: string
  startDate: string
  endDate: string | null
  memberCount: number
  feePerDay: string | null
  totalFee: string | null
}

export type BillingEntry = {
  operation: keyof typeof FEE_OPERATIONS | null
  occurredOn: string
  delta: string | null
  projectId: string
  sourceDate: string | null
  sourceAmount: string | null
  sourceNote: string | null
  schedule: FeeTerm[] | null
  id: string
  tenantName: string
  name: string
  code: string
  actorName: string
  previousAmount: string | null
  amount: string | null
  feePerDay: string | null
  note: string | null
  at: string
}

export type PlatformPriceStats = {
  analysis?: ReceivableAnalysis
  history?: {
    total: number
    received: string
    refunded: string
    adjusted: string
    net: string
    items: BillingEntry[]
  }
  companies?: { id: string; name: string }[]
  byCompany?: CompanyPriceTotals[]
  summary: Partial<PlatformPriceTotals> & {
    companyCount?: number
    monthApproved?: string
    monthNet?: string
    totalProjectCount: number
    totalUserCount: number
    totalCost: string | null
    totalAllCost: string | null
  }
  items: PlatformPriceProject[]
  total: number
  page: number
  pageSize: number
}

export function getPlatformUserStats(): Promise<ApiResult<PlatformUserStats>> {
  return apiRequest<PlatformUserStats>("/platform/home/user-stats")
}

export function getPlatformPriceStats(query: PlatformPriceQuery): Promise<ApiResult<PlatformPriceStats>> {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(query.pageSize),
  })
  if (query.status) params.set("status", query.status)
  if (query.collection) params.set("collection", query.collection)
  if (query.billing) params.set("billing", query.billing)
  if (query.historyPage) params.set("historyPage", String(query.historyPage))
  if (query.from) params.set("from", query.from)
  if (query.to) params.set("to", query.to)
  if (query.companyPage) params.set("companyPage", String(query.companyPage))
  if (query.tenantId) params.set("tenantId", query.tenantId)
  if (query.q) params.set("q", query.q)
  return apiRequest<PlatformPriceStats>(`/platform/home/price-stats?${params.toString()}`)
}