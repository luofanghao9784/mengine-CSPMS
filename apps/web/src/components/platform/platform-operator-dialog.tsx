import { useState } from "react"
import { Button, Field, FormGroup, FormRow, KeyValue, Segmented, Select, Stack, TextArea } from "@lanyun/ui"

import { platformRoles, type PlatformRole } from "@/app/platform-roles"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiRequest } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import { AssigneeSelect } from "./platform-assignment-dialog"

export interface Operator {
  customers: number
  id: string
  name: string
  phoneMasked: string
  role: PlatformRole
  active: boolean
  self: boolean
  pending: boolean
  lastLogin: string | null
  revision: string | null
}

const assignments = Object.entries(platformRoles).map(([value, label]) => ({ value, label }))
const scopes: Record<PlatformRole, string> = {
  admin: "全部平台业务、岗位授权与操作日志",
  operations: "客户使用分析、服务跟进与到期续期",
  billing: "项目核价、收退款和逾期跟进",
  knowledge: "平台知识库、发文与回执",
  maintenance: "运行情况、异常处理与资源用量",
}

export function OperatorDialog({ account, onClose }: {
  account: Operator | null
  onClose: (reload: boolean) => void
}) {
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const [role, setRole] = useState<string>(account?.role ?? "")
  const [active, setActive] = useState(account?.active ?? true)
  const [reason, setReason] = useState("")
  const [reset, setReset] = useState(false)
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [successorId, setSuccessor] = useState("")
  const handover = account && account.customers > 0 && !reset && (!active || (role !== "operations" && role !== "admin"))
  const changed = role !== (account?.role ?? "") || active !== (account?.active ?? true)
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: !password && !stale && Boolean(changed || phone || name || reason),
    busy, onClose: () => onClose(stale),
  })

  async function save() {
    if (busy || stale) return
    if (!account && !name.trim()) return setError("请填写姓名")
    if (!account && !/^\S{3,20}$/u.test(phone.trim())) return setError("登录账号须为 3–20 位，不能包含空格")
    if (!role) return setError("请选择岗位")
    if (handover && !successorId) return setError("请选择接手的负责人")
    if (account && !reason.trim()) return setError("请填写操作原因")
    setError("")
    setBusy(true)
    const body = account ? {
      id: account.id, revision: account.revision, reason: reason.trim(),
      ...(reset ? { action: "reset" } : {
        action: "update", role, active, customers: account.customers, ...(handover && { successorId }),
      }),
    } : { action: "create", name: name.trim(), phone: phone.trim(), role }
    const result = await apiRequest<{ initialPassword?: string }>("/platform/system/operators", { method: "POST", body })
    setBusy(false)
    if (!result.ok) {
      setError(result.error.message)
      if (account && result.error instanceof ApiError && result.error.status === 409) setStale(true)
      return
    }
    if (result.data.initialPassword) setPassword(result.data.initialPassword)
    else onClose(true)
  }

  if (password) return (
    <Dialog open>
      <DialogContent kind="message">
        <DialogHeader>
          <DialogTitle>{account ? "密码已重置" : "平台账号已开通"}</DialogTitle>
          <DialogDescription>初始密码仅显示一次，首次登录需修改。</DialogDescription>
        </DialogHeader>
        <KeyValue columns={1} items={[
          { label: "姓名", value: account?.name ?? name.trim() },
          { label: "登录账号", value: account?.phoneMasked ?? phone.trim() },
          { label: "初始密码", value: <span className="select-all">{password}</span> },
        ]} />
        <DialogFooter><Button variant="primary" onClick={() => onClose(true)}>我已记录</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{account ? "管理平台账号" : "新增平台账号"}</DialogTitle>
            {account && <DialogDescription>{account.name} · {account.phoneMasked}</DialogDescription>}
          </DialogHeader>
          <FormGroup>
            {!account && <>
              <FormRow label="姓名" htmlFor="operator-name" required>
                <Field id="operator-name" maxLength={50} value={name} disabled={busy}
                  onChange={(event) => { setName(event.target.value); setError("") }} />
              </FormRow>
              <FormRow label="登录账号" htmlFor="operator-phone" required>
                <Field id="operator-phone" placeholder="电话号码" autoComplete="off" maxLength={20} value={phone} disabled={busy}
                  onChange={(event) => { setPhone(event.target.value); setError("") }} />
              </FormRow>
            </>}
            {account?.active && <FormRow label="操作">
              <Segmented size="sm" label="账号操作" value={reset ? "reset" : "update"}
                items={[{ value: "update", label: "岗位与状态" }, { value: "reset", label: "重置密码" }]}
                onChange={(value) => { if (!busy) { setReset(value === "reset"); setError("") } }} />
            </FormRow>}
            {!reset && <FormRow label="岗位" required>
              <Stack gap="xs" className="max-w-full">
                <Select label="岗位" variant="field" value={role} options={assignments} placeholder="选择岗位"
                  disabled={busy || stale} onChange={(value) => { setRole(value); setError("") }} />
                {role && <span className="ly-footnote text-muted-foreground">{scopes[role as PlatformRole]}</span>}
              </Stack>
            </FormRow>}
            {account && !reset && <FormRow label="账号状态">
              <Segmented label="账号状态" size="sm" value={active ? "active" : "disabled"}
                items={[{ value: "active", label: "启用" }, { value: "disabled", label: "停用" }]}
                onChange={(value) => { if (!busy) setActive(value === "active") }} />
            </FormRow>}
            {handover && <FormRow label={`移交 ${account.customers} 家客户`} required>
              <AssigneeSelect exclude={account.id} value={successorId} onChange={setSuccessor} disabled={busy || stale} />
            </FormRow>}
            {account && <FormRow label="操作原因" htmlFor="operator-reason" required>
              <TextArea id="operator-reason" rows={2} maxLength={300} value={reason} disabled={busy || stale}
                onChange={(event) => { setReason(event.target.value); setError("") }} />
            </FormRow>}
          </FormGroup>
          {error && <p className="ly-body text-destructive" role="alert">{error}</p>}
          <DialogFooter>
            {stale ? <Button onClick={() => onClose(true)}>刷新账号</Button> : <>
              <Button disabled={busy} onClick={requestClose}>取消</Button>
              <Button variant={reset || !active ? "danger" : "primary"} loading={busy} disabled={!!account && !reset && !changed}
                onClick={() => void save()}>
                {!account ? "开通账号" : reset ? "确认重置密码" : !active && account.active ? "确认停用" : "保存"}
              </Button>
            </>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  )
}
