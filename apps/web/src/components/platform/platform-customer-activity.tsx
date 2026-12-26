import { useState } from "react"
import {
  Button, Checkbox, DatePicker, FormGroup, FormRow, KeyValue, Section, Segmented, Select, Stack, Tag, TextArea,
  formatDate, formatPercent,
} from "@lanyun/ui"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiRequest } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import { AssignmentDialog } from "./platform-assignment-dialog"
import type { CustomerDetail } from "./platform-customer-page"

export const causes = {
  preparation: "暂未开工", suspended: "项目停工", staff: "人员变动",
  training: "使用培训", technical: "系统问题", other: "其他",
}
const features = {
  record: "每日记录", weekly: "监理周报", approval: "审批", archive: "资料归档", ledger: "台账导出", camera: "水印相机",
}
export const signals = {
  login: "主管理员未登录", project: "尚未建项", unused: "在服项目未使用", inactive: "近期停止使用",
  longIdle: "在服满30天无业务", solo: "仅主管理员使用", decline: "活跃天数下降",
  low: "参与人数偏少", limited: "使用功能单一",
}
export const healthLabels = {
  normal: "正常", activation: "待激活", watch: "需关注", risk: "高风险", paused: "已暂停", ended: "已终止", idle: "暂无在服项目",
}
export const workLabels = { technical: "运维处理中", callback: "待回访", open: "待跟进", review: "待复核", scheduled: "跟进中", closed: "已办结" }
export type Work = keyof typeof workLabels
type Cause = keyof typeof causes
type Signal = keyof typeof signals

export type CustomerActivity = {
  health: keyof typeof healthLabels
  previousDays: number
  firstServing: string | null
  responsibleId: string | null
  responsible: string | null
  assignmentRevision: string | null
  mine: boolean
  technicalSummary: string | null
  handler: string | null
  restoredAt: string | null
  verification: string | null
  firstLogin: string | null
  shared: boolean
  firstProject: string | null
  firstUse: string | null
  latest: string | null
  idle: number | null
  serving: number
  unusedProjectIds: string[]
  users7: number
  users30: number
  projects7: number
  projects30: number
  days7: number
  days30: number
  features7: (keyof typeof features)[]
  features30: (keyof typeof features)[]
  work: Work | null
  revision: string | null
  signals: Signal[]
  previousSignals: Signal[] | null
  previousActivity: string | null
  followedAt: string | null
  reviewOn: string | null
  outcome: "confirmed" | "resolved" | "scheduled" | null
  checkAfter: string | null
  actor: string | null
  cause: Cause | null
  note: string | null
}

const tones = { technical: "amber", callback: "red", open: "amber", review: "red", scheduled: "blue", closed: "neutral" } as const

export function WorkTag({ work }: { work: Work | null }) {
  return work ? <Tag tone={tones[work]}>{workLabels[work]}</Tag> : null
}

