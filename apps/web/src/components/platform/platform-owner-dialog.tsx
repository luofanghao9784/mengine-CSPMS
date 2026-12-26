import { useEffect, useState } from "react"
import { Button, Checkbox, Field, FormGroup, FormRow, Select, TextArea, Timeline, formatDate } from "@lanyun/ui"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiRequest } from "@/lib/api/client"
import type { PlatformTenantRow } from "./platform-tenant-accounts-api"

type Member = { id: string; name: string; phoneMasked: string }
type Ownership = {
  active: boolean
  owner: Member | null
  candidates: Member[]
  staff: Member[]
  canTakeOver: boolean
  history: { id: string; fromName: string; toName: string; actorName: string; at: string; reason: string; authorization: string | null }[]
}

function memberLabel(member: Member) {
  return [member.name, member.phoneMasked].filter(Boolean).join(" · ")
}

export function PlatformOwnerDialog({ tenant, onClose, onSaved }: {
  tenant: PlatformTenantRow
  onClose: () => void
  onSaved: (name: string) => void
}) {
  const path = `/platform/tenants/${tenant.id}/owner`
  const [detail, setDetail] = useState<Ownership>()
  const [memberId, setMemberId] = useState("")
  const [takeover, setTakeover] = useState(false)
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const [authorization, setAuthorization] = useState("")
  const [verified, setVerified] = useState(false)
  const [password, setPassword] = useState("")
  const [reason, setReason] = useState("")
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: Boolean((memberId && memberId !== "new") || reason || name || phone || authorization || verified),
    busy: saving, onClose,
  })

  useEffect(() => {
    const controller = new AbortController()
    void apiRequest<Ownership>(path, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setDetail(result.data)
      else setError(result.error.message)
    })
    return () => controller.abort()
  }, [path])

  const candidates = (takeover ? detail?.staff : detail?.candidates) ?? []
  const options = candidates.map((member) => ({ value: member.id, label: memberLabel(member) }))
  if (takeover) options.push({ value: "new", label: "新建接任人账号" })
  const successor = candidates.find((member) => member.id === memberId)
  const create = takeover && memberId === "new"
  const canTransfer = detail?.active && detail.owner && (takeover || detail.candidates.length > 0)
  const ready = (create ? name.trim() && phone.trim() : successor) && reason.trim() && (!takeover || (verified && authorization.trim()))
  const save = async () => {
    if (!detail?.owner || !canTransfer || !ready || saving) return
    if (create && !/^\S{3,20}$/u.test(phone.trim())) return setError("手机号应为 3–20 位，不含空格")
    setSaving(true)
    setError("")
    const result = await apiRequest<{ initialPassword?: string }>(path, {
      method: "POST",
      body: {
        fromMemberId: detail.owner.id, reason: reason.trim(),
        ...(create ? { newOwner: { displayName: name.trim(), phone: phone.trim() } } : { toMemberId: memberId }),
        ...(takeover && { authorization: authorization.trim(), verified }),
      },
    })
    setSaving(false)
    if (!result.ok) return setError(result.error.message)
    if (result.data.initialPassword) return setPassword(result.data.initialPassword)
    onSaved(successor?.name ?? name.trim())
  }

  if (password) return (
    <Dialog open>
      <DialogContent kind="message">
        <DialogHeader>
          <DialogTitle>接管已完成</DialogTitle>
          <DialogDescription>{tenant.name} · {name} · {phone}</DialogDescription>
        </DialogHeader>
        <FormGroup><FormRow label="初始口令"><code className="break-all">{password}</code></FormRow></FormGroup>
        <p className="ly-footnote">口令仅显示一次，请交给新主管理员。首次登录须修改密码。</p>
        <DialogFooter><Button variant="primary" onClick={() => onSaved(name.trim())}>我已记录</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent kind="form">
          <DialogHeader>
            <DialogTitle>{takeover ? "授权接管主管理员" : "交接主管理员"}</DialogTitle>
            <DialogDescription>{tenant.name}</DialogDescription>
          </DialogHeader>
          {!detail && !error && <p role="status">正在读取管理员…</p>}
          {detail && (
            <>
              <FormGroup>
                <FormRow label="当前主管理员">{detail.owner ? memberLabel(detail.owner) : "暂无主管理员"}</FormRow>
                {canTransfer && <>
                  {candidates.length > 0 && <FormRow label="接任人" required>
                    <Select variant="field" label="接任人" placeholder={takeover ? "选择员工或新建账号" : "选择公司管理员"}
                      value={memberId} options={options} disabled={saving}
                      onChange={(id) => { setMemberId(id); setVerified(false); setError("") }} />
                  </FormRow>}
                  {create && <>
                    <FormRow label="接任人姓名" htmlFor="successor-name" required>
                      <Field id="successor-name" value={name} maxLength={50} disabled={saving}
                        onChange={(event) => { setName(event.target.value); setVerified(false) }} />
                    </FormRow>
                    <FormRow label="登录手机号" htmlFor="successor-phone" required>
                      <Field id="successor-phone" autoComplete="off" maxLength={20} value={phone} disabled={saving}
                        onChange={(event) => { setPhone(event.target.value); setVerified(false); setError("") }} />
                    </FormRow>
                  </>}
                  <FormRow label="交接原因" htmlFor="transfer-reason" required>
                    <TextArea id="transfer-reason" rows={2} maxLength={300} value={reason} disabled={saving}
                      onChange={(event) => setReason(event.target.value)} />
                  </FormRow>
                  {takeover && <FormRow label="授权依据" htmlFor="owner-basis" required>
                    <TextArea id="owner-basis" rows={2} value={authorization} maxLength={300} disabled={saving}
                      placeholder="授权文件编号或核验记录"
                      onChange={(event) => { setAuthorization(event.target.value); setVerified(false) }} />
                  </FormRow>}
                </>}
              </FormGroup>
              {canTransfer ? (takeover ? (
                <Checkbox label="已核验公司授权及接任人身份，同意停用原主管理员在本公司的权限"
                  checked={verified} disabled={saving} onChange={(event) => setVerified(event.target.checked)} />
              ) : <p className="ly-footnote text-muted-foreground">原主管理员保留公司管理员权限，双方需重新登录。</p>)
                : !detail.active ? <p>公司已停用</p>
                  : <p className="ly-body">暂无其他可接任的公司管理员。{detail.canTakeOver && "原主管理员无法交接时，可凭公司授权办理接管。"}</p>}
              {detail.canTakeOver && !takeover && (
                <a className="ly-footnote text-primary hover:underline" href={`/platform/users?tenantId=${tenant.id}`}>
                  重置原主管理员密码
                </a>
              )}
              {!takeover && detail.history.length > 0 && (
                <details className="ly-footnote">
                  <summary className="cursor-pointer">交接记录（{detail.history.length}）</summary>
                  <Timeline items={detail.history.map((item) => ({
                    time: formatDate(item.at, "datetime"),
                    title: [item.authorization && "授权接管", item.fromName + " → " + item.toName].filter(Boolean).join(" · "),
                    detail: <span className="wrap-anywhere">{[item.actorName, item.reason, item.authorization].filter(Boolean).join(" · ")}</span>,
                  }))} />
                </details>
              )}
            </>
          )}
          {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
          {canTransfer ? (
            <DialogFooter>
              <Button disabled={saving} onClick={requestClose}>取消</Button>
              <Button variant={takeover ? "danger" : "primary"} loading={saving} disabled={!ready}
                onClick={() => void save()}>{takeover ? "确认接管" : "确认交接"}</Button>
            </DialogFooter>
          ) : detail?.canTakeOver && <DialogFooter>
            <Button onClick={requestClose}>取消</Button>
            <Button variant="primary" onClick={() => {
              setTakeover(true)
              if (!detail.staff.length) setMemberId("new")
            }}>授权接管</Button>
          </DialogFooter>}
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  )
}
