import { useState } from "react"
import { Button, DatePicker, FormGroup, FormRow, Segmented, TextArea } from "@lanyun/ui"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiRequest } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import type { CustomerDetail, ServiceProject } from "./platform-customer-page"

export type ServiceAction =
  | { action: "renew" | "restore" | "terminate" }
  | { action: "retain" | "release"; project: ServiceProject }

const titles = {
  renewal_review: "预约复核", renew: "登记续期", restore: "恢复合作", terminate: "终止合作", retain: "资料保管", release: "结束保管",
}

export function ServiceDialog({ detail, change, onClose, onSaved, onViewProject }: {
  detail: CustomerDetail
  change: ServiceAction
  onClose: (refresh: boolean) => void
  onSaved: (action: keyof typeof titles) => void
  onViewProject: () => void
}) {
  const { tenant, info } = detail
  const [action, setAction] = useState<keyof typeof titles>(change.action)
  const reviewing = action === "renewal_review"
  const project = "project" in change ? change.project : undefined
  const needsDate = action === "renew" || action === "retain" || reviewing
  const previous = project ? project.retentionDeadline : info.serviceUntil
  const renewal = change.action === "renew" && info.renewalDue
  const retention = Boolean(project && previous)
  const title = renewal ? "续期跟进" : retention ? "资料保管" : action === "renew" && !previous ? "登记期限" : titles[action]
  const dateLabel = reviewing ? "复核日期" : project ? "保管至" : "服务至"
  const minimum = reviewing ? info.today : previous && previous >= info.today ? previous : null
  const [until, setUntil] = useState("")
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [stale, setStale] = useState(false)
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: !stale && Boolean(reason || until), busy: saving, onClose: () => onClose(stale),
  })
  const blocked = action === "terminate" && detail.exitObstacle
  const save = async () => {
    if (saving || blocked || stale) return
    if (needsDate && !until) return setError(reviewing ? "请选择复核日期" : "请选择截止日期")
    if (needsDate && minimum && until <= minimum) return setError(reviewing ? "复核日期须晚于今天" : "请选择晚于原期限的日期")
    if (!reason.trim()) return setError(reviewing ? "请填写跟进情况" : "请填写办理原因")
    setSaving(true)
    const result = await apiRequest<void>(`/platform/tenants/${tenant.id}/service`, {
      method: "POST",
      body: {
        action, version: info.version, reason: reason.trim(),
        ...(reviewing ? { reviewOn: until } : needsDate && { until }),
        ...(project && { projectId: project.id, reviewVersion: project.reviewVersion }),
      },
    })
    setSaving(false)
    if (result.ok) return onSaved(action)
    setError(result.error.message)
    if (result.error instanceof ApiError && result.error.status === 409) setStale(true)
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent kind={blocked ? "alert" : "form"}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{project?.name ?? tenant.name}</DialogDescription>
          </DialogHeader>
          {blocked ? <p className="ly-body">{blocked}</p> : (
            <FormGroup>
              {previous && (needsDate || retention) && <FormRow label="原截止日">{previous}</FormRow>}
              {renewal && info.renewalReviewOn && (
                <FormRow label="上次跟进">
                  <span className="wrap-anywhere">{info.renewalReviewOn} 复核 · {info.renewalNote}</span>
                </FormRow>
              )}
              {(renewal || retention) && (
                <Segmented block size="sm" label="办理方式" value={action}
                  items={renewal ? [{ value: "renew", label: "登记续期" }, { value: "renewal_review", label: "预约复核" }]
                    : [{ value: "retain", label: "延长保管" }, { value: "release", label: "结束保管" }]}
                  onChange={(next) => {
                    if (saving || stale) return
                    setAction(next as keyof typeof titles)
                    setUntil("")
                    setError("")
                  }} />
              )}
              {needsDate && (
                <FormRow label={dateLabel} required>
                  <DatePicker label={dateLabel} className="min-w-36!" min={info.today} today={info.today} value={until || null}
                    isDisabled={(day) => minimum !== null && day <= minimum}
                    disabled={saving || stale} onChange={(day) => { setUntil(day ?? ""); if (!stale) setError("") }} />
                </FormRow>
              )}
              <FormRow label={reviewing ? "跟进情况" : "办理原因"} htmlFor="service-reason" required>
                <TextArea id="service-reason" maxLength={300} rows={3} value={reason} disabled={saving || stale}
                  onChange={(event) => { setReason(event.target.value); if (!stale) setError("") }} />
              </FormRow>
            </FormGroup>
          )}
          {!blocked && <p className="ly-footnote text-muted-foreground">{{
            terminate: "立即停用公司并注销成员会话，保留项目、资料和收费记录。",
            restore: "重新启用公司，原成员需重新登录。原服务期限不再沿用。",
            renewal_review: "复核当天重新提醒，服务期限不变。",
            renew: "到期不自动停用，不产生收费。",
            retain: "登记保管约定，不改变项目状态和查阅权限。",
            release: "结束保管约定，已存资料不会删除。",
          }[action]}</p>}
          {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
          <DialogFooter>
            {blocked ? (
              <Button variant="primary" onClick={onViewProject}>{detail.exitFeeProject ? "办理结算" : "查看项目"}</Button>
            ) : stale ? (
              <Button onClick={() => onClose(true)}>刷新详情</Button>
            ) : (
              <>
                <Button disabled={saving} onClick={requestClose}>取消</Button>
                <Button variant={action === "terminate" || action === "release" ? "danger" : "primary"}
                  loading={saving} onClick={() => void save()}>{needsDate ? "保存" : titles[action]}</Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  )
}
