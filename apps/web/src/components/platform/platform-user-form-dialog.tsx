import { useEffect, useMemo, useRef, useState } from "react"
import { RefreshCw } from "lucide-react"

import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"

import {
  PLATFORM_USER_TENANT_PAGE_SIZE,
  type PlatformUserCreateResult,
  type PlatformUserDetail,
  type PlatformUserRoleCode,
  type PlatformUserTenantCandidate,
  type PlatformUsersApi,
} from "./platform-users-api"

/** 与后端创建/编辑同一口径：去首尾空白后 3–20 位，且不得含任何空白。 */
export function validatePlatformUserPhone(phone: string): string | null {
  const trimmed = phone.trim()
  if (trimmed.length === 0) return "请填写登录手机号"
  if (/\s/u.test(trimmed)) return "手机号不能包含空格"
  if (trimmed.length < 3 || trimmed.length > 20) return "手机号长度需在 3–20 位"
  return null
}

export function validatePlatformUserIdCard(idCardLast6: string): string | null {
  const trimmed = idCardLast6.trim()
  if (trimmed.length === 0) return null
  if (!/^[0-9]{6}$/u.test(trimmed)) return "身份证后 6 位须为 6 位数字"
  return null
}

export const PLATFORM_USER_NAME_REQUIRED_MESSAGE = "用户添加失败,真实姓名未输入！"

const CREATE_FIELDS: FormDialogField[] = [
  {
    id: "phone",
    groupId: "user",
    label: "登录手机号",
    required: true,
    placeholder: "例如 13900000000",
  },
  {
    id: "name",
    groupId: "user",
    label: "真实姓名",
    required: true,
    requiredMessage: PLATFORM_USER_NAME_REQUIRED_MESSAGE,
  },
  { id: "idCardLast6", groupId: "user", label: "身份证后 6 位（选填）", placeholder: "6 位数字" },
]

const EDIT_FIELDS_BASE: FormDialogField[] = [
  {
    id: "name",
    groupId: "user",
    label: "真实姓名",
    required: true,
    requiredMessage: PLATFORM_USER_NAME_REQUIRED_MESSAGE,
  },
  { id: "phone", groupId: "user", label: "登录手机号" },
  { id: "idCardLast6", groupId: "user", label: "身份证后 6 位" },
]

const CREATE_GROUPS: FormDialogGroup[] = [{ id: "user", title: "用户信息" }]
const EDIT_GROUPS: FormDialogGroup[] = [{ id: "user", title: "用户信息" }]

const EMPTY_VALUES: FormDialogValues = {
  phone: "",
  name: "",
  idCardLast6: "",
}

export const PLATFORM_USER_ROLE_OPTIONS: readonly {
  value: PlatformUserRoleCode
  label: string
}[] = [
  { value: "company_special", label: "特殊用户" },
  { value: "company_user", label: "普通用户" },
  { value: "company_readonly", label: "只读用户" },
]

function roleOptionLabel(roleCode: string): string {
  return PLATFORM_USER_ROLE_OPTIONS.find((option) => option.value === roleCode)?.label ?? roleCode
}

const EDITABLE_FIELD_LABELS = {
  name: "姓名",
  phone: "手机号",
  idCardLast6: "身份证后 6 位",
  roleCode: "角色",
  active: "启用状态",
} as const

type EditableField = keyof typeof EDITABLE_FIELD_LABELS

export function isPlatformUserRoleCode(value: string): value is PlatformUserRoleCode {
  return PLATFORM_USER_ROLE_OPTIONS.some((option) => option.value === value)
}

function errorCodeOf(error: { message: string }): string | undefined {
  if ("code" in error && typeof error.code === "string") return error.code
  return undefined
}

function createErrorMessage(error: { message: string; code?: unknown }): string {
  return errorCodeOf(error) === "MEMBER_PHONE_EXISTS" ? "手机号已存在" : error.message
}