export function ActivityPeriod({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <Segmented label="统计周期" size="sm" value={value} onChange={onChange}
    items={[{ value: "7", label: "近7天" }, { value: "30", label: "近30天" }]} />
}

function FollowupDialog({ detail, onClose, onSaved }: {
  detail: CustomerDetail
  onClose: (refresh: boolean) => void
  onSaved: (message: string) => void
}) {
  const { activity, tenant, info } = detail
  const reviewing = Boolean(activity.reviewOn)
  const callback = Boolean(activity.restoredAt)
  const [feedback, setFeedback] = useState("")
  const [cause, setCause] = useState<string>(reviewing ? activity.cause ?? "" : "")
  const [result, setResult] = useState(reviewing && !activity.signals.length ? "resolved" : "scheduled")
  const outcome = callback ? (feedback === "verified" ? "resolved" : "scheduled") : result
  const [reviewOn, setReviewOn] = useState("")
  const [escalate, setEscalate] = useState(false)
  const [summary, setSummary] = useState("")
  const canEscalate = !callback && cause === "technical" && outcome === "scheduled"
  const transfer = callback ? feedback === "returned" : canEscalate && escalate
  const [note, setNote] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [stale, setStale] = useState(false)
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: !stale && Boolean(reviewOn || note || summary || feedback || (cause && !reviewing)),
    busy: saving, onClose: () => onClose(stale),
  })

  const save = async () => {
    if (saving || stale) return
    if (!cause) return setError("请选择原因")
    if (callback && !feedback) return setError("请选择回访结果")
    if (!note.trim()) return setError(callback ? "请填写回访记录" : "请填写处理情况")
    if (outcome === "scheduled" && reviewOn <= info.today) return setError(callback ? "请选择今天之后的回访日期" : "请选择今天之后的复核日期")
    if (transfer && !summary.trim()) return setError("请填写提交给运维的问题")
    setSaving(true)
    const result = await apiRequest<void>(`/platform/tenants/${tenant.id}/followups`, {
      method: "POST",
      body: {
        assignmentRevision: activity.assignmentRevision,
        ...(transfer && { technicalSummary: summary.trim() }),
        revision: activity.revision, signals: activity.signals, cause, outcome, note: note.trim(),
        ...(outcome === "scheduled" && { reviewOn }),
      },
    })
    setSaving(false)
    if (result.ok && transfer) return onSaved(callback ? "已退回技术运维" : "已提交技术运维")
    if (result.ok && callback) return onSaved(feedback === "verified" ? "已确认恢复" : `已安排 ${reviewOn} 回访`)
    if (result.ok) return onSaved(outcome === "scheduled" ? `已安排 ${reviewOn} 复核` : "跟进已办结")
    setError(result.error.message)
    if (result.error instanceof ApiError && [403, 409].includes(result.error.status)) setStale(true)
  }
  const results = [{ value: "scheduled", label: "继续跟进" }]
  if (activity.signals.length) results.push({ value: "confirmed", label: "情况正常" })
  else if (reviewing) results.push({ value: "resolved", label: "已解决" })

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{callback ? "客户回访" : reviewing ? "复核跟进" : "记录跟进"}</DialogTitle>
            <DialogDescription>{tenant.name}</DialogDescription>
          </DialogHeader>
          <FormGroup>
            {callback ? <>
              <FormRow label="原问题"><span className="wrap-anywhere">{activity.technicalSummary}</span></FormRow>
              <FormRow label="运维验证"><span className="wrap-anywhere">{activity.verification}</span></FormRow>
              <FormRow label="回访结果" required>
                <Select variant="field" label="回访结果" placeholder="选择结果" value={feedback}
                  disabled={saving || stale} onChange={(value) => { setFeedback(value); setError("") }}
                  options={[
                    { value: "verified", label: "客户确认已恢复" },
                    { value: "returned", label: "未恢复，退回运维" },
                    { value: "rebooked", label: "另约回访" },
                  ]} />
              </FormRow>
            </> : <FormRow label="原因" required>
              <Select variant="field" label="原因" value={cause} placeholder="选择原因"
                disabled={saving || stale} onChange={(value) => { setCause(value); setError("") }}
                options={Object.entries(causes).map(([value, label]) => ({ value, label }))} />
            </FormRow>}
            <FormRow label={callback ? "回访记录" : "处理情况"} htmlFor="followup-note" required>
              <TextArea id="followup-note" maxLength={500} rows={3} value={note} disabled={saving} readOnly={stale}
                onChange={(event) => { setNote(event.target.value); if (!stale) setError("") }} />
            </FormRow>
            {!callback && results.length > 1 && <FormRow label="结果">
              <Segmented label="跟进结果" size="sm" value={outcome}
                items={results}
                onChange={(next) => {
                  if (saving || stale) return
                  setResult(next)
                  setError("")
                }} />
            </FormRow>}
            {canEscalate && <FormRow label="协同">
              <Checkbox label="转交技术运维" checked={escalate} disabled={saving || stale}
                onChange={(event) => { setEscalate(event.target.checked); setError("") }} />
            </FormRow>}
            {transfer && <FormRow label="运维说明" required htmlFor="incident-summary">
              <TextArea id="incident-summary" value={summary} maxLength={300} rows={2} disabled={saving || stale}
                onChange={(event) => { setSummary(event.target.value); setError("") }} />
            </FormRow>}
            {outcome === "scheduled" && (!callback || feedback) && <FormRow label={callback ? "回访日期" : "复核日期"} required>
              <DatePicker label={callback ? "回访日期" : "复核日期"} className="min-w-36!" value={reviewOn || null}
                today={info.today} min={info.today} isDisabled={(date) => date <= info.today}
                disabled={saving || stale} onChange={(day) => { setReviewOn(day ?? ""); setError("") }} />
            </FormRow>}
          </FormGroup>
          {outcome === "confirmed" && <p className="ly-footnote text-muted-foreground">办结后，30天内不再提醒相同异常。新异常仍会提示。</p>}
          {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
          <DialogFooter>
            {stale ? <Button onClick={() => onClose(true)}>刷新详情</Button> : (
              <>
                <Button disabled={saving} onClick={requestClose}>取消</Button>
                <Button variant="primary" loading={saving} onClick={() => void save()}>
                  {callback ? feedback === "returned" ? "退回运维" : feedback === "verified" ? "确认办结" : "保存回访"
                    : transfer ? "保存并转交" : outcome === "scheduled" ? "保存跟进" : "确认办结"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  )
}

function ContactPhone({ tenant }: Pick<CustomerDetail, "tenant">) {
  const [phone, setPhone] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function reveal() {
    setBusy(true)
    const result = await apiRequest<{ phone: string | null }>(`/platform/tenants/${tenant.id}/contact-phone`)
    setBusy(false)
    if (!result.ok) return setError(result.error.message)
    setError("")
    setPhone(result.data.phone ?? "—")
  }

  if (phone) return /^[+\d-]+$/u.test(phone)
    ? <a className="text-primary" href={`tel:${phone}`}>{phone}</a>
    : <span className="select-all wrap-anywhere">{phone}</span>
  return <>
    <Button variant="plain" size="sm" aria-label="查看联系电话" loading={busy} onClick={() => void reveal()}>
      {tenant.contactPhoneMasked}
    </Button>
    {error && <span role="alert" className="ly-footnote text-destructive">{error}</span>}
  </>
}

export function ActivityReport({ detail, compact, onReload, onSaved }: {
  detail: CustomerDetail
  compact: boolean
  onReload: () => void
  onSaved: (message: string) => void
}) {
  const { activity: data, tenant } = detail
  const [period, setPeriod] = useState(() => new URLSearchParams(window.location.search).get("period") === "30" ? "30" : "7")
  const [assigning, setAssigning] = useState(false)
  const canManage = !detail.activityOnly || !data.responsibleId || data.mine
  const canFollow = canManage && tenant.isActive && data.work !== "technical"
  const [editing, setEditing] = useState(false)
  const columns = compact ? 2 : 4
  const week = period === "7"
  const active = week ? data.projects7 : data.projects30
  const used = week ? data.features7 : data.features30
  const previousResult = data.outcome === "confirmed" ? "情况正常" : "已解决"
  const observations = {
    longIdle: data.idle == null ? `自 ${formatDate(data.firstServing)} 起在服，满30天尚未开展业务` : `已连续${data.idle}天无业务`,
    solo: "近7天仅主管理员开展业务",
    decline: `近7天活跃${data.days7}天，前7天活跃${data.previousDays}天`,
    login: "开户满7天，未见主管理员登录",
    project: "开户满7天，尚未建项",
    unused: `${data.unusedProjectIds.length}个在服项目满7天仍无业务`,
    inactive: `已连续${data.idle}天无业务`,
    low: `近7天${data.users7}人参与，少于可用账号的20%`,
    limited: `近30天仅使用${data.features30.map((key) => features[key]).join("、")}`,
  }
  const previous = data.previousSignals?.map((key) => signals[key]).join("、")
  return (
    <>
      <Section title="服务跟进" meta={<WorkTag work={data.work} />}
        actions={canFollow && <Button size="sm" variant="primary" onClick={() => setEditing(true)}>
          {data.restoredAt ? "记录回访" : data.reviewOn ? "复核跟进" : "记录跟进"}
        </Button>}>
        <Stack gap="md">
          <KeyValue columns={columns} items={[
            { label: "客户健康度", value: <span className={data.health === "risk" ? "text-destructive" : undefined}>{healthLabels[data.health]}</span> },
            { label: "跟进负责人", value: <Stack direction="row" gap="xs">
              {data.responsible && <span className="wrap-anywhere">{data.responsible}</span>}
              {canManage && !detail.info.endedAt ? <Button size="sm" variant="plain" onClick={() => setAssigning(true)}>
                {data.responsibleId ? "移交" : detail.activityOnly ? "接手" : "分配"}
              </Button> : !data.responsible && "—"}
            </Stack> },
            { label: "联系人", value: tenant.contactName || "—" },
            { label: "联系电话", value: tenant.contactPhoneMasked && (data.mine || !detail.activityOnly)
              ? <ContactPhone key={tenant.id + data.assignmentRevision + tenant.contactPhoneMasked} tenant={tenant} />
              : tenant.contactPhoneMasked || "—" },
          ]} />
          {data.technicalSummary && <KeyValue columns={compact ? 1 : 2} items={[
            { label: "运维说明", value: <span className="wrap-anywhere">{data.technicalSummary}</span> },
            { label: "运维经办人", value: data.handler ?? "待接手" },
            ...(data.restoredAt ? [
              { label: "验证恢复", value: formatDate(data.restoredAt, "datetime") },
              { label: "验证结果", value: <span className="wrap-anywhere">{data.verification}</span> },
            ] : []),
          ]} />}
          {data.signals.length > 0 && <span className="ly-body">{data.signals.map((key) => observations[key]).join(" · ")}</span>}
          {data.revision && data.cause ? (
            <KeyValue columns={columns} items={[
              { label: "上次跟进", value: formatDate(data.followedAt, "datetime") },
              { label: "经办人", value: data.actor },
              { label: "原因", value: causes[data.cause] },
              data.reviewOn ? { label: data.restoredAt ? "回访日期" : "复核日期", value: data.reviewOn < detail.info.today
                ? <span className="text-destructive">{data.reviewOn} 已逾期</span> : data.reviewOn }
                : { label: "结果", value: data.checkAfter ? `情况正常，${data.checkAfter} 起重新检查` : previousResult },
              { label: "处理情况", value: <span className="whitespace-pre-wrap wrap-anywhere">{data.note}</span>, span: columns },
              ...(data.reviewOn ? [
                { label: "跟进时", value: [previous || "主动跟进", data.previousActivity && `最近业务 ${formatDate(data.previousActivity)}`].filter(Boolean).join(" · "), span: columns / 2 },
                { label: "跟进后", value: data.latest && data.followedAt && data.latest > data.followedAt
                  ? `有新业务 · ${formatDate(data.latest, "datetime")}` : "暂无新业务", span: columns / 2 },
              ] : []),
            ]} />
          ) : null}
        </Stack>
      </Section>
      <Section title="客户激活" meta={data.firstUse ? "已激活" : "待开展业务"}>
        <KeyValue columns={columns} items={[
          { label: "公司开通", value: formatDate(tenant.createdAt) },
          { label: "现任主管理员首登", value: data.shared ? "多公司账号" : formatDate(data.firstLogin) },
          { label: "首次建项", value: formatDate(data.firstProject) },
          { label: "首次业务", value: formatDate(data.firstUse, "datetime") },
        ]} />
      </Section>
      <Section title="业务活跃度" actions={<ActivityPeriod value={period} onChange={setPeriod} />}>
        <KeyValue columns={columns} items={[
          { label: "活跃人数", value: `${week ? data.users7 : data.users30}人` },
          { label: "活跃天数", value: `${week ? data.days7 : data.days30}天` },
          { label: "活跃 / 在服项目", value: `${active} / ${data.serving}` },
          { label: "项目使用率", value: data.serving ? formatPercent(active / data.serving) : "—" },
          { label: "使用功能", value: used.map((key) => features[key]).join("、") || "—", span: columns / 2 },
          { label: "最近业务", value: formatDate(data.latest, "datetime") },
          { label: "连续未使用", value: data.idle == null ? "—" : `${data.idle}天` },
        ]} />
      </Section>
      {assigning && canManage && <AssignmentDialog detail={detail}
        onClose={(refresh) => { setAssigning(false); if (refresh) onReload() }}
        onSaved={(message) => { setAssigning(false); onSaved(message) }} />}
      {editing && canFollow && <FollowupDialog detail={detail} onClose={(refresh) => { setEditing(false); if (refresh) onReload() }}
        onSaved={(message) => { setEditing(false); onSaved(message) }} />}
    </>
  )
}
