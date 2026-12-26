import { Grid } from "@lanyun/ui"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"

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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  formatCompanyProjectOption,
  listAllCompanyProjectOptions,
  type CompanyProjectOption,
} from "@/lib/api/company-project-options"
import {
  openPartyContact,
  updatePartyContact,
  type PartyAccount,
  type PartyContactPayload,
  type PartyDetailLegacyContact,
  type PartyType,
} from "@/lib/api/parties"
import type { PartyAccountOperations } from "@/components/company/parties-page-api"
import { validateAccountPhone } from "@/lib/login-validation"

export interface PartyAccountDialogProject {
  readonly id: string
  readonly name: string
}

export type PartyAccountDialogMode = "create" | "edit" | "backfill"

export interface PartyAccountDialogProps {
  readonly open: boolean
  readonly mode: PartyAccountDialogMode
  readonly partyId: string
  /** 平台侧行的显式目标公司；公司侧省略。 */
  readonly tenantId?: string
  readonly partyType: PartyType
  readonly partyName: string
  /** 编辑目标；新增/补录时为 null。 */
  readonly account?: PartyAccount | null
  /** 旧文字联系人：补录开户时预填姓名，联系电话必须重新输入。 */
  readonly legacyContact?: PartyDetailLegacyContact | null
  /** 本单位已关联项目（建设/施工候选上限）。 */
  readonly partyProjects?: readonly PartyAccountDialogProject[]
  /** 联系人操作与项目候选来源；省略时走现有公司侧接口。 */
  readonly api?: PartyAccountOperations
  /** 成功回调：开户带一次性口令，编辑只回账号摘要。 */
  readonly onCompleted: (
    result:
      | { readonly type: "opened"; readonly account: PartyAccount; readonly temporaryPassword: string }
      | { readonly type: "saved"; readonly account: PartyAccount },
  ) => void
  readonly onClose: () => void
}

const ACCESS_OPTIONS = [
  { bit: 1, label: "首页" },
  { bit: 2, label: "资料归档" },
  { bit: 4, label: "事件提醒" },
] as const

const TITLES: Record<PartyAccountDialogMode, string> = {
  create: "新增联系人",
  edit: "编辑联系人",
  backfill: "补录开户",
}

function errorMessage(error: { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

function bitsFromAccess(value: number | null | undefined): number {
  return value === null || value === undefined ? 0 : value
}

/** 施工固定只首页且不展示访问位；主管/建设按三个位显式提交。 */
function hasAccessField(partyType: PartyType): boolean {
  return partyType !== "contractor"
}

/** 建设/施工只允许选单位已关联项目；主管可选当前公司全部项目。 */
function candidateProjects(
  partyType: PartyType,
  companyProjects: readonly CompanyProjectOption[],
  partyProjects: readonly PartyAccountDialogProject[],
): readonly CompanyProjectOption[] {
  if (partyType === "authority") {
    return companyProjects
  }
  const linked = new Set(partyProjects.map((project) => project.id))
  return companyProjects.filter((project) => linked.has(project.id))
}

export function PartyAccountDialog({
  open,
  mode,
  partyId,
  tenantId,
  partyType,
  partyName,
  account = null,
  legacyContact = null,
  partyProjects = [],
  api,
  onCompleted,
  onClose,
}: PartyAccountDialogProps) {
  const formId = useId()
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const [accessBits, setAccessBits] = useState(1)
  const [accessTouched, setAccessTouched] = useState(false)
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([])
  const [projectsTouched, setProjectsTouched] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | undefined>()
  /** 每次打开弹窗都重新取当前公司全量项目，不使用会话快照。 */
  const [companyProjects, setCompanyProjects] = useState<readonly CompanyProjectOption[]>([])
  const [projectsState, setProjectsState] = useState<"loading" | "ready" | "error">("loading")
  const [projectsError, setProjectsError] = useState<string | undefined>()
  const projectsRequestRef = useRef(0)

  const loadProjects = useCallback(async () => {
    const requestId = projectsRequestRef.current + 1
    projectsRequestRef.current = requestId
    setCompanyProjects([])
    setProjectsState("loading")
    setProjectsError(undefined)
    const result =
      api !== undefined ? await api.listProjectOptions(tenantId) : await listAllCompanyProjectOptions()
    if (projectsRequestRef.current !== requestId) return
    if (!result.ok) {
      setProjectsState("error")
      setProjectsError(errorMessage(result.error))
      return
    }
    setCompanyProjects(result.data)
    setProjectsState("ready")
  }, [api, tenantId])

  useEffect(() => {
    if (!open) return
    void loadProjects()
    return () => {
      projectsRequestRef.current += 1
    }
  }, [loadProjects, open])

  const initialName = mode === "edit" ? account?.name : mode === "backfill" ? legacyContact?.name : ""
  const { requestClose, discardDialog } = useFormDismiss({
    open,
    dirty: name !== (initialName ?? "") || phone !== "" || accessTouched || projectsTouched,
    busy: pending,
    onClose,
  })
  const showAccess = hasAccessField(partyType)
  const candidates = candidateProjects(partyType, companyProjects, partyProjects)

  useEffect(() => {
    if (!open) return
    setName(initialName ?? "")
    setPhone("")
    setAccessBits(mode === "edit" ? bitsFromAccess(account?.partyAccess) : 1)
    setAccessTouched(false)
    setSelectedProjectIds(
      mode === "edit" && account !== null ? [...account.projectIds] : [],
    )
    setProjectsTouched(false)
    setPending(false)
    setError(undefined)
  }, [account, initialName, mode, open])

  const toggleAccess = (bit: number, checked: boolean) => {
    setAccessTouched(true)
    setAccessBits((previous) => (checked ? previous | bit : previous & ~bit))
  }

  const toggleProject = (projectId: string, checked: boolean) => {
    setProjectsTouched(true)
    setSelectedProjectIds((previous) =>
      checked
        ? [...previous.filter((id) => id !== projectId), projectId]
        : previous.filter((id) => id !== projectId),
    )
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending) return
    if (projectsState !== "ready") {
      setError("当前公司项目尚未加载完成，请稍后重试")
      return
    }

    const trimmedName = name.trim()
    if (trimmedName.length === 0) {
      setError("请输入姓名")
      return
    }
    if (trimmedName.length > 50) {
      setError("姓名不能超过50个字符")
      return
    }

    const trimmedPhone = phone.trim()
    if (mode === "edit") {
      if (trimmedPhone.length > 0) {
        const phoneError = validateAccountPhone(trimmedPhone)
        if (phoneError !== undefined) {
          setError(phoneError)
          return
        }
      }
    } else {
      if (trimmedPhone.length === 0) {
        setError("请输入联系电话")
        return
      }
      const phoneError = validateAccountPhone(trimmedPhone)
      if (phoneError !== undefined) {
        setError(phoneError)
        return
      }
    }

    setPending(true)
    setError(undefined)

    if (mode === "edit") {
      const accountId = account?.memberId
      if (accountId === undefined) {
        setPending(false)
        setError("联系人不存在，请刷新后重试")
        return
      }
      // 只提交用户实际改过的字段：姓名初值是打开弹窗时的快照，无条件带上会把别处
      // 刚保存的姓名写回旧值；电话非空、项目/访问位动过才带。
      const patch: PartyContactPayload = {
        ...(trimmedName !== (account?.name ?? "") ? { name: trimmedName } : {}),
        ...(trimmedPhone.length > 0 ? { phone: trimmedPhone } : {}),
        ...(projectsTouched ? { projectIds: selectedProjectIds } : {}),
        ...(showAccess && accessTouched ? { partyAccess: accessBits } : {}),
      }
      if (Object.keys(patch).length === 0) {
        // 无任何改动：不为满足非空 PATCH 校验补字段，直接关闭且不回调完成。
        setPending(false)
        onClose()
        return
      }
      const result =
        api !== undefined
          ? await api.updateContact(partyId, partyType, accountId, patch, tenantId)
          : await updatePartyContact(partyId, partyType, accountId, patch)
      setPending(false)
      if (!result.ok) {
        setError(errorMessage(result.error))
        return
      }
      onCompleted({ type: "saved", account: result.data.account })
      onClose()
      return
    }

    const body: PartyContactPayload & { name: string; phone: string } = {
      name: trimmedName,
      phone: trimmedPhone,
      projectIds: selectedProjectIds,
      ...(showAccess ? { partyAccess: accessBits } : {}),
    }
    const result =
      api !== undefined
        ? await api.openContact(partyId, partyType, body, tenantId)
        : await openPartyContact(partyId, partyType, body)
    setPending(false)
    if (!result.ok) {
      setError(errorMessage(result.error))
      return
    }
    onCompleted({
      type: "opened",
      account: result.data.account,
      temporaryPassword: result.data.temporaryPassword,
    })
    onClose()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose()
      }}
    >
      <DialogContent kind="form">
        <DialogHeader>
          <DialogTitle>{TITLES[mode]}</DialogTitle>
          <DialogDescription>
            {`「${partyName}」的联系人账号。联系电话即登录号；临时口令只在开通当次显示一次。`}
          </DialogDescription>
        </DialogHeader>

        <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)} noValidate>
          {error !== undefined ? (
            <p role="alert" className="ly-footnote text-destructive">
              {error}
            </p>
          ) : null}

          <Grid min={218} className="cspms-form-section cspms-field-grid">
            <div className="space-y-1">
              <Label data-required htmlFor={`${formId}-name`}>姓名</Label>
              <Input
                id={`${formId}-name`}
                value={name}
                maxLength={50}
                disabled={pending}
                onChange={(event) => {
                  setName(event.target.value)
                  setError(undefined)
                }}
              />
            </div>

            <div className="space-y-1">
              <Label data-required={mode !== "edit" || undefined} htmlFor={`${formId}-phone`}>
                {mode === "edit" ? "联系电话（留空则不修改）" : "联系电话"}
              </Label>
              <Input
                id={`${formId}-phone`}
                value={phone}
                inputMode="tel"
                autoComplete="off"
                placeholder={
                  mode === "edit" ? (account?.phoneMasked ?? "脱敏号码不回填") : "如：19900001234"
                }
                disabled={pending}
                onChange={(event) => {
                  setPhone(event.target.value)
                  setError(undefined)
                }}
              />
            </div>
          </Grid>

          {showAccess ? (
            <fieldset className="cspms-form-section space-y-2">
              <legend className="ly-body font-medium text-foreground">访问权限</legend>
              <div className="flex flex-wrap gap-4">
                {ACCESS_OPTIONS.map((option) => (
                  <label key={option.bit} className="flex items-center gap-2 ly-body">
                    <Checkbox
                      aria-label={option.label}
                      checked={(accessBits & option.bit) !== 0}
                      disabled={pending}
                      onCheckedChange={(checked) => toggleAccess(option.bit, checked === true)}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}

          <fieldset className="cspms-form-section space-y-2">
            <legend className="ly-body font-medium text-foreground">项目</legend>
            <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-input p-2">
              {projectsState === "loading" ? (
                <p className="ly-footnote text-muted-foreground">正在加载当前公司项目…</p>
              ) : projectsState === "error" ? (
                <div role="alert" className="space-y-2 ly-footnote text-destructive">
                  <p>{projectsError ?? "当前公司项目加载失败，请稍后重试。"}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void loadProjects()}
                  >
                    重试
                  </Button>
                </div>
              ) : candidates.length === 0 ? (
                <p className="ly-footnote text-muted-foreground">当前没有可选项目。</p>
              ) : (
                candidates.map((project) => (
                  <label key={project.id} className="flex items-center gap-2 ly-body">
                    <Checkbox
                      aria-label={`项目 ${formatCompanyProjectOption(project)}`}
                      checked={selectedProjectIds.includes(project.id)}
                      disabled={pending}
                      onCheckedChange={(checked) => toggleProject(project.id, checked === true)}
                    />
                    <span>{formatCompanyProjectOption(project)}</span>
                  </label>
                ))
              )}
            </div>
            <p className="ly-footnote text-muted-foreground">可不选项目；未选时账号登录后没有项目菜单。</p>
          </fieldset>

        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={requestClose}>
            取消
          </Button>
          <Button form={formId} loading={pending} type="submit" disabled={pending || projectsState !== "ready"}>
            保存
          </Button>
        </DialogFooter>
        {discardDialog}
      </DialogContent>
    </Dialog>
  )
}