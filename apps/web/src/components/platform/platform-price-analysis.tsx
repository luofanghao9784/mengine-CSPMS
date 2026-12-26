import { FilterSelect } from "@/components/list/filter-select"
import { ChevronRight } from "lucide-react"
import { formatLocalDateTime } from "@/lib/local-date-time"
import { Button as ActionButton, formatMoney, Tag } from "@lanyun/ui"
import { AGING_LABELS, FEE_OPERATIONS } from "@/lib/api/platform-home-stats"
import { feeBalance, feeText } from "@/components/company/project-fee-dialog"
import type { ListColumn } from "@/components/list/types"
import { Button } from "@/components/ui/button"
import type { BillingEntry, BillingState, Collection, CompanyPriceTotals, PlatformPriceProject, PlatformPriceStats } from "@/lib/api/platform-home-stats"
import { PLATFORM_STATUS_LABELS } from "./platform-project-approvals-page"

export const BILLING_LABELS = {
  overdue: "已逾期",
  review: "待核价",
  missing: "未登记实收",
  below: "未收齐",
  matched: "无差额",
  above: "多收",
}

export const PRICE_STATUS_LABELS = { ...PLATFORM_STATUS_LABELS, serving: "在服项目" }
type PriceStatus = keyof typeof PRICE_STATUS_LABELS

const stages = [
  ["in_progress", "inProgress"],
  ["closing", "closing"],
  ["closed", "closed"],
] as const

export function PriceFilters({
  summary, status, billing, onStatus, onBilling, collectionFilter,
}: {
  collectionFilter?: React.ReactNode
  summary?: PlatformPriceStats["summary"]
  status?: PriceStatus
  billing?: BillingState
  onStatus: (value?: PriceStatus) => void
  onBilling: (value?: BillingState) => void
}) {
  return (
    <>
      <FilterSelect aria-label="项目状态" value={status ?? ""}
        onValueChange={(value) => onStatus(value ? value as PriceStatus : undefined)}
        options={[
          { value: "", label: "全部状态" },
          { value: "serving", label: PRICE_STATUS_LABELS.serving },
          ...stages.map(([value, key]) => ({
            value,
            label: !status && summary?.[key] != null
              ? `${PLATFORM_STATUS_LABELS[value]} · ${summary[key]}` : PLATFORM_STATUS_LABELS[value],
          })),
        ]} />
      {collectionFilter ?? <FilterSelect aria-label="收费情况" value={billing ?? ""}
        onValueChange={(value) => onBilling(value ? value as BillingState : undefined)}
        options={[
          { value: "", label: "全部收费情况" },
          ...(Object.keys(BILLING_LABELS) as BillingState[]).map((value) => ({
            value,
            label: !billing && summary?.[value] != null
              ? `${BILLING_LABELS[value]} · ${summary[value]}` : BILLING_LABELS[value],
          })),
        ]} />}
    </>
  )
}

export function companyColumns(open: (id: string, reconcile?: boolean) => void): ListColumn<CompanyPriceTotals>[] {
  return [
    {
      id: "name", header: "监理公司",
      render: (row) => (
        <Button size="xs" variant="ghost" className="max-w-full" onClick={() => open(row.id)}>
          <span className="truncate" title={row.name}>{row.name}</span>
          {!row.active && <Tag>已停用</Tag>}
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      ),
    },
    {
      id: "approved", header: "核准价合计", className: "ly-num ly-r text-right",
      render: (row) => feeText(row.totalCost),
    },
    {
      id: "collected", header: "累计实收", className: "ly-num ly-r text-right font-semibold",
      render: (row) => feeText(row.totalAllCost),
    },
    {
      id: "rate", header: "可比项目回款率", className: "ly-num ly-r text-right",
      render: (row) => row.collectionRate == null ? "—" : `${row.collectionRate}%`,
    },
    {
      id: "remaining", header: "未收金额", className: "ly-num ly-r text-right",
      render: (row) => (
        <span className={row.overdue > 0 ? "text-destructive" : undefined}
          title={row.overdue > 0 ? `逾期 ${feeText(row.overdueAmount)}` : undefined}>
          {row.remaining == null ? "—" : feeText(row.remaining)}
        </span>
      ),
    },
    {
      id: "review", header: "待核价 / 未登记实收", className: "ly-num ly-r text-right",
      render: (row) => `${row.review} / ${row.missing}`,
    },
    {
      id: "projectCount", header: "项目数", render: (row) => row.totalProjectCount,
    },
    {
      id: "actions", header: "操作", className: "w-24",
      render: (row) => row.priced ? (
        <ActionButton size="sm" variant="outline" onClick={() => open(row.id, true)}>项目对账</ActionButton>
      ) : <Button size="xs" variant="outline" onClick={() => open(row.id)}>查看项目</Button>,
    },
  ]
}

