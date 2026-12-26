import { DetailGrid } from "@/components/business/detail-grid"
import { StatusTag } from "@/components/business/status-tag"
import { Button as ActionButton, Checkbox, DatePicker, FormGroup, FormRow, NumberField, Section, Segmented, Select, Stack, TextArea, Timeline, formatDate, formatMoney } from "@lanyun/ui"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { formatLocalDateTime } from "@/lib/local-date-time"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { FEE_OPERATIONS, PROMISE_LABELS, type FeeTerm, type PlatformFeeAccount } from "@/lib/api/platform-home-stats"
import { apiRequest } from "@/lib/api/client"
import { COMPANY_PROJECT_STATUS_LABELS, type CompanyProjectStatus } from "@/lib/api/company-projects"

import { formatProjectCostCents, parseProjectCostInput, PROJECT_COST_MAX_CENTS } from "./project-management"
import { formatSupervisionFeeProgress } from "./supervision-fee-progress"

const KIND_LABELS = {
  platform_offer: "平台报价",
  company_offer: "公司回价",
  approved: "平台核价",
  billing: "累计实收",
}

export type ProjectFeeRecord = {
  operation?: keyof typeof FEE_OPERATIONS | null
  delta?: string | null
  occurredOn?: string | null
  schedule?: FeeTerm[] | null
  refundOf?: string | null
  id: string
  kind: keyof typeof KIND_LABELS
  amount: string | null
  previousAmount: string | null
  feePerDay: string | null
  note: string | null
  actorName: string
  at: string
}

type ReviewEvent = {
  id: string
  fromStatus: CompanyProjectStatus
  toStatus: CompanyProjectStatus
  actorName: string | null
  actorScope: "tenant" | "platform"
  reason: string | null
  at: string
}

type Prices = {
  startDate?: string
  endDate?: string | null
  account?: PlatformFeeAccount
  status: CompanyProjectStatus
  reviewVersion: string
  cost: string | null
  priceReviewRequired: boolean
  approvedCost: string | null
  collectedFee?: string | null
  feePerDay?: string | null
  tenantActive?: boolean
  canSettle?: boolean
  tenantName?: string
  fees: ProjectFeeRecord[]
  events: ReviewEvent[]
}

export function feeText(value: string | null | undefined) {
  return value == null ? "未登记" : formatSupervisionFeeProgress(value)
}

function numeric(value: string | null | undefined) {
  return value == null ? null : Number(value)
}

export function feeBalance(price: string | null | undefined, amount: string | null | undefined) {
  if (price == null) return "未定价"
  const approved = parseProjectCostInput(price)
  if (amount == null) return approved.ok && approved.cents === 0 ? "零元" : "实收未登记"
  const collected = parseProjectCostInput(amount)
  if (!approved.ok || approved.cents == null || !collected.ok || collected.cents == null) return "—"
  const difference = approved.cents - collected.cents
  if (difference === 0) return approved.cents === 0 ? "零元" : "已收齐"
  return (difference > 0 ? "未收 " : "多收 ") + feeText(formatProjectCostCents(Math.abs(difference)))
}

function dateText(value: string) {
  return formatLocalDateTime(value)
}

export function Settlement({ account }: { account?: PlatformFeeAccount }) {
  if (!account?.terms.length) return null
  return (
    <Section title="账期核销" meta={`${account.terms.length} 期`}>
      <ol className="divide-y ly-body tnum">
        {account.terms.map((term) => (
          <li className="py-2" key={term.dueDate}>
            <Stack direction="row" gap="sm" justify="between" wrap>
              <span>{term.dueDate} 到期</span>
              <span>{feeText(term.amount)}</span>
              {Number(term.remaining) === 0 ? <span>已核销</span> : (
                <span className={term.overdue ? "text-destructive" : "text-muted-foreground"}>
                  {term.overdue ? "逾期 " : "未收 "}{feeText(term.remaining)}
                </span>
              )}
            </Stack>
          </li>
        ))}
      </ol>
    </Section>
  )
}

