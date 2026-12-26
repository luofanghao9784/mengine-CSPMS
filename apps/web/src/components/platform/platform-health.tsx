import { useState } from "react"
import {
  Button, Cell, CellGroup, Empty, FormGroup, FormRow, KeyValue, Section, Segmented, Stack, StatusDot, Tag, TextArea, formatDate, formatNumber,
} from "@lanyun/ui"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiRequest } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"

interface Incident {
  id: string
  revision: string
  automatic: boolean
  firstAt: string
  area: string
  customer: string | null
  occurrences: number
  handler: string | null
  lastAt: string
  startedAt: string | null
  resolvedAt: string | null
  verification: string | null
  reviewOn: string | null
  reported: string | null
  previousVerification: string | null
  callbackState: "verified" | "scheduled" | "returned" | null
  verifier: string | null
}
interface Monitor {
  state: "pending" | "ok" | "failed" | "recovering" | "stale"
  checkedAt: string | null
  latency: number | null
  backupAt: string | null
  bytes: number | null
  verifiedAt: string | null
  restoreFailed: boolean
  attachmentCount: number | null
  attachmentBytes: number | null
}

function monitorValue(monitor: Monitor, compact = false) {
  switch (monitor.state) {
    case "pending": return <StatusDot>未监测</StatusDot>
    case "failed": return <StatusDot tone="red">异常</StatusDot>
    case "recovering": return <StatusDot tone="amber">验证中</StatusDot>
    case "stale": return <StatusDot tone="amber">监测中断</StatusDot>
    case "ok": {
      const time = monitor.backupAt && formatDate(monitor.backupAt, "datetime")
      const value = time ? time.slice(compact ? 5 : 0) : `正常 · ${monitor.latency} ms`
      return <StatusDot tone="green">{value}</StatusDot>
    }
  }
}

function restoreValue(backup: Monitor, compact: boolean) {
  if (backup.state === "stale") return <StatusDot tone="amber">监测中断</StatusDot>
  if (backup.restoreFailed) return <StatusDot tone="red">未通过</StatusDot>
  if (backup.state === "failed") return <StatusDot tone="amber">待验证</StatusDot>
  if (!backup.verifiedAt) return <StatusDot>未验证</StatusDot>
  if (backup.attachmentCount == null || backup.attachmentBytes == null) return <StatusDot>仅数据库</StatusDot>
  const files = `${formatNumber(backup.attachmentCount)} 份附件`
  return (
    <StatusDot tone="green">
      <span title={`数据库及 ${files}验证通过 · 附件共 ${formatNumber(backup.attachmentBytes)} 字节`}>{compact ? files : `已通过 · ${files}`}</span>
    </StatusDot>
  )
}

function deliveryValue(delivery: Health["delivery"]) {
  if (delivery.stale) return <StatusDot tone="amber">监测中断</StatusDot>
  if (delivery.pending) return <StatusDot tone="amber">{delivery.pending} 条待发送</StatusDot>
  if (!delivery.enabled) return <StatusDot>仅站内</StatusDot>
  return <StatusDot tone="green">站内及外部</StatusDot>
}

export interface Health {
  delivery: { enabled: boolean; pending: number; lastSentAt: string | null; stale: boolean | null }
  monitors: Record<"web" | "api" | "database" | "backup", Monitor>
  at: string
  locked: number
  open: number
  saveFailures: number
  items: Incident[]
  previews: { enabled: boolean; failed: number; pending: number }
}

function Verification({ issue, close }: { issue: Incident; close: (reload: boolean) => void }) {
  const [detail, setDetail] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [stale, setStale] = useState(false)
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: !stale && Boolean(detail), busy, onClose: () => close(stale),
  })
  async function submit() {
    if (busy || stale) return
    if (!detail.trim()) return setError("请填写恢复验证结果")
    setBusy(true)
    const result = await apiRequest("/platform/system/incidents/" + issue.id, {
      method: "POST", body: { action: "resolve", revision: issue.revision, verification: detail.trim() },
    })
    setBusy(false)
    if (result.ok) return close(true)
    setError(result.error.message)
    setStale(result.error instanceof ApiError && result.error.status === 409)
  }
  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>验证恢复</DialogTitle>
            <DialogDescription>{[issue.customer, issue.area].filter(Boolean).join(" · ")}</DialogDescription>
          </DialogHeader>
          <FormGroup>
            <FormRow label="恢复验证结果" htmlFor="verification-detail" required>
              <TextArea id="verification-detail" value={detail} rows={3} maxLength={300} disabled={busy || stale}
                onChange={(event) => { setDetail(event.target.value); setError("") }} />
            </FormRow>
          </FormGroup>
          {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
          <DialogFooter>
            {stale ? <Button onClick={() => close(true)}>刷新状态</Button> : <>
              <Button disabled={busy} onClick={requestClose}>取消</Button>
              <Button variant="primary" loading={busy} onClick={() => void submit()}>
                确认恢复
              </Button>
            </>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  )
}