export function historyColumns(open: (project: { id: string; name: string }) => void): ListColumn<BillingEntry>[] {
  return [
    {
      id: "name", header: "项目名称",
      render: (row) => (
        <Button size="xs" variant="ghost" className="max-w-full"
          onClick={() => open({ id: row.projectId, name: row.name })}>
          <span className="truncate" title={[row.name, row.tenantName].filter(Boolean).join(" · ")}>{row.name}</span>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      ),
    },
    { id: "date", header: "业务日期", className: "tnum", render: (row) => row.occurredOn },
    {
      id: "operation", header: "类型", className: "w-20",
      render: (row) => row.operation ? FEE_OPERATIONS[row.operation] : "历史登记",
    },
    {
      id: "delta", header: "本次变动", className: "ly-num ly-r text-right font-semibold",
      render: (row) => row.delta == null ? "—" : formatMoney(row.delta, { signed: true }),
    },
    {
      id: "amount", header: "登记后累计实收", className: "ly-num ly-r text-right",
      render: (row) => feeText(row.amount),
    },
    {
      id: "note", header: "登记说明",
      render: (row) => <span className="block truncate" title={row.note ?? undefined}>{row.note ?? "—"}</span>,
    },
    {
      id: "actor", header: "登记人",
      render: (row) => <span title={formatLocalDateTime(row.at)}>{row.actorName}</span>,
    },
  ]
}

export function collectionAction(row: PlatformPriceProject, filter: Collection, reconcile: boolean) {
  if (!(row.canSettle ?? row.tenantActive)) return { label: "查看记录" }
  if (row.priceReviewRequired) return { label: "复核价格", action: "billing" } as const
  if (filter === "unplanned" && row.tenantActive) return { label: "安排账期", action: "billing" } as const
  if (filter === "unverified" || (reconcile && row.totalFee == null && Number(row.approvedCost) > 0)) {
    return { label: "核实实收", action: "billing" } as const
  }
  if (reconcile && !row.checked) return { label: "核对账目", action: "check" } as const
  if (!row.tenantActive && !["review", "scheduled", "chase", "broken", "promised"].includes(filter)) return { label: "办理结算" }
  if (Number(row.approvedCost) > Number(row.totalFee)) return { label: "跟进收款", action: "follow" } as const
  if (!row.checked) return { label: "核对账目", action: "check" } as const
  return { label: "收费登记" }
}

export function collectionColumns(
  filter: Collection, reconcile: boolean, open: (row: PlatformPriceProject) => void,
): ListColumn<PlatformPriceProject>[] {
  const money = "ly-num ly-r text-right"
  const aging = Object.hasOwn(AGING_LABELS, filter)
  const period = filter === "today" ? "dueToday" : filter === "upcoming" ? "upcoming" : filter === "month" ? "monthDue" : null
  return [
    {
      id: "name", header: "项目名称", className: "w-40",
      render: (row) => (
        <span className="block truncate font-medium" title={[row.name, row.tenantName].filter(Boolean).join(" · ")}>{row.name}</span>
      ),
    },
    { id: "approved", header: "核准价", className: money, render: (row) => formatMoney(row.approvedCost) },
    { id: "paid", header: "累计实收", className: money, render: (row) => feeText(row.totalFee) },
    {
      id: "balance", header: aging ? "项目未收" : "未收金额", className: money,
      render: (row) => (
        <strong className={Number(row.overdueAmount) > 0 ? "text-destructive" : undefined}
          title={row.billing === "above" ? feeBalance(row.approvedCost, row.totalFee)
            : Number(row.overdueAmount) > 0 ? `逾期 ${formatMoney(row.overdueAmount)}` : undefined}>
          {row.remaining == null ? "待核实" : formatMoney(row.remaining)}
        </strong>
      ),
    },
    {
      id: "due", header: aging ? "本段未收" : filter === "nextMonth" ? "下月计划" : period === "dueToday" ? "今日到期未收" : period === "upcoming" ? "未来7天未收"
        : period === "monthDue" ? "本月到期金额" : "最早未收账期", className: money,
      render: (row) => aging ? <strong>{formatMoney(row.rangeAmount)}</strong>
        : filter === "nextMonth" ? formatMoney(row.rangeAmount) : period ? formatMoney(row[period]) : (
          <span className={row.overdueDays ? "text-destructive" : undefined}>
            {row.unplanned ? "未排账期" : row.nextDueDate ?? "—"}
          </span>
        ),
    },
    {
      id: "review", header: "跟进 / 对账", className: "w-44 max-w-full",
      render: (row) => {
        if (row.priceReviewRequired) return <Tag tone="amber">改价待复核</Tag>
        if (row.promiseState && filter !== "review" && filter !== "scheduled") {
          const broken = row.promiseState === "broken"
          return (
            <span className={broken ? "text-destructive" : "ly-num"} title={row.promiseOn ?? undefined}>
              {broken ? "逾期未兑现" : "承诺待收"} {formatMoney(row.promiseLeft)}
            </span>
          )
        }
        if (row.reviewOn) {
          return (
            <span className={row.reviewDue ? "text-destructive" : "ly-num"} title={row.followActor ?? undefined}>
              {row.reviewOn} 跟进
            </span>
          )
        }
        return row.checked ? "已对账" : "待对账"
      },
    },
    {
      id: "actions", header: "操作",
      render: (row) => (
        <ActionButton variant="outline" size="sm" onClick={() => open(row)}>
          {collectionAction(row, filter, reconcile).label}
        </ActionButton>
      ),
    },
  ]
}