export function ScheduleSnapshot({ terms }: { terms: FeeTerm[] }) {
  if (!terms.length) return <p>已清空账期</p>
  return (
    <details>
      <summary className="cursor-pointer">共 {terms.length} 期</summary>
      {terms.map((term) => <p key={term.dueDate} className="tnum">{term.dueDate} · {feeText(term.amount)}</p>)}
    </details>
  )
}

export function ReviewHistory({ events, fees = [] }: { events: ReviewEvent[]; fees?: ProjectFeeRecord[] }) {
  if (!events.length && !fees.length) return null
  return (
    <div className="grid gap-3 ly-body">
      {fees.length > 0 && (
        <Section title="费用记录" meta={`${fees.length} 条`}>
          <ol aria-label="费用记录" className="divide-y">
            {fees.map((item) => {
              const receipt = item.refundOf ? fees.find((fee) => fee.id === item.refundOf) : undefined
              return (
                <li className="space-y-1 py-2" key={item.id}>
                  <dl className="grid gap-1 tnum">
                    <div className="flex flex-wrap justify-between gap-x-3 font-medium">
                      <dt>{item.operation ? FEE_OPERATIONS[item.operation] : KIND_LABELS[item.kind]} {item.occurredOn}</dt>
                      <dd className="ml-auto">
                        {item.delta != null ? formatMoney(item.delta, { signed: true }) : item.schedule
                          ? <ScheduleSnapshot terms={item.schedule} /> : feeText(item.operation === "rate" ? item.feePerDay : item.amount)}
                      </dd>
                    </div>
                    {item.delta != null && (
                      <div className="flex flex-wrap justify-between gap-x-3 text-muted-foreground">
                        <dt>登记后累计实收</dt>
                        <dd className="ml-auto">{feeText(item.amount)}</dd>
                      </div>
                    )}
                    {(item.kind === "approved" || (item.kind === "billing" && !item.operation)) && item.previousAmount != null && (
                      <div className="flex flex-wrap justify-between gap-x-3 text-muted-foreground">
                        <dt>{item.kind === "approved" ? "原核准价" : "原累计实收"}</dt>
                        <dd className="ml-auto">{feeText(item.previousAmount)}</dd>
                      </div>
                    )}
                    {item.kind === "billing" && (!item.operation || item.operation === "adjustment") && (
                      <div className="flex flex-wrap justify-between gap-x-3 text-muted-foreground">
                        <dt>日单价</dt>
                        <dd className="ml-auto">{feeText(item.feePerDay)}</dd>
                      </div>
                    )}
                    {item.kind === "platform_offer" && (
                      <div className="flex flex-wrap justify-between gap-x-3 text-muted-foreground">
                        <dt>申请价</dt>
                        <dd className="ml-auto">{feeText(item.previousAmount)}</dd>
                      </div>
                    )}
                  </dl>
                  {item.operation === "refund" && (
                    <p className="ly-footnote text-muted-foreground">
                      {receipt ? `原收款 · ${receipt.occurredOn} · ${feeText(receipt.delta)} · ${receipt.note}` : "存量及调账余额"}
                    </p>
                  )}
                  {item.note && <p className="break-all">{item.note}</p>}
                  <p className="ly-footnote text-muted-foreground">{item.actorName} · {dateText(item.at)}</p>
                </li>
              )
            })}
          </ol>
        </Section>
      )}
      {events.length > 0 && (
        <Section title="流转记录" meta={`${events.length} 条`}>
          <ol aria-label="流转记录" className="divide-y">
            {events.slice().reverse().map((item) => (
              <li className="space-y-1 py-2" key={item.id}>
                <p className="font-medium">{COMPANY_PROJECT_STATUS_LABELS[item.fromStatus]} → {COMPANY_PROJECT_STATUS_LABELS[item.toStatus]}</p>
                {item.reason && <p className="break-all">{item.reason}</p>}
                <p className="ly-footnote text-muted-foreground">
                  {item.actorScope === "platform" ? "平台" : "公司"} · {item.actorName ?? "原账号"} · {dateText(item.at)}
                </p>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  )
}

type Props = {
  project: { id: string; name: string }
  onClose: () => void
} & (
  | { mode: "company"; onSaved?: never }
  | { mode: "billing"; memberCount?: number; onSaved: (message: string) => void; initialAction?: "follow" | "check" | "billing" }
)

type Action = "receipt" | "refund" | "billing" | "follow" | "check"
type DraftTerm = { key: number; dueDate: string; amount: number | null }

function parseMoney(value: number | null) {
  return parseProjectCostInput(value?.toString() ?? "")
}

function sourceLabel(source: PlatformFeeAccount["refundSources"][number]) {
  if (!source.id) return "存量及调账余额"
  return [source.occurredOn, feeText(source.amount), source.note].filter(Boolean).join(" · ")
}

function contactOptions(detail?: Prices) {
  const canFollow = Number(detail?.approvedCost) > Number(detail?.collectedFee)
  const canCheck = detail?.approvedCost != null && !detail.priceReviewRequired && !detail.account?.checked
    && (detail.collectedFee != null || Number(detail.approvedCost) === 0)
  return { canFollow, canCheck }
}

function feeActions(data: Prices) {
  const { canFollow, canCheck } = contactOptions(data)
  const paused = data.tenantActive === false
  const actions: { value: Action; label: string }[] = []
  if (!paused || (canFollow && !data.priceReviewRequired)) actions.push({ value: "receipt", label: "收款" })
  if (data.account?.refundSources?.length) actions.push({ value: "refund", label: "退款" })
  if (!paused) actions.push({ value: "billing", label: "核价与调整" })
  else if (data.priceReviewRequired) actions.push({ value: "billing", label: "核价" })
  else if (canFollow && data.collectedFee == null) actions.push({ value: "billing", label: "核实实收" })
  if (canFollow) actions.push({ value: "follow", label: "跟进" })
  if (canCheck) actions.push({ value: "check", label: "对账" })
  return actions
}

function ContactHistory({ account }: { account: PlatformFeeAccount }) {
  if (!account.contacts?.length) return null
  return (
    <details className="ly-body">
      <summary className="cursor-pointer py-1">跟进与对账记录 · {account.contacts.length}</summary>
      <Timeline items={account.contacts.map((item) => ({
        time: formatDate(item.at, "datetime"),
        title: [item.reviewOn ? `约定 ${item.reviewOn} 跟进` : "已对账", item.actor].join(" · "),
        detail: <Stack gap="xs">
          {item.promiseOn && item.promiseState && <span className="ly-num">
            {item.promiseOn} 承诺 {formatMoney(item.promiseAmount)} · {PROMISE_LABELS[item.promiseState]} · 已到账 {formatMoney(item.promisePaid)}
          </span>}
          {item.withdrawPromise && <span>已撤销回款承诺</span>}
          <span className="whitespace-pre-wrap wrap-anywhere">{item.note}</span>
          <span className="ly-footnote ly-num">
            核准 {formatMoney(item.approved)} · 实收 {feeText(item.collected)} · 未收 {formatMoney(item.remaining)}
            {Number(item.overdue) > 0 && ` · 逾期 ${formatMoney(item.overdue)}`}
            {item.dueDate && ` · ${item.dueDate} 到期`}
          </span>
        </Stack>,
      }))} />
    </details>
  )
}

export function ProjectFeeDialog(props: Props) {
  const { project, mode, onClose, onSaved } = props
  const initialAction = props.mode === "billing" ? props.initialAction : undefined
  const billing = mode === "billing"
  const path = billing ? `/platform/projects/${project.id}` : `/company/projects/${project.id}/prices`
  const [detail, setDetail] = useState<Prices>()
  const [action, setAction] = useState<Action>("billing")
  const [price, setPrice] = useState<number | null>(null)
  const [amount, setAmount] = useState<number | null>(null)
  const [daily, setDaily] = useState<number | null>(null)
  const [terms, setTerms] = useState<DraftTerm[]>([])
  const checking = action === "check"
  const contacting = action === "follow" || checking
  const [reviewOn, setReviewOn] = useState("")
  const [outcome, setOutcome] = useState("follow")
  const [promiseOn, setPromiseOn] = useState("")
  const [promiseAmount, setPromiseAmount] = useState<number | null>(null)
  const [payment, setPayment] = useState<number | null>(null)
  const [date, setDate] = useState("")
  const [sourceId, setSourceId] = useState("")
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const nextAction = useRef<Action | null>(null)
  const nextKey = useRef(0)
  const account = detail?.account
  const sources = account?.refundSources ?? []
  const source = sources.find((item) => (item.id ?? "balance") === sourceId)
  const currentTerms = account?.terms ?? []
  const paused = billing && detail?.tenantActive === false
  const actions = billing && detail ? feeActions(detail) : []
  const canWrite = billing && detail && actions.length > 0 &&
    (detail.canSettle ?? (detail.tenantActive && ["in_progress", "closing", "closed"].includes(detail.status)))

  const { canFollow, canCheck } = contactOptions(detail)
  const latest = account?.contacts?.[0]

  function start(data: Prices, next: Action) {
    setAction(next)
    setPrice(data.priceReviewRequired ? null : numeric(data.approvedCost))
    setAmount(numeric(data.collectedFee))
    setDaily(numeric(data.feePerDay))
    const plan = data.account?.terms ?? []
    setTerms(plan.map((term, key) => ({ key, dueDate: term.dueDate, amount: Number(term.amount) })))
    nextKey.current = plan.length
    setReviewOn("")
    setOutcome("follow")
    setPromiseOn("")
    setPromiseAmount(null)
    setPayment(null)
    setDate(data.account?.today ?? "")
    const choices = data.account?.refundSources ?? []
    setSourceId(choices.length === 1 ? choices[0]?.id ?? "balance" : "")
    setNote("")
    setError("")
  }

  useEffect(() => {
    let active = true
    void apiRequest<Prices>(path).then((result) => {
      if (!active) return
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      const data = result.data
      setDetail(data)
      if (billing) {
        const choices = feeActions(data)
        const preferred = data.priceReviewRequired || !data.account ? "billing" : initialAction ?? "receipt"
        const next = choices.find((item) => item.value === preferred)
          ?? choices.find((item) => item.value === "check")
          ?? choices[0]
        if (next) start(data, next.value)
      }
    })
    return () => { active = false }
  }, [path, billing, initialAction])

  const originalPrice = detail?.priceReviewRequired ? null : numeric(detail?.approvedCost)
  const priceChanged = price !== originalPrice
  const receiptChanged = amount !== numeric(detail?.collectedFee) || daily !== numeric(detail?.feePerDay)
  const termsChanged = terms.length !== currentTerms.length || terms.some((term, index) =>
    term.dueDate !== currentTerms[index]?.dueDate || term.amount !== numeric(currentTerms[index]?.amount))
  const planned = terms.reduce((sum, term) => {
    const value = parseMoney(term.amount)
    return sum + (value.ok ? value.cents ?? 0 : 0)
  }, 0)
  const target = parseMoney(price ?? numeric(detail?.approvedCost))
  const unplanned = target.ok && target.cents != null ? target.cents - planned : 0
  const current = parseProjectCostInput(detail?.collectedFee ?? "")
  const movement = parseMoney(payment)
  let balance = detail?.collectedFee ?? (currentTerms.length ? "0" : null)
  if (action === "billing" && (receiptChanged || termsChanged)) {
    balance = amount?.toString() ?? (terms.length ? "0" : null)
  } else if (current.ok && movement.ok && movement.cents) {
    const next = (current.cents ?? 0) + (action === "refund" ? -movement.cents : movement.cents)
    if (next >= 0 && next <= PROJECT_COST_MAX_CENTS) balance = formatProjectCostCents(next)
  }
  const changed = contacting ? !!reviewOn || outcome !== "follow" || !!promiseOn || promiseAmount !== null : action === "billing"
    ? priceChanged || receiptChanged || termsChanged
    : payment !== null || date !== account?.today || (action === "refund" && sources.length > 1 && !!sourceId)
  const { requestClose, discardDialog } = useFormDismiss({
    open: true,
    dirty: Boolean(canWrite) && (note !== "" || changed),
    busy: saving,
    onClose: () => {
      if (detail && nextAction.current) start(detail, nextAction.current)
      else onClose()
    },
  })
  function leave(next: Action | null = null) {
    if (saving || next === action) return
    nextAction.current = next
    requestClose()
  }
  function updateTerm(key: number, patch: Partial<DraftTerm>) {
    setTerms((items) => items.map((item) => item.key === key ? { ...item, ...patch } : item))
  }

  const save = async () => {
    if (!canWrite || !detail || !onSaved || saving) return
    const base = { reviewVersion: detail.reviewVersion, note: note.trim(), kind: action }
    let body: Record<string, unknown>
    if (contacting) {
      if (!account || !(checking ? canCheck : canFollow)) return
      if (!note.trim()) return setError(checking ? "请填写对账依据" : "请填写跟进情况")
      body = { ...base, kind: "contact", revision: latest?.id ?? null, asOf: account.today }
      if (!checking) {
        if (outcome === "promise") {
          const amount = parseMoney(promiseAmount)
          const remaining = parseProjectCostInput(account.remaining ?? "")
          if (!amount.ok) return setError(amount.message)
          if (!amount.cents) return setError("请填写承诺回款金额")
          if (!remaining.ok || !remaining.cents || amount.cents > remaining.cents) return setError("承诺金额不能超过项目未收金额")
          if (!promiseOn || promiseOn < account.today) return setError("请选择今天或之后的回款日期")
          body.promise = { on: promiseOn, amount: amount.cents }
        }
        if (outcome === "withdraw") body.withdrawPromise = true
        if (reviewOn <= account.today) return setError("请选择今天之后的跟进日期")
        body.reviewOn = reviewOn
      }
    } else if (action === "billing") {
      const approved = parseMoney(price)
      const value = parseMoney(amount)
      const unit = parseMoney(daily)
      if (!approved.ok) return setError(approved.message)
      if (priceChanged && approved.cents == null) return setError("已核准的金额不能清空，零元请填 0")
      if (!value.ok) return setError(value.message)
      if (!unit.ok) return setError(unit.message)
      if (paused && detail.priceReviewRequired && price == null) return setError("请填写核准价")
      if (paused && !detail.priceReviewRequired && amount !== 0) return setError("请核实累计实收")
      if (!changed) return setError("请先修改核准价、收费金额或账期")
      if (value.cents == null && detail.collectedFee != null) return setError("已有实收金额，零元请填 0")
      const schedule = []
      for (const term of terms) {
        const part = parseMoney(term.amount)
        if (!term.dueDate) return setError("请选择每一期的到期日")
        if (!part.ok || !part.cents) return setError("每期金额应大于零，最多两位小数")
        schedule.push({ dueDate: term.dueDate, amount: part.cents })
      }
      if (new Set(schedule.map((term) => term.dueDate)).size !== terms.length) return setError("同一到期日请合并为一期")
      if (paused && currentTerms.length && !terms.length && target.ok && target.cents !== 0) return setError("请保留原账期并同步核准金额")
      if (terms.length && (!target.ok || target.cents !== planned)) return setError("账期金额合计需等于平台核准价")
      body = {
        ...base,
        ...(priceChanged && { approvedCost: approved.cents }),
        ...(termsChanged && { terms: schedule }),
        ...(!paused && { amount: value.cents, feePerDay: unit.cents }),
        ...(paused && amount === 0 && detail.collectedFee == null && { amount: 0 }),
      }
    } else {
      if (!movement.ok || !movement.cents) return setError("请输入大于零的金额，最多两位小数")
      if (!date || !account || date > account.today) return setError("请选择今天或更早的业务日期")
      if (paused && action === "receipt" && current.ok && target.ok &&
        movement.cents > (target.cents ?? 0) - (current.cents ?? 0)) return setError("收款不能超过历史项目未收金额")
      if (action === "refund") {
        if (!source) return setError("请选择原收款")
        if (source.occurredOn && date < source.occurredOn) return setError("退款日期不能早于原收款日期")
        const limit = parseProjectCostInput(source.available)
        if (!limit.ok || !limit.cents || limit.cents < movement.cents) return setError("退款超过该笔可退金额")
      }
      body = { ...base, amount: movement.cents, occurredOn: date, ...(action === "refund" && { refundOf: source?.id }) }
    }
    if (!base.note) return setError("请填写登记说明")
    setSaving(true)
    const result = await apiRequest(path + "/fees", { method: "POST", body })
    setSaving(false)
    if (!result.ok) return setError(result.error.message)
    const message = checking ? "已确认对账"
      : outcome === "promise" ? `已登记 ${promiseOn} 回款承诺 ${formatMoney(promiseAmount)}`
      : outcome === "withdraw" ? `已撤销承诺，${reviewOn} 跟进` : `已安排 ${reviewOn} 跟进`
    onSaved(contacting ? message : "收费登记已保存")
  }
  const title = !billing ? "费用与状态记录" : !canWrite ? "收费详情" : paused ? "项目结算" : "收费登记"
  const submitLabel = {
    check: "确认对账",
    follow: outcome === "promise" ? "保存承诺" : outcome === "withdraw" ? "撤销并跟进" : "保存跟进",
    billing: priceChanged || detail?.priceReviewRequired ? "确认核价" : paused ? "确认实收" : "保存调整",
    receipt: "登记收款",
    refund: "登记退款",
  }[action]

  return (
    <Dialog open onOpenChange={(open) => { if (!open) leave() }}>
      <DialogContent kind={canWrite ? "form" : "detail"}>
        <DialogHeader>
          <DialogTitle>{contacting ? "收款跟进与对账" : title}</DialogTitle>
          <DialogDescription>{[project.name, billing && detail?.tenantName].filter(Boolean).join(" · ")}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
          {!detail && !error && <p role="status">正在读取项目…</p>}
          {detail && (
            <>
              <Section title="项目费用" actions={<StatusTag status={COMPANY_PROJECT_STATUS_LABELS[detail.status]} />}>
                <DetailGrid items={[
                  { label: "公司使用费", value: feeText(detail.cost) },
                  {
                    label: "平台核准价",
                    value: detail.approvedCost == null ? "未定价"
                      : feeText(detail.approvedCost) + (detail.priceReviewRequired ? " · 待复核" : ""),
                  },
                  ...(billing ? [
                    { label: "累计实收", value: feeText(detail.collectedFee) },
                    {
                      label: priceChanged || receiptChanged || termsChanged || payment != null ? "登记后差额" : "核对结果",
                      value: feeBalance(price?.toString() ?? detail.approvedCost, balance),
                    },
                    ...(Number(account?.overdue) > 0 ? [{ label: "逾期未收", value: formatMoney(account?.overdue) }] : []),
                    ...(account?.promiseOn ? [
                      { label: "回款承诺", value: `${account.promiseOn} · ${formatMoney(account.promiseAmount)}` },
                      { label: account.promiseState === "broken" ? "逾期未兑现" : "承诺待收", value: formatMoney(account.promiseLeft) },
                    ] : []),
                    ...(account?.reviewOn ? [{ label: "下次跟进", value: account.reviewOn }] : []),
                    ...(account?.checked ? [{ label: "对账状态", value: "已对账" }] : []),
                  ] : []),
                ]} />
              </Section>
              {canWrite ? (
                <Stack gap="sm">
                  {account && actions.length > 1 && (
                    <Segmented block size={canFollow && canCheck ? "sm" : undefined} label="收费操作" value={action}
                      onChange={(value) => leave(value as Action)} items={actions} />
                  )}
                  {contacting ? account && (
                    <>
                      {latest && <span className="ly-footnote text-muted-foreground wrap-anywhere">
                        {latest.reviewOn ? "上次跟进" : "上次对账"} · {latest.actor} · {formatDate(latest.at)} · {latest.note}
                      </span>}
                      <FormGroup>
                        {!checking && account.remaining != null && !detail.priceReviewRequired && <>
                          <FormRow label="跟进结果">
                            <Select variant="field" label="跟进结果" value={outcome} disabled={saving}
                              onChange={(value) => { setOutcome(value); setError("") }}
                              options={[
                                { value: "follow", label: account.promiseOn ? "保留原承诺" : "预约跟进" },
                                { value: "promise", label: account.promiseOn ? "更新承诺" : "承诺回款" },
                                ...(account.promiseOn ? [{ value: "withdraw", label: "撤销承诺" }] : []),
                              ]} />
                          </FormRow>
                          {outcome === "promise" && <>
                            <FormRow label="承诺金额" htmlFor="fee-promise" required>
                              <NumberField id="fee-promise" money live value={promiseAmount}
                                placeholder={`未收 ${formatMoney(account.remaining)}`} disabled={saving}
                                onChange={(value) => { setPromiseAmount(value); setError("") }} />
                            </FormRow>
                            <FormRow label="回款日期" required>
                              <DatePicker label="回款日期" value={promiseOn || null} min={account.today}
                                today={account.today} disabled={saving} onChange={(day) => {
                                  setPromiseOn(day ?? "")
                                  if (day) setReviewOn(new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10))
                                  setError("")
                                }} />
                            </FormRow>
                          </>}
                        </>}
                        <FormRow label={checking ? "对账依据" : "跟进情况"} required htmlFor="fee-contact">
                          <TextArea id="fee-contact" value={note} rows={2} maxLength={300} disabled={saving}
                            onChange={(event) => { setNote(event.target.value); setError("") }} />
                        </FormRow>
                        {!checking && <FormRow label="下次跟进" required>
                          <DatePicker label="下次跟进" className="min-w-36!" value={reviewOn || null}
                            min={account.today} today={account.today} isDisabled={(day) => day <= account.today}
                            disabled={saving} onChange={(day) => { setReviewOn(day ?? ""); setError("") }} />
                        </FormRow>}
                      </FormGroup>
                    </>
                  ) : action === "billing" ? (
                    <>
                      <FormGroup>
                        {(!paused || detail.priceReviewRequired) && (
                          <FormRow label="核准价" htmlFor="fee-price" required={paused}>
                            <NumberField id="fee-price" money live value={price} onChange={setPrice}
                              placeholder={!paused && detail.priceReviewRequired ? "留空暂不核价" : undefined} />
                          </FormRow>
                        )}
                        {paused ? !detail.priceReviewRequired && (
                          <Checkbox label="确认累计实收为零" checked={amount === 0}
                            onChange={(event) => setAmount(event.target.checked ? 0 : null)} />
                        ) : (
                          <>
                            <FormRow label="调整后累计实收" htmlFor="fee-collected">
                              <NumberField id="fee-collected" money live value={amount} onChange={setAmount} placeholder="未登记" />
                            </FormRow>
                            <FormRow label="参考日单价" htmlFor="fee-daily">
                              <NumberField id="fee-daily" money live value={daily} onChange={setDaily} placeholder="未登记" />
                            </FormRow>
                          </>
                        )}
                      </FormGroup>
                      {(paused ? detail.priceReviewRequired && currentTerms.length > 0 : terms.length > 0 || (target.ok && !!target.cents)) && (
                        <Section title="账期" actions={paused ? terms.length < currentTerms.length && (
                          <ActionButton size="sm" variant="plain" onClick={() => setTerms(currentTerms.map((term, key) => ({
                            key, dueDate: term.dueDate, amount: Number(term.amount),
                          })))}>恢复账期</ActionButton>
                        ) : terms.length < 120 && (
                          <Button size="xs" variant="outline" onClick={() => setTerms([...terms, {
                            key: nextKey.current++, dueDate: "", amount: unplanned > 0 ? unplanned / 100 : null,
                          }])}>添加账期</Button>
                        )}>
                          <Stack gap="sm">
                            {terms.map((term, index) => (
                              <Stack key={term.key} gap="xs" direction="row" wrap>
                                <div className="min-w-32 flex-1">
                                  <DatePicker label={`第 ${index + 1} 期到期日`} placeholder="到期日" disabled={paused} value={term.dueDate || null}
                                    onChange={(day) => updateTerm(term.key, { dueDate: day ?? "" })} />
                                </div>
                                <div className="min-w-28 flex-1">
                                  <NumberField aria-label={`第 ${index + 1} 期金额`} money live value={term.amount}
                                    onChange={(value) => updateTerm(term.key, { amount: value })} />
                                </div>
                                <Button size="xs" variant="ghost" aria-label={`移除第 ${index + 1} 期`}
                                  onClick={() => setTerms(terms.filter((item) => item.key !== term.key))}>移除</Button>
                              </Stack>
                            ))}
                            {terms.length > 0 && (
                              <p className="ly-footnote tnum text-muted-foreground">
                                合计 {formatMoney(planned / 100)}
                                {unplanned !== 0 && (unplanned > 0 ? " · 未分配 " : " · 超出 ") + formatMoney(Math.abs(unplanned) / 100)}
                              </p>
                            )}
                          </Stack>
                        </Section>
                      )}
                    </>
                  ) : (
                    <FormGroup note={action === "refund" && source ? "可退 " + feeText(source.available) : undefined}>
                      {action === "refund" && (
                        <FormRow label="原收款" required={sources.length > 1}>
                          {sources.length > 1 ? (
                            <Select variant="field" label="原收款" value={sourceId} onChange={setSourceId}
                              placeholder="选择原收款" options={sources.map((item) => ({
                                value: item.id ?? "balance", label: sourceLabel(item),
                              }))} />
                          ) : source && <span>{sourceLabel(source)}</span>}
                        </FormRow>
                      )}
                      <FormRow label={FEE_OPERATIONS[action] + "金额"} required htmlFor="fee-payment">
                        <NumberField key={action} id="fee-payment" money live value={payment} onChange={setPayment} placeholder="0.00" />
                      </FormRow>
                      <FormRow label={FEE_OPERATIONS[action] + "日期"} required>
                        <DatePicker label={FEE_OPERATIONS[action] + "日期"} value={date || null} max={account?.today}
                          min={action === "refund" ? source?.occurredOn ?? undefined : undefined}
                          onChange={(day) => setDate(day ?? "")} />
                      </FormRow>
                    </FormGroup>
                  )}
                  {!contacting && <FormGroup>
                    <FormRow label="登记说明" required htmlFor="fee-note">
                      <Input id="fee-note" aria-required maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
                    </FormRow>
                  </FormGroup>}
                </Stack>
              ) : null}
              {(!canWrite || action !== "billing" || (paused && !detail.priceReviewRequired)) && <Settlement account={account} />}
              {billing && props.memberCount != null && (
                <details className="ly-body">
                  <summary className="cursor-pointer py-1">项目资料</summary>
                  <DetailGrid items={[
                    { label: "开始时间", value: detail.startDate },
                    { label: "结束时间", value: detail.endDate },
                    { label: "员工数", value: props.memberCount },
                    { label: "参考日单价", value: formatSupervisionFeeProgress(detail.feePerDay ?? null) },
                  ]} />
                </details>
              )}
              {billing && account && <ContactHistory account={account} />}
              {canWrite ? (
                (detail.fees.length > 0 || detail.events.length > 0) && (
                  <details className="ly-body">
                    <summary className="cursor-pointer py-1">费用与状态记录</summary>
                    <ReviewHistory events={detail.events} fees={detail.fees} />
                  </details>
                )
              ) : <ReviewHistory events={detail.events} fees={detail.fees} />}
            </>
          )}
          {!canWrite && error && <p role="alert" className="ly-body text-destructive">{error}</p>}
        </div>
        {canWrite && (
          <DialogFooter>
            {error && <p role="alert" className="mr-auto ly-body text-destructive">{error}</p>}
            <Button variant="outline" disabled={saving} onClick={() => leave()}>取消</Button>
            <Button disabled={saving} onClick={() => void save()}>{submitLabel}</Button>
          </DialogFooter>
        )}
        {discardDialog}
      </DialogContent>
    </Dialog>
  )
}