/** 新建弹窗校验：姓名缺失走 PC-48 B4 文案；公司必须显式选择。 */
export function validatePlatformUserCreateForm(
  values: FormDialogValues,
  tenantId: string | null,
): string | null {
  const name = values.name?.trim() ?? ""
  if (name.length === 0) return PLATFORM_USER_NAME_REQUIRED_MESSAGE
  const phoneError = validatePlatformUserPhone(values.phone ?? "")
  if (phoneError !== null) return phoneError
  const idCardError = validatePlatformUserIdCard(values.idCardLast6 ?? "")
  if (idCardError !== null) return idCardError
  if (tenantId === null) return "请选择所属公司"
  return null
}

export interface PlatformUserEditChanges {
  readonly name: string | undefined
  readonly phone: string | undefined
  readonly idCardLast6: string | null | undefined
  readonly roleCode: PlatformUserRoleCode | undefined
  readonly active: boolean | undefined
  readonly globalProfileChanged: boolean
}

/**
 * 只提交真正变化的字段；手机号留空表示不改，尾号与详情相同表示不改，
 * 尾号被清空才提交 `null`。
 */
export function computePlatformUserEditChanges(
  values: FormDialogValues,
  detail: PlatformUserDetail,
  roleCode: string,
  active: boolean,
): PlatformUserEditChanges {
  const name = values.name?.trim() ?? ""
  const phone = values.phone?.trim() ?? ""
  const idCardLast6 = values.idCardLast6?.trim() ?? ""
  const originalIdCard = detail.idCardLast6 ?? ""
  const detailActive = detail.status === "active"

  const nameChanged = name !== detail.name
  const phoneChanged = phone.length > 0
  const idCardChanged = idCardLast6 !== originalIdCard
  const roleChanged = roleCode !== detail.roleCode
  const activeChanged = active !== detailActive

  return {
    name: nameChanged ? name : undefined,
    phone: phoneChanged ? phone : undefined,
    idCardLast6: idCardChanged ? (idCardLast6.length === 0 ? null : idCardLast6) : undefined,
    roleCode:
      roleChanged && isPlatformUserRoleCode(roleCode) ? roleCode : undefined,
    active: activeChanged ? active : undefined,
    globalProfileChanged: nameChanged || phoneChanged || idCardChanged,
  }
}

export function validatePlatformUserEditForm(
  values: FormDialogValues,
  detail: PlatformUserDetail,
  roleCode: string,
  active: boolean,
  acknowledgeGlobalEffect: boolean,
): string | null {
  const name = values.name?.trim() ?? ""
  if (name.length === 0) return PLATFORM_USER_NAME_REQUIRED_MESSAGE
  const phone = values.phone?.trim() ?? ""
  if (phone.length > 0) {
    if (phone.includes("*")) return "请填写新手机号，不要提交掩码"
    const phoneError = validatePlatformUserPhone(phone)
    if (phoneError !== null) return phoneError
  }
  const idCardError = validatePlatformUserIdCard(values.idCardLast6 ?? "")
  if (idCardError !== null) return idCardError

  const changes = computePlatformUserEditChanges(values, detail, roleCode, active)
  if (
    changes.globalProfileChanged &&
    detail.companyCount > 1 &&
    !acknowledgeGlobalEffect
  ) {
    return "该用户属于多个公司，修改全局资料需确认后重试"
  }
  return null
}

interface TenantCandidatePickerProps {
  candidates: readonly PlatformUserTenantCandidate[]
  selectedTenantId: string | null
  search: string
  loading: boolean
  error: string | undefined
  hasMore: boolean
  onSearchChange: (value: string) => void
  onSelect: (tenant: PlatformUserTenantCandidate) => void
  onLoadMore: () => void
}

