import { useEffect, useRef, useState } from "react"
import { Plus, Trash2 } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { PartyAccountDialog, type PartyAccountDialogMode } from "@/components/company/party-account-dialog"
import { OneTimePasswordDialog } from "@/components/platform/platform-user-action-dialogs"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { ApiError } from "@/lib/api/errors"
import {
  deletePartyContact,
  resetPartyContactPassword,
  setPartyContactActive,
  type PartyAccount,
  type PartyDetailLegacyContact,
  type PartyType,
} from "@/lib/api/parties"
import type { PartyAccountOperations } from "@/components/company/parties-page-api"

export interface PartyAccountListProject {
  readonly id: string
  readonly name: string
}

/** 联系人操作适配器：公司侧默认用现有 `/company/*`，平台侧注入 `/platform/*`。 */
export type PartyAccountListApi = PartyAccountOperations

export interface PartyAccountListProps {
  readonly partyId: string
  /** 平台侧行的显式目标公司；公司侧省略。 */
  readonly tenantId?: string
  readonly partyType: PartyType
  readonly partyName: string
  readonly accounts: readonly PartyAccount[]
  readonly legacyContact: PartyDetailLegacyContact | null
  /** 本单位已关联项目（建设/施工候选上限）。 */
  readonly partyProjects: readonly PartyAccountListProject[]
  readonly reloadError?: string
  readonly canManage: boolean
  /** 联系人重置口令能力。 */
  readonly canResetPassword?: boolean
  readonly api?: PartyAccountListApi
  readonly onReload: () => void
}

interface DialogTarget {
  readonly mode: PartyAccountDialogMode
  readonly account: PartyAccount | null
}

interface ConfirmTarget {
  readonly kind: "toggle" | "reset" | "delete"
  readonly account: PartyAccount
}

interface BatchFailure {
  readonly memberId: string
  readonly name: string
  readonly message: string
}

interface BatchResult {
  readonly successCount: number
  readonly failures: readonly BatchFailure[]
}

function errorMessage(error: ApiError | { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

/** 访问位文字：NULL 是历史账号沿用原权限，0 是明确无访问位。 */
export function partyAccessText(value: number | null): string {
  if (value === null) return "沿用原权限"
  const parts: string[] = []
  if ((value & 1) !== 0) parts.push("首页")
  if ((value & 2) !== 0) parts.push("资料归档")
  if ((value & 4) !== 0) parts.push("事件提醒")
  return parts.length === 0 ? "无" : parts.join("、")
}

export function PartyAccountList({
  partyId,
  tenantId,
  partyType,
  partyName,
  accounts,
  legacyContact,
  partyProjects,
  reloadError,
  canManage,
  canResetPassword = true,
  api,
  onReload,
}: PartyAccountListProps) {
  const [dialogTarget, setDialogTarget] = useState<DialogTarget | null>(null)
  const [credential, setCredential] = useState<{ name: string; password: string } | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null)
  const [confirmError, setConfirmError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const selectedAccounts = accounts.filter((account) => selected.has(account.memberId))

  const toggleSelected = (memberId: string, checked: boolean) => {
    const next = new Set(selected)
    if (checked) next.add(memberId)
    else next.delete(memberId)
    setSelected(next)
  }

  const openDialog = (mode: PartyAccountDialogMode, account: PartyAccount | null) => {
    setCredential(null)
    setDialogTarget({ mode, account })
  }

  const handleCompleted = (
    result:
      | { readonly type: "opened"; readonly account: PartyAccount; readonly temporaryPassword: string }
      | { readonly type: "saved"; readonly account: PartyAccount },
  ) => {
    if (result.type === "opened") {
      setCredential({ name: result.account.name, password: result.temporaryPassword })
    }
    onReload()
  }

  const runConfirm = async () => {
    if (confirmTarget === null) return
    setBusy(true)
    setConfirmError(undefined)
    try {
      if (confirmTarget.kind === "reset") {
        const result =
          api?.resetPassword !== undefined
            ? await api.resetPassword(partyId, partyType, confirmTarget.account.memberId, tenantId)
            : await resetPartyContactPassword(
                partyId,
                partyType,
                confirmTarget.account.memberId,
              )
        // 平台切公司或离开页面后，旧请求不能展示口令，也不能重新展开旧名册行。
        if (tenantId !== undefined && !mounted.current) return
        if (!result.ok) {
          setConfirmError(errorMessage(result.error))
          return
        }
        setCredential({
          name: confirmTarget.account.name,
          password: result.data.temporaryPassword,
        })
        setConfirmTarget(null)
        onReload()
        return
      }
      if (confirmTarget.kind === "toggle") {
        const result =
          api !== undefined
            ? await api.setContactActive(
                partyId,
                partyType,
                confirmTarget.account.memberId,
                !confirmTarget.account.isActive,
                tenantId,
              )
            : await setPartyContactActive(
                partyId,
                partyType,
                confirmTarget.account.memberId,
                !confirmTarget.account.isActive,
              )
        if (!result.ok) {
          setConfirmError(errorMessage(result.error))
          return
        }
        setConfirmTarget(null)
        onReload()
        return
      }
      const result =
        api !== undefined
          ? await api.deleteContact(partyId, partyType, confirmTarget.account.memberId, tenantId)
          : await deletePartyContact(partyId, partyType, confirmTarget.account.memberId)
      if (!result.ok) {
        setConfirmError(errorMessage(result.error))
        return
      }
      setConfirmTarget(null)
      onReload()
    } finally {
      setBusy(false)
    }
  }

  /**
   * 批量删账号：没有批量接口，按勾选行逐个顺序调用 DELETE，结束后逐行保留失败原因。
   * 成功的行移出勾选，失败的行继续勾选，便于重试。
   */
  const runBatchDelete = async () => {
    setBatchBusy(true)
    let successCount = 0
    const failures: BatchFailure[] = []
    for (const account of selectedAccounts) {
      const result =
        api !== undefined
          ? await api.deleteContact(partyId, partyType, account.memberId, tenantId)
          : await deletePartyContact(partyId, partyType, account.memberId)
      if (result.ok) {
        successCount += 1
      } else {
        failures.push({
          memberId: account.memberId,
          name: account.name,
          message: errorMessage(result.error),
        })
      }
    }
    setBatchResult({ successCount, failures })
    setSelected(new Set(failures.map((failure) => failure.memberId)))
    setBatchBusy(false)
    onReload()
  }

  const closeBatch = () => {
    setBatchOpen(false)
    setBatchResult(null)
  }

  const confirmTitle =
    confirmTarget === null
      ? ""
      : confirmTarget.kind === "reset"
        ? "重置联系人口令？"
        : confirmTarget.kind === "delete"
          ? "删除联系人账号？"
          : confirmTarget.account.isActive
            ? "停用联系人？"
            : "启用联系人？"

  const confirmDescription =
    confirmTarget === null
      ? ""
      : confirmTarget.kind === "reset"
        ? `确认重置「${confirmTarget.account.name}」的登录口令？旧口令与现有登录会立即失效，新口令只显示一次。`
        : confirmTarget.kind === "delete"
          ? `确认删除「${confirmTarget.account.name}」？删除后该联系人不再出现在账号列表，已关联的项目岗位同时停用。`
          : confirmTarget.account.isActive
            ? `确认停用「${confirmTarget.account.name}」？停用后该账号立即退出登录，项目岗位同时停用。`
            : `确认启用「${confirmTarget.account.name}」？启用后账号可重新登录，但不会自动恢复此前撤下的项目岗位。`

  return (
    <section
      data-slot="party-account-list"
      aria-label={`${partyName} 的联系人账号`}
      className="space-y-3 rounded-xl border border-input bg-muted/30 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">联系人账号</h3>
          <p className="text-xs text-muted-foreground">
            联系电话即登录号；一次性口令只在开通/重置当次显示。
          </p>
        </div>
        {canManage ? (
          <Button size="sm" variant="outline" onClick={() => openDialog("create", null)}>
            <Plus className="size-3.5" aria-hidden="true" />
            新增联系人
          </Button>
        ) : null}
      </div>

      {reloadError !== undefined ? (
        <p role="alert" className="text-xs text-destructive">
          联系人账号刷新失败：{reloadError}
        </p>
      ) : null}

      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">未开户</p>
      ) : null}

      {accounts.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              {canManage ? <TableHead className="w-10">选择</TableHead> : null}
              <TableHead>姓名</TableHead>
              <TableHead>联系电话</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>项目数</TableHead>
              <TableHead>访问位</TableHead>
              {canManage ? <TableHead>操作</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.map((account) => (
              <TableRow key={account.memberId}>
                {canManage ? (
                  <TableCell>
                    <Checkbox
                      aria-label={`选择联系人 ${account.name}`}
                      checked={selected.has(account.memberId)}
                      onCheckedChange={(checked) =>
                        toggleSelected(account.memberId, checked === true)
                      }
                    />
                  </TableCell>
                ) : null}
                <TableCell className="font-medium">{account.name}</TableCell>
                <TableCell>{account.phoneMasked ?? "—"}</TableCell>
                <TableCell>
                  <StatusTag status={account.isActive ? "启用" : "停用"} />
                </TableCell>
                <TableCell>{String(account.projectIds.length)}</TableCell>
                <TableCell>{partyAccessText(account.partyAccess)}</TableCell>
                {canManage ? (
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => openDialog("edit", account)}
                      >
                        编辑
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setConfirmError(undefined)
                          setConfirmTarget({ kind: "toggle", account })
                        }}
                      >
                        {account.isActive ? "停用" : "启用"}
                      </Button>
                      {canResetPassword ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setConfirmError(undefined)
                            setConfirmTarget({ kind: "reset", account })
                          }}
                        >
                          重置口令
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() => {
                          setConfirmError(undefined)
                          setConfirmTarget({ kind: "delete", account })
                        }}
                      >
                        删除
                      </Button>
                    </div>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      {canManage && accounts.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {selected.size === 0
              ? "勾选联系人后可批量删除"
              : `已选择 ${selected.size} 个联系人，将逐行提交并反馈结果`}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={selected.size === 0}
            onClick={() => {
              setBatchResult(null)
              setBatchOpen(true)
            }}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            删除账号
          </Button>
        </div>
      ) : null}

      {legacyContact !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-input px-3 py-2">
          <div className="text-sm">
            <span className="text-muted-foreground">旧文字联系人：</span>
            <span className="font-medium">{legacyContact.name ?? "—"}</span>
            <span className="ml-2 text-muted-foreground">{legacyContact.phoneMasked ?? "—"}</span>
            <StatusTag status="未开户" />
          </div>
          {canManage ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => openDialog("backfill", null)}
            >
              补录开户
            </Button>
          ) : null}
        </div>
      ) : null}

      {dialogTarget !== null ? (
        <PartyAccountDialog
          open
          mode={dialogTarget.mode}
          partyId={partyId}
          tenantId={tenantId}
          partyType={partyType}
          partyName={partyName}
          account={dialogTarget.account}
          legacyContact={legacyContact}
          partyProjects={partyProjects}
          api={api}
          onCompleted={handleCompleted}
          onClose={() => setDialogTarget(null)}
        />
      ) : null}

      <Dialog
        open={confirmTarget !== null}
        onOpenChange={(next) => {
          if (!next && !busy) {
            setConfirmTarget(null)
            setConfirmError(undefined)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{confirmTitle}</DialogTitle>
            <DialogDescription>{confirmDescription}</DialogDescription>
          </DialogHeader>
          {confirmError !== undefined ? (
            <p role="alert" className="text-xs text-destructive">
              {confirmError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setConfirmTarget(null)
                setConfirmError(undefined)
              }}
            >
              取消
            </Button>
            <Button
              variant={confirmTarget?.kind === "delete" || confirmTarget?.kind === "toggle" ? "destructive" : "default"}
              disabled={busy}
              onClick={() => void runConfirm()}
            >
              {busy
                ? "提交中…"
                : confirmTarget?.kind === "reset"
                  ? "确认重置"
                  : confirmTarget?.kind === "delete"
                    ? "确认删除"
                    : confirmTarget?.account.isActive
                      ? "确认停用"
                      : "确认启用"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={batchOpen}
        onOpenChange={(next) => {
          if (!next && !batchBusy) closeBatch()
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md" data-testid="party-account-batch-delete">
          <DialogHeader>
            <DialogTitle>删除账号</DialogTitle>
            <DialogDescription>
              {`将逐个删除已勾选的 ${selectedAccounts.length} 个联系人账号；失败的行会保留勾选并显示原因。`}
            </DialogDescription>
          </DialogHeader>
          {batchResult !== null ? (
            <div className="space-y-2 text-sm">
              <p className="font-medium">
                {`批量删除结果：成功 ${batchResult.successCount} 项，失败 ${batchResult.failures.length} 项。`}
              </p>
              {batchResult.failures.length === 0 ? (
                <p className="text-xs text-muted-foreground">勾选的联系人已全部删除。</p>
              ) : (
                <ul className="space-y-1 text-xs">
                  {batchResult.failures.map((failure) => (
                    <li key={failure.memberId}>
                      <span className="font-medium">{failure.name}</span>
                      <span className="text-destructive">：{failure.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
          <DialogFooter>
            {batchResult === null ? (
              <>
                <Button variant="ghost" disabled={batchBusy} onClick={closeBatch}>
                  取消
                </Button>
                <Button
                  variant="destructive"
                  disabled={batchBusy || selectedAccounts.length === 0}
                  onClick={() => void runBatchDelete()}
                >
                  {batchBusy ? "删除中…" : `删除 ${selectedAccounts.length} 项`}
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={closeBatch}>
                关闭
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OneTimePasswordDialog
        open={credential !== null}
        userName={credential?.name ?? ""}
        temporaryPassword={credential?.password ?? null}
        onClose={() => setCredential(null)}
      />
    </section>
  )
}