export function PlatformHealth({ data, state, compact, onState, reload }: {
  data: Health; state: string; compact: boolean; onState: (value: string) => void; reload: () => void
}) {
  const [verifying, setVerifying] = useState<Incident>()
  const [expanded, setExpanded] = useState<string>()
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  async function start(issue: Incident) {
    if (busy) return
    setError("")
    setBusy(issue.id)
    const result = await apiRequest("/platform/system/incidents/" + issue.id, {
      method: "POST", body: { revision: issue.revision, action: "start" },
    })
    setBusy("")
    if (result.ok) return reload()
    if (result.error instanceof ApiError && result.error.status === 409) return reload()
    setError(result.error.message)
  }
  const { previews, monitors } = data
  const previewStatus = !previews.enabled ? "未启用" : `${previews.pending} 排队或转换中 · ${previews.failed} 失败`
  return (
    <Stack gap="lg">
      <Section title="系统运行" meta={monitors.web.checkedAt && formatDate(monitors.web.checkedAt, "datetime")}>
        <KeyValue columns={compact ? 2 : 5} items={[
          { label: "网页", value: monitorValue(monitors.web) },
          { label: "接口", value: monitorValue(monitors.api) },
          { label: "数据库", value: monitorValue(monitors.database) },
          { label: "数据备份", value: monitorValue(monitors.backup, compact) },
          { label: "恢复验证", value: restoreValue(monitors.backup, compact) },
          { label: "文档预览", value: previews.failed ? <span className="text-destructive">{previewStatus}</span> : previewStatus },
          { label: "在线保存失败", value: data.saveFailures ? <Tag tone="red">{data.saveFailures} 份</Tag> : "0 份" },
          { label: "登录锁定", value: `${data.locked} 个账号` },
          { label: "告警推送", value: deliveryValue(data.delivery) },
          { label: "未恢复异常", value: data.open ? <Tag tone="red">{data.open} 项</Tag> : "0 项" },
        ]} />
      </Section>
      <Section title="异常处理" actions={
        <Segmented size="sm" value={state} label="异常状态"
          onChange={(next) => {
            setExpanded(undefined)
            setError("")
            onState(next)
          }}
          items={[{ label: "未恢复", value: "open" }, { label: "已恢复", value: "resolved" }]} />
      }>
        {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
        {!data.items.length ? <Empty title={state === "resolved" ? "暂无恢复记录" : "暂无待处理异常"} /> : (
          <CellGroup>
            {data.items.map((row) => (
              <Cell key={row.id} title={[row.customer, row.area].filter(Boolean).join(" · ")}
                open={expanded === row.id} onClick={() => setExpanded(expanded === row.id ? undefined : row.id)}
                status={row.automatic && row.handler && !row.resolvedAt && <Tag tone="blue">处理中</Tag>}
                actions={!row.resolvedAt && !(row.automatic && row.handler) && <Button size="sm" variant="plain" disabled={!!busy} loading={busy === row.id}
                  onClick={() => row.handler ? setVerifying(row) : void start(row)}>
                  {row.handler ? "验证恢复" : "开始处理"}
                </Button>}
                detail={<div className="wrap-anywhere">
                  {row.automatic && row.occurrences > 1 && <div>首次异常 · {formatDate(row.firstAt, "datetime")}</div>}
                  <div>{[row.automatic && (row.occurrences > 1 ? "最近异常" : "异常时间"), formatDate(row.lastAt, "datetime"), `${row.occurrences} 次`, row.handler && row.handler + " 处理",
                    row.reviewOn && !row.resolvedAt && row.reviewOn + " 客户复核"].filter(Boolean).join(" · ")}</div>
                  {row.previousVerification && <span className="block">上次验证 · {row.previousVerification}</span>}
                  {row.reported && <span className="block">{row.reported}</span>}
                  {row.resolvedAt && <span className="block">{formatDate(row.resolvedAt, "datetime")} · {row.automatic ? "自动恢复" : `${row.verifier} 验证恢复`} · {row.verification}</span>}
                  {row.callbackState && <span className="block">
                    {row.callbackState === "verified" ? "客户确认已恢复" : row.callbackState === "returned" ? "回访未恢复，已重新转交" : `${row.reviewOn} 回访`}
                  </span>}
                </div>} />
            ))}
          </CellGroup>
        )}
      </Section>
      {verifying && <Verification issue={verifying} close={(refresh) => {
        setVerifying(undefined)
        if (refresh) reload()
      }} />}
    </Stack>
  )
}