function TenantCandidatePicker({
  candidates,
  selectedTenantId,
  search,
  loading,
  error,
  hasMore,
  onSearchChange,
  onSelect,
  onLoadMore,
}: TenantCandidatePickerProps) {
  const keyword = search.trim()
  const activeCandidates = candidates.filter((tenant) => tenant.isActive)
  const visible =
    keyword.length === 0
      ? activeCandidates
      : activeCandidates.filter((tenant) => tenant.name.includes(keyword))
  const selected = activeCandidates.find((tenant) => tenant.id === selectedTenantId) ?? null

  return (
    <div className="space-y-2" data-slot="platform-user-tenant-picker">
      <Label htmlFor="platform-user-tenant-search">
        所属公司
        <span className="text-destructive" aria-hidden="true">
          {" "}
          *
        </span>
      </Label>
      <p className="text-xs text-muted-foreground">
        {selected === null ? "尚未选择公司，请搜索或从下方列表选择。" : `已选：${selected.name}`}
      </p>
      <Input
        id="platform-user-tenant-search"
        aria-label="搜索公司"
        placeholder="搜索公司名称"
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
      />
      <div className="max-h-44 overflow-y-auto rounded-xl ring-1 ring-foreground/10">
        {visible.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">
            {loading ? "正在加载公司…" : "当前已加载的公司里没有匹配项，可继续加载更多。"}
          </p>
        ) : (
          <ul className="divide-y divide-border" aria-label="启用公司列表">
            {visible.map((tenant) => {
              const active = tenant.id === selectedTenantId
              return (
                <li key={tenant.id}>
                  <Button
                    type="button"
                    variant={active ? "outline" : "ghost"}
                    className="h-9 w-full justify-start rounded-none px-3 text-left"
                    aria-pressed={active}
                    onClick={() => onSelect(tenant)}
                  >
                    {tenant.name}
                    {active ? <span className="ml-auto text-xs">已选择</span> : null}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!hasMore || loading}
          onClick={onLoadMore}
        >
          {loading ? "加载中…" : "加载更多"}
        </Button>
        <span className="text-xs text-muted-foreground">
          只显示启用公司，可翻页加载全部。
        </span>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export interface PlatformUserCreateDialogProps {
  open: boolean
  api: PlatformUsersApi
  onClose: () => void
  onCreated: (result: PlatformUserCreateResult) => void
}

/** F-91-7 添加用户：提交成功后由页面一次性展示临时口令，弹窗本身不保存口令。 */
export function PlatformUserCreateDialog({
  open,
  api,
  onClose,
  onCreated,
}: PlatformUserCreateDialogProps) {
  const [values, setValues] = useState<FormDialogValues>(EMPTY_VALUES)
  const [roleCode, setRoleCode] = useState<PlatformUserRoleCode>("company_user")
  const [active, setActive] = useState(true)
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(null)
  const [tenantSearch, setTenantSearch] = useState("")
  const [candidates, setCandidates] = useState<PlatformUserTenantCandidate[]>([])
  const [tenantPage, setTenantPage] = useState(0)
  const [tenantHasMore, setTenantHasMore] = useState(false)
  const [tenantLoading, setTenantLoading] = useState(false)
  const [tenantError, setTenantError] = useState<string | undefined>(undefined)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const submitRef = useRef(false)
  const tenantRequestRef = useRef(0)

  const loadTenantPage = async (targetPage: number, append: boolean) => {
    const requestId = tenantRequestRef.current + 1
    tenantRequestRef.current = requestId
    setTenantLoading(true)
    setTenantError(undefined)
    try {
      const result = await api.listTenantCandidates({
        page: targetPage,
        pageSize: PLATFORM_USER_TENANT_PAGE_SIZE,
      })
      if (tenantRequestRef.current !== requestId) return
      if (!result.ok) {
        setTenantError(result.error.message || "公司列表加载失败")
        return
      }
      setCandidates((previous) => (append ? [...previous, ...result.data.items] : result.data.items))
      setTenantPage(result.data.page)
      setTenantHasMore(
        result.data.page * result.data.pageSize < result.data.total,
      )
    } catch (caught) {
      if (tenantRequestRef.current !== requestId) return
      setTenantError(caught instanceof Error ? caught.message : "公司列表加载失败")
    } finally {
      if (tenantRequestRef.current === requestId) setTenantLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setValues(EMPTY_VALUES)
    setRoleCode("company_user")
    setActive(true)
    setSelectedTenantId(null)
    setTenantSearch("")
    setCandidates([])
    setTenantPage(0)
    setTenantHasMore(false)
    setDirty(false)
    setError(undefined)
    setSubmitting(false)
    submitRef.current = false
    void loadTenantPage(1, false)
    // 只在打开时重新拉第一页；api 由页面 memo 化。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, api])

  useEffect(() => {
    if (!open) {
      tenantRequestRef.current += 1
      setCandidates([])
      setValues(EMPTY_VALUES)
      setDirty(false)
      setError(undefined)
    }
  }, [open])

  const fieldValues = useMemo(() => values, [values])

  const submit = async (nextValues: FormDialogValues) => {
    if (submitRef.current) return false
    setError(undefined)
    const validation = validatePlatformUserCreateForm(nextValues, selectedTenantId)
    if (validation !== null) {
      setError(validation)
      return false
    }
    if (selectedTenantId === null) return false

    submitRef.current = true
    setSubmitting(true)
    try {
      const idCardLast6 = nextValues.idCardLast6?.trim() ?? ""
      const result = await api.create({
        tenantId: selectedTenantId,
        phone: nextValues.phone?.trim() ?? "",
        name: nextValues.name?.trim() ?? "",
        roleCode,
        idCardLast6: idCardLast6.length === 0 ? null : idCardLast6,
        active,
      })
      if (!result.ok) {
        setError(createErrorMessage(result.error))
        return false
      }
      onCreated(result.data)
      return true
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "用户添加失败，请稍后重试")
      return false
    } finally {
      submitRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title="添加用户"
      description="用户将加入所选公司，并使用系统生成的一次性临时口令首次登录；首次登录须先修改密码。"
      groups={CREATE_GROUPS}
      fields={CREATE_FIELDS}
      values={fieldValues}
      dirty={dirty}
      preventDismiss={submitting}
      disableSubmit={submitting}
      hideDraftAction
      saveLabel="保存"
      cancelLabel="取消"
      onCancel={onClose}
      onDraft={() => undefined}
      onFieldChange={(fieldId, value) => {
        setValues((previous) => ({ ...previous, [fieldId]: value }))
        setDirty(true)
        setError(undefined)
      }}
      onSave={submit}
    >
      <div className="space-y-4">
        <TenantCandidatePicker
          candidates={candidates}
          selectedTenantId={selectedTenantId}
          search={tenantSearch}
          loading={tenantLoading}
          error={tenantError}
          hasMore={tenantHasMore}
          onSearchChange={setTenantSearch}
          onSelect={(tenant) => {
            setSelectedTenantId(tenant.id)
            setDirty(true)
            setError(undefined)
          }}
          onLoadMore={() => {
            if (tenantLoading) return
            void loadTenantPage(tenantPage + 1, true)
          }}
        />

        <div className="space-y-2">
          <Label id="platform-user-create-role-label">角色</Label>
          <RadioGroup
            aria-labelledby="platform-user-create-role-label"
            className="flex flex-wrap gap-4"
            value={roleCode}
            onValueChange={(next) => {
              if (next === null || !isPlatformUserRoleCode(next)) return
              setRoleCode(next)
              setDirty(true)
            }}
          >
            {PLATFORM_USER_ROLE_OPTIONS.map((option) => (
              <div key={option.value} className="flex items-center gap-2">
                <RadioGroupItem
                  id={`platform-user-create-role-${option.value}`}
                  value={option.value}
                />
                <Label htmlFor={`platform-user-create-role-${option.value}`} className="font-normal">
                  {option.label}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </div>

        <div className="space-y-2">
          <Label id="platform-user-create-active-label">启用状态</Label>
          <RadioGroup
            aria-labelledby="platform-user-create-active-label"
            className="flex flex-wrap gap-4"
            value={active ? "active" : "inactive"}
            onValueChange={(next) => {
              if (next === null) return
              setActive(next === "active")
              setDirty(true)
            }}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem id="platform-user-create-active" value="active" />
              <Label htmlFor="platform-user-create-active" className="font-normal">
                启用
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="platform-user-create-inactive" value="inactive" />
              <Label htmlFor="platform-user-create-inactive" className="font-normal">
                停用
              </Label>
            </div>
          </RadioGroup>
        </div>

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </FormDialog>
  )
}

export interface PlatformUserEditDialogProps {
  open: boolean
  memberId: string | null
  api: PlatformUsersApi
  onClose: () => void
  onSaved: (detail: PlatformUserDetail) => void
}

/**
 * F-91-7 编辑用户：打开先读最新详情；手机号留空不改，尾号可「不改/清空/改为」；
 * 多公司用户改全局资料须显式确认；409 后提供「刷新数据」；全局停用账号需先确认启用。
 */
export function PlatformUserEditDialog({
  open,
  memberId,
  api,
  onClose,
  onSaved,
}: PlatformUserEditDialogProps) {
  const [detail, setDetail] = useState<PlatformUserDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [values, setValues] = useState<FormDialogValues>(EMPTY_VALUES)
  const [roleCode, setRoleCode] = useState<PlatformUserRoleCode>("company_user")
  const [active, setActive] = useState(true)
  const [acknowledgeGlobalEffect, setAcknowledgeGlobalEffect] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [conflict, setConflict] = useState(false)
  const [globalDisabled, setGlobalDisabled] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [activating, setActivating] = useState(false)
  const submitRef = useRef(false)
  const requestRef = useRef(0)

  /**
   * 以最新详情为基线。`keepValues` 为 true 时按字段判断操作者是否真的改过：
   * 改过的字段保留表单值，未改字段从最新详情回填；手机号留空仍表示不改。
   * 返回本地与服务器同时改过的字段标签。
   */
  const applyDetail = (next: PlatformUserDetail, keepValues: boolean): string[] => {
    if (!keepValues || detail === null) {
      const nextRole = isPlatformUserRoleCode(next.roleCode) ? next.roleCode : "company_user"
      setDetail(next)
      setRoleCode(nextRole)
      setActive(next.status === "active")
      setValues({
        name: next.name,
        phone: "",
        idCardLast6: next.idCardLast6 ?? "",
      })
      return []
    }

    const previous = detail
    const currentName = values.name?.trim() ?? ""
    const currentPhone = values.phone?.trim() ?? ""
    const currentIdCard = values.idCardLast6?.trim() ?? ""
    const previousIdCard = (previous.idCardLast6 ?? "").trim()
    const previousActive = previous.status === "active"
    const nextActive = next.status === "active"

    const localChanged: Record<EditableField, boolean> = {
      name: currentName !== previous.name,
      // 「留空不改」：只有输入了新号码才算改过。
      phone: currentPhone.length > 0,
      idCardLast6: currentIdCard !== previousIdCard,
      roleCode: roleCode !== previous.roleCode,
      active: active !== previousActive,
    }
    const serverChanged: Record<EditableField, boolean> = {
      name: next.name !== previous.name,
      phone: next.phoneMasked !== previous.phoneMasked,
      idCardLast6: (next.idCardLast6 ?? "").trim() !== previousIdCard,
      roleCode: next.roleCode !== previous.roleCode,
      active: nextActive !== previousActive,
    }

    const conflictLabels: string[] = []
    for (const field of Object.keys(EDITABLE_FIELD_LABELS) as EditableField[]) {
      if (localChanged[field] && serverChanged[field]) {
        conflictLabels.push(EDITABLE_FIELD_LABELS[field])
      }
    }

    setDetail(next)
    setValues({
      name: localChanged.name ? (values.name ?? "") : next.name,
      // 没输入新号码时保持空（留空=不改），输入过则保留操作者的值。
      phone: localChanged.phone ? (values.phone ?? "") : "",
      idCardLast6: localChanged.idCardLast6
        ? (values.idCardLast6 ?? "")
        : (next.idCardLast6 ?? ""),
    })
    setRoleCode(
      localChanged.roleCode
        ? roleCode
        : isPlatformUserRoleCode(next.roleCode)
          ? next.roleCode
          : "company_user",
    )
    setActive(localChanged.active ? active : nextActive)
    setDirty(
      (Object.keys(localChanged) as EditableField[]).some((field) => localChanged[field]),
    )
    return conflictLabels
  }

  const loadDetail = async (keepValues: boolean) => {
    if (memberId === null) return
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setLoading(true)
    setLoadError(undefined)
    try {
      const result = await api.detail(memberId)
      if (requestRef.current !== requestId) return
      if (!result.ok) {
        setLoadError(result.error.message || "用户详情加载失败")
        return
      }
      applyDetail(result.data, keepValues)
    } catch (caught) {
      if (requestRef.current !== requestId) return
      setLoadError(caught instanceof Error ? caught.message : "用户详情加载失败")
    } finally {
      if (requestRef.current === requestId) setLoading(false)
    }
  }

  useEffect(() => {
    if (!open || memberId === null) return
    setDetail(null)
    setValues(EMPTY_VALUES)
    setDirty(false)
    setError(undefined)
    setNotice(undefined)
    setConflict(false)
    setGlobalDisabled(false)
    setAcknowledgeGlobalEffect(false)
    setSubmitting(false)
    submitRef.current = false
    void loadDetail(false)
    // 打开或切换目标时重新读详情。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, memberId, api])

  useEffect(() => {
    if (!open) {
      requestRef.current += 1
      setDetail(null)
      setValues(EMPTY_VALUES)
      setError(undefined)
      setNotice(undefined)
      setConflict(false)
      setGlobalDisabled(false)
    }
  }, [open])

  const changes =
    detail === null
      ? null
      : computePlatformUserEditChanges(values, detail, roleCode, active)
  const hasChanges =
    changes !== null &&
    (changes.name !== undefined ||
      changes.phone !== undefined ||
      changes.idCardLast6 !== undefined ||
      changes.roleCode !== undefined ||
      changes.active !== undefined)

  const submit = async (nextValues: FormDialogValues) => {
    if (submitRef.current || detail === null || memberId === null) return false
    setError(undefined)
    setNotice(undefined)
    const validation = validatePlatformUserEditForm(
      nextValues,
      detail,
      roleCode,
      active,
      acknowledgeGlobalEffect,
    )
    if (validation !== null) {
      setError(validation)
      return false
    }
    const nextChanges = computePlatformUserEditChanges(nextValues, detail, roleCode, active)
    if (
      nextChanges.name === undefined &&
      nextChanges.phone === undefined &&
      nextChanges.idCardLast6 === undefined &&
      nextChanges.roleCode === undefined &&
      nextChanges.active === undefined
    ) {
      setError("没有需要保存的修改")
      return false
    }

    submitRef.current = true
    setSubmitting(true)
    try {
      const result = await api.update(memberId, {
        ...(nextChanges.name === undefined ? {} : { name: nextChanges.name }),
        ...(nextChanges.phone === undefined ? {} : { phone: nextChanges.phone }),
        ...(nextChanges.idCardLast6 === undefined
          ? {}
          : { idCardLast6: nextChanges.idCardLast6 }),
        ...(nextChanges.roleCode === undefined ? {} : { roleCode: nextChanges.roleCode }),
        ...(nextChanges.active === undefined ? {} : { active: nextChanges.active }),
        ...(nextChanges.globalProfileChanged && detail.companyCount > 1
          ? { acknowledgeGlobalEffect: true }
          : {}),
        updatedAt: detail.updatedAt,
        rowSnapshot: { roleCode: detail.roleCode, active: detail.status === "active" },
      })
      if (!result.ok) {
        const code = errorCodeOf(result.error)
        if (code === "MEMBER_UPDATE_CONFLICT" && result.error.message === "请刷新") {
          setConflict(true)
          setGlobalDisabled(false)
          setError("资料已被其他操作修改，请刷新数据后重试")
        } else if (code === "MEMBER_UPDATE_CONFLICT") {
          setError(result.error.message)
        } else if (code === "MEMBER_PHONE_EXISTS") {
          setError("手机号已存在")
        } else if (code === "ACCOUNT_DISABLED") {
          setGlobalDisabled(true)
          setConflict(false)
          setError("该账号已被全局停用，确需启用请确认")
        } else {
          setError(result.error.message || "保存失败，请稍后重试")
        }
        return false
      }
      onSaved(result.data)
      return true
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败，请稍后重试")
      return false
    } finally {
      submitRef.current = false
      setSubmitting(false)
    }
  }

  const refreshDetail = async () => {
    if (memberId === null || refreshing) return
    setRefreshing(true)
    try {
      const result = await api.detail(memberId)
      if (!result.ok) {
        setError(result.error.message || "用户详情加载失败")
        return
      }
      const conflictLabels = applyDetail(result.data, true)
      setConflict(false)
      setGlobalDisabled(false)
      if (conflictLabels.length > 0) {
        setError(`以下字段已被其他人修改，请确认后保存：${conflictLabels.join("、")}`)
      } else {
        setError(undefined)
      }
      setNotice("已刷新为最新资料，请确认后重新保存。")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "用户详情加载失败")
    } finally {
      setRefreshing(false)
    }
  }

  const confirmEnableAccount = async () => {
    if (memberId === null || activating) return
    setActivating(true)
    try {
      const result = await api.activate(memberId, { confirmEnableAccount: true })
      if (!result.ok) {
        setError(result.error.message || "启用账号失败")
        return
      }
      applyDetail(result.data, true)
      setGlobalDisabled(false)
      setConflict(false)
      setError(undefined)
      setNotice("账号已启用，请继续保存其他修改。")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "启用账号失败")
    } finally {
      setActivating(false)
    }
  }

  const fields = useMemo<FormDialogField[]>(() => {
    if (detail === null) return EDIT_FIELDS_BASE
    return EDIT_FIELDS_BASE.map((field) => {
      if (field.id === "phone") {
        return { ...field, placeholder: `留空表示不改（当前 ${detail.phoneMasked}）` }
      }
      if (field.id === "idCardLast6") {
        return {
          ...field,
          placeholder: detail.idCardLast6 === null ? "未填写" : "留空表示清空，输入 6 位数字表示改为",
        }
      }
      return field
    })
  }, [detail])

  const idCardValue = values.idCardLast6?.trim() ?? ""
  const showClearIdCard = (detail?.idCardLast6 ?? "") !== "" || idCardValue.length > 0

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title="编辑用户"
      description="姓名、手机号、身份证号影响该账号全部公司，角色只影响本公司。"
      groups={EDIT_GROUPS}
      fields={fields}
      values={values}
      dirty={dirty}
      preventDismiss={submitting}
      disableSubmit={submitting || loading || detail === null || !hasChanges}
      hideDraftAction
      saveLabel="保存"
      cancelLabel="取消"
      onCancel={onClose}
      onDraft={() => undefined}
      onFieldChange={(fieldId, value) => {
        setValues((previous) => ({ ...previous, [fieldId]: value }))
        setDirty(true)
        setError(undefined)
        setNotice(undefined)
      }}
      onSave={submit}
      renderField={(field, context) => {
        if (field.id !== "idCardLast6") return undefined
        return (
          <div className="flex items-center gap-2">
            <Input
              id={context.fieldId}
              value={values.idCardLast6 ?? ""}
              placeholder={field.placeholder}
              disabled={context.readOnly || loading}
              aria-invalid={context.invalid}
              onChange={(event) => {
                setValues((previous) => ({ ...previous, idCardLast6: event.target.value }))
                setDirty(true)
                setError(undefined)
              }}
            />
            {showClearIdCard ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setValues((previous) => ({ ...previous, idCardLast6: "" }))
                  setDirty(true)
                  setError(undefined)
                }}
              >
                清空尾号
              </Button>
            ) : null}
          </div>
        )
      }}
    >
      {loading ? <p className="text-xs text-muted-foreground">正在加载用户详情…</p> : null}
      {loadError !== undefined ? (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-destructive">
            {loadError}
          </p>
          <Button size="sm" variant="outline" onClick={() => void loadDetail(false)}>
            重新加载详情
          </Button>
        </div>
      ) : null}

      {detail !== null ? (
        <div className="space-y-4">
          <div className="space-y-1 text-sm">
            <p className="text-xs text-muted-foreground">所属公司</p>
            <p className="font-medium">{detail.tenantName}</p>
            <p className="text-xs text-muted-foreground">
              公司不可在编辑时更换；角色只作用于该公司。
            </p>
          </div>

          <div className="space-y-2">
            <Label id="platform-user-edit-role-label">角色（仅本公司）</Label>
            <RadioGroup
              aria-labelledby="platform-user-edit-role-label"
              className="flex flex-wrap gap-4"
              value={roleCode}
              onValueChange={(next) => {
                if (next === null || !isPlatformUserRoleCode(next)) return
                setRoleCode(next)
                setDirty(true)
                setError(undefined)
              }}
            >
              {PLATFORM_USER_ROLE_OPTIONS.map((option) => (
                <div key={option.value} className="flex items-center gap-2">
                  <RadioGroupItem
                    id={`platform-user-edit-role-${option.value}`}
                    value={option.value}
                  />
                  <Label
                    htmlFor={`platform-user-edit-role-${option.value}`}
                    className="font-normal"
                  >
                    {option.label}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            {detail.roleCode !== "" && !isPlatformUserRoleCode(detail.roleCode) ? (
              <p className="text-xs text-muted-foreground">
                当前角色为 {detail.roleName || roleOptionLabel(detail.roleCode)}，保存时请选择上方的三档角色。
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label id="platform-user-edit-active-label">启用状态</Label>
            <RadioGroup
              aria-labelledby="platform-user-edit-active-label"
              className="flex flex-wrap gap-4"
              value={active ? "active" : "inactive"}
              onValueChange={(next) => {
                if (next === null) return
                setActive(next === "active")
                setDirty(true)
                setError(undefined)
              }}
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem id="platform-user-edit-active" value="active" />
                <Label htmlFor="platform-user-edit-active" className="font-normal">
                  启用
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem id="platform-user-edit-inactive" value="inactive" />
                <Label htmlFor="platform-user-edit-inactive" className="font-normal">
                  停用
                </Label>
              </div>
            </RadioGroup>
          </div>

          {detail.companyCount > 1 ? (
            <div className="space-y-2 rounded-xl bg-muted/60 p-3">
              <p className="text-xs text-muted-foreground">
                该账号属于 {detail.companyCount} 家公司。姓名、手机号、身份证号属于全局资料，
                修改后该账号在全部公司都会受影响。
              </p>
              <div className="flex items-start gap-2">
                <Checkbox
                  id="platform-user-edit-ack-global"
                  aria-label="我知道资料将影响该账号的全部公司"
                  checked={acknowledgeGlobalEffect}
                  onCheckedChange={(value) => {
                    setAcknowledgeGlobalEffect(value === true)
                    setError(undefined)
                  }}
                />
                <Label htmlFor="platform-user-edit-ack-global" className="font-normal">
                  我知道资料将影响该账号的全部公司
                </Label>
              </div>
            </div>
          ) : null}

          {conflict ? (
            <div className="space-y-2 rounded-xl bg-muted/60 p-3">
              <Button
                size="sm"
                variant="outline"
                disabled={refreshing}
                onClick={() => void refreshDetail()}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {refreshing ? "刷新中…" : "刷新数据"}
              </Button>
            </div>
          ) : null}

          {globalDisabled ? (
            <div className="space-y-2 rounded-xl bg-muted/60 p-3">
              <Button
                size="sm"
                variant="outline"
                disabled={activating}
                onClick={() => void confirmEnableAccount()}
              >
                {activating ? "启用中…" : "确认启用账号"}
              </Button>
            </div>
          ) : null}

          {notice ? (
            <p role="status" className="text-xs text-muted-foreground">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </FormDialog>
  )
}