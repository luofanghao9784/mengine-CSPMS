import { useEffect, useState } from "react"
import { Button, FormGroup, FormRow, Select, TextArea } from "@lanyun/ui"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiRequest } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import type { CustomerDetail } from "./platform-customer-page"

type Assignee = { id: string; name: string; phoneMasked: string; self: boolean }

export function AssigneeSelect({ exclude, value, onChange, disabled, claim = false }: {
  exclude: string | null
  value: string
  onChange: (value: string) => void
  disabled: boolean
  claim?: boolean
}) {
  const [people, setPeople] = useState<Assignee[]>()
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    void apiRequest<{ items: Assignee[] }>("/platform/assignees", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (!result.ok) return setError(result.error.message)
      const candidates = result.data.items.filter((person) => person.id !== exclude && (!claim || person.self))
      setPeople(candidates)
      if (!candidates.length) setError("暂无可接手的负责人")
      else if (claim) onChange(candidates[0]!.id)
    })
    return () => controller.abort()
  }, [exclude, claim, onChange])

  if (error) return <span role="alert" className="ly-body text-destructive">{error}</span>
  if (claim) return <span>{people?.[0]?.name ?? "…"}</span>
  return <Select label="跟进负责人" variant="field" value={value} onChange={onChange}
    placeholder="选择负责人" disabled={disabled || !people}
    options={(people ?? []).map((person) => ({
      value: person.id, label: [person.name, person.self ? "我" : person.phoneMasked].filter(Boolean).join(" · "),
    }))} />
}

export function AssignmentDialog({ detail, onClose, onSaved }: {
  detail: CustomerDetail
  onClose: (refresh: boolean) => void
  onSaved: (message: string) => void
}) {
  const { tenant, activity } = detail
  const claim = Boolean(detail.activityOnly && !activity.responsibleId)
  const [successorId, setSuccessor] = useState("")
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState("")
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: !stale && !claim && Boolean(reason || successorId),
    busy: saving, onClose: () => onClose(stale),
  })

  async function save() {
    if (!successorId || saving || stale) return
    if (!claim && !reason.trim()) return setError("请填写操作原因")
    setSaving(true)
    const result = await apiRequest<void>(`/platform/tenants/${tenant.id}/assignment`, {
      method: "POST", body: { revision: activity.assignmentRevision, successorId, reason: claim ? "主动接手" : reason.trim() },
    })
    setSaving(false)
    if (result.ok) return onSaved(activity.responsibleId ? "跟进已移交" : "已指定跟进负责人")
    setError(result.error.message)
    if (result.error instanceof ApiError && [403, 409].includes(result.error.status)) setStale(true)
  }

  return <>
    <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{claim ? "接手跟进" : activity.responsibleId ? "移交跟进" : "分配负责人"}</DialogTitle>
          <DialogDescription>{tenant.name}</DialogDescription>
        </DialogHeader>
        <FormGroup>
          {activity.responsibleId && <FormRow label="原负责人">{activity.responsible}</FormRow>}
          <FormRow label="跟进负责人" required={!claim}>
            <AssigneeSelect claim={claim} exclude={activity.responsibleId} value={successorId}
              onChange={setSuccessor} disabled={saving || stale} />
          </FormRow>
          {activity.reviewOn && <FormRow label="复核日期">{activity.reviewOn}</FormRow>}
          {!claim && <FormRow label="操作原因" required htmlFor="assignment-reason">
            <TextArea id="assignment-reason" rows={2} maxLength={300} value={reason} disabled={saving || stale}
              onChange={(event) => { setReason(event.target.value); setError("") }} />
          </FormRow>}
        </FormGroup>
        {error && <p className="ly-body text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          {stale ? <Button onClick={() => onClose(true)}>刷新详情</Button> : <>
            <Button onClick={requestClose} disabled={saving}>取消</Button>
            <Button variant="primary" disabled={!successorId} loading={saving} onClick={() => void save()}>
              {claim ? "确认接手" : activity.responsibleId ? "确认移交" : "确认分配"}
            </Button>
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {discardDialog}
  </>
}
