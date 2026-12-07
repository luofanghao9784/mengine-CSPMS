import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { Plus, Users } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { AuthorityRegionField } from "@/components/company/authority-region-field"
import { PartyAccountList } from "@/components/company/party-account-list"
import { OneTimePasswordDialog } from "@/components/platform/platform-user-action-dialogs"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { COMPANY_PARTY_MANAGE_PERMISSION } from "@/app/permission-codes"
import type { ApiError } from "@/lib/api/errors"
import { formatCompanyProjectOption, type CompanyProjectOption } from "@/lib/api/company-project-options"
import type {
  PartyDetail,
  PartyFirstContactPayload,
  PartyListItem,
  PartyType,
  PartyWritePayload,
} from "@/lib/api/parties"
import { validateAccountPhone } from "@/lib/login-validation"
import { createCompanyPartiesPageApi, type PartiesPageApi } from "./parties-page-api"

const PAGE_SIZE = 10

const TABS: ReadonlyArray<{ readonly value: PartyType; readonly label: string }> = [
  { value: "authority", label: "主管部门" },
  { value: "owner", label: "建设单位" },
  { value: "contractor", label: "施工单位" },
]

interface ProjectOption {
  readonly id: string
  readonly name: string
}

export interface PartiesPageTenantOption {
  readonly id: string
  readonly name: string
}

/**
 * 平台参建单位页配置：固定类型、所属公司候选与能力开关。
 * 仅主管部门省/市/区入口需要固定级别。
 */
export interface PartiesPagePlatformConfig {
  readonly fixedType: PartyType
  readonly fixedLevel?: 1 | 2 | 3
  readonly tenants: readonly PartiesPageTenantOption[]
  /** 平台管理员默认可管理；测试可显式关闭。 */
  readonly canManage?: boolean
  /** 平台单位资料编辑能力。 */
  readonly canEditParty?: boolean
  /** 平台联系人重置口令能力。 */
  readonly canResetContactPassword?: boolean
}

interface PartiesPageProps {
  /** 当前公司有效权限点；写操作按钮按 `company.party.manage` 显隐。 */
  readonly permissions: ReadonlySet<string>
  /** 可关联项目（当前公司可见项目）；仅保留给非表单用途，项目表单不再用它做候选或回退。 */
  readonly projects: readonly ProjectOption[]
  /** 数据源适配器；省略时走公司侧现有 `/company/*` 调用。 */
  readonly api?: PartiesPageApi
  /** 平台参建单位配置；省略时为公司侧参建单位页。 */
  readonly platform?: PartiesPagePlatformConfig
}

function isPartyType(value: string): value is PartyType {
  return value === "authority" || value === "owner" || value === "contractor"
}

function errorMessage(error: ApiError | { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

function textOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ""
  return trimmed.length === 0 ? null : trimmed
}

function buildFields(tab: PartyType, platformMode: boolean, isEditing: boolean): FormDialogField[] {
  const fields: FormDialogField[] = []
  if (platformMode) {
    fields.push({
      id: "tenant",
      groupId: "basic",
      label: "所属公司",
      type: isEditing ? "custom" : "select",
      required: !isEditing,
      requiredMessage: "请选择所属公司",
    })
  }
  fields.push({ id: "name", groupId: "basic", label: "单位名称", required: true })
  if (tab === "authority") {
    fields.push({
      id: "region",
      groupId: "basic",
      label: "地区",
      type: "custom",
    })
  }
  if (tab === "owner") {
    fields.push({
      id: "creditCode",
      groupId: "basic",
      label: "统一社会信用代码",
      required: true,
      placeholder: "18 位字母数字",
    })
  }
  fields.push({ id: "remark", groupId: "basic", label: "备注", type: "textarea" })
  return fields
}

function emptyValues(): FormDialogValues {
  return {
    name: "",
    region: "",
    creditCode: "",
    remark: "",
  }
}

function valuesFromRow(row: PartyListItem): FormDialogValues {
  return {
    name: row.name,
    region: row.region ?? "",
    creditCode: row.creditCode ?? "",
    remark: row.remark ?? "",
  }
}

/**
 * 单位资料载荷：旧文字联系人（contactName/contactPhone）不再由页面录入或提交，
 * 联系人开户统一走首联系人区块或联系人账号列表。
 */
function buildWritePayload(
  tab: PartyType,
  values: FormDialogValues,
  projectIds: readonly string[],
  isActive: boolean | undefined,
  authorityRegionCodes: readonly string[] | null | undefined,
): Omit<PartyWritePayload, "type"> {
  const payload: Omit<PartyWritePayload, "type"> = {
    name: values.name?.trim() ?? "",
    remark: textOrNull(values.remark),
    ...(isActive === undefined ? {} : { isActive }),
  }
  if (tab === "authority") {
    // 行业主管部门：旧 region 文本只读保留，只有用户动过级联才携带 regionCodes。
    return authorityRegionCodes === undefined
      ? payload
      : { ...payload, regionCodes: authorityRegionCodes }
  }
  const withRegion = { ...payload, region: textOrNull(values.region) }
  if (tab === "owner") {
    return { ...withRegion, creditCode: textOrNull(values.creditCode), projectIds }
  }
  return { ...withRegion, projectIds }
}

/** 平台编辑只提交相对打开时详情的变更，避免覆盖其他会话已保存的资料。 */
function buildPlatformEditPayload(
  snapshot: PartyListItem,
  values: FormDialogValues,
  projectIds: readonly string[],
  authorityRegionCodes: readonly string[] | null | undefined,
): Partial<PartyWritePayload> {
  const initialValues = valuesFromRow(snapshot)
  const name = values.name?.trim() ?? ""
  const remark = textOrNull(values.remark)
  const payload = {
    ...(name !== snapshot.name.trim() ? { name } : {}),
    ...(remark !== textOrNull(initialValues.remark) ? { remark } : {}),
  }
  if (snapshot.type === "authority") {
    if (authorityRegionCodes === undefined) return payload
    const initialCodes = snapshot.regionCodes ?? []
    const nextCodes = authorityRegionCodes ?? []
    const regionChanged = nextCodes.length !== initialCodes.length ||
      nextCodes.some((code, index) => code !== initialCodes[index])
    return regionChanged ? { ...payload, regionCodes: authorityRegionCodes } : payload
  }

  const region = textOrNull(values.region)
  const creditCode = textOrNull(values.creditCode)
  const initialProjects = new Set(snapshot.projectIds)
  const selectedProjects = new Set(projectIds)
  const projectsChanged = selectedProjects.size !== initialProjects.size ||
    projectIds.some((id) => !initialProjects.has(id))
  return {
    ...payload,
    ...(region !== textOrNull(initialValues.region) ? { region } : {}),
    ...(snapshot.type === "owner" && creditCode !== textOrNull(initialValues.creditCode) ? { creditCode } : {}),
    ...(projectsChanged ? { projectIds } : {}),
  }
}

function regionText(row: PartyListItem): string {
  if (row.regionPath !== null && row.regionPath.length > 0) {
    return row.regionPath.map((entry) => entry.name).join(" / ")
  }
  return row.region ?? "—"
}

function levelText(level: PartyListItem["level"]): string {
  if (level === 1) return "省级"
  if (level === 2) return "市级"
  if (level === 3) return "区级"
  return "—"
}

export function PartiesPage({ permissions, api: injectedApi, platform }: PartiesPageProps) {
  const platformMode = platform !== undefined
  const fixedType = platform?.fixedType
  const fixedLevel = platform?.fixedLevel
  const tenantOptions = useMemo(() => platform?.tenants ?? [], [platform?.tenants])
  const api = useMemo(() => injectedApi ?? createCompanyPartiesPageApi(), [injectedApi])
  const canManage = platformMode
    ? platform?.canManage !== false
    : permissions.has(COMPANY_PARTY_MANAGE_PERMISSION)
  const canEditParty = platformMode ? platform?.canEditParty === true : canManage
  const canResetContactPassword = platformMode
    ? platform?.canResetContactPassword === true
    : canManage
  const [tab, setTab] = useState<PartyType>(fixedType ?? "authority")
  const [tenantFilter, setTenantFilter] = useState("")
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [reloadKey, setReloadKey] = useState(0)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [items, setItems] = useState<PartyListItem[]>([])
  const [total, setTotal] = useState(0)
  const [actionError, setActionError] = useState<string | undefined>()

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<PartyListItem | null>(null)
  const [values, setValues] = useState<FormDialogValues>(() => emptyValues())
  const formTenantId = values.tenant ?? ""
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([])
  /** 表单候选项目：每次打开表单重新取当前公司全量项目，不使用会话快照。 */
  const [formProjects, setFormProjects] = useState<readonly CompanyProjectOption[]>([])
  const [formProjectsState, setFormProjectsState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle")
  const [formProjectsError, setFormProjectsError] = useState<string | undefined>()
  const formProjectsRequestRef = useRef(0)
  const [formActive, setFormActive] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()
  /** 主管部门结构化地区路径：只在用户动过选择时提交。 */
  const [regionCodes, setRegionCodes] = useState<string[]>([])
  const [regionTouched, setRegionTouched] = useState(false)

  // F-97-11：新增单位时可选首联系人；新建默认只勾首页并显式提交。
  const [firstContactName, setFirstContactName] = useState("")
  const [firstContactPhone, setFirstContactPhone] = useState("")
  const [firstContactAccess, setFirstContactAccess] = useState(1)
  const [firstContactProjectIds, setFirstContactProjectIds] = useState<string[]>([])
  const [firstContactError, setFirstContactError] = useState<string | undefined>()
  /** 一次性口令只在内存 state；表单关闭/切公司重挂即清。 */
  const [credential, setCredential] = useState<{ name: string; password: string } | null>(null)

  // 展开的联系人账号面板；切 tab/翻页/切公司会清空。
  const [expanded, setExpanded] = useState<{
    readonly party: PartyListItem
    readonly detail: PartyDetail | null
    readonly loading: boolean
    readonly error?: string
  } | null>(null)
  const expandRequestRef = useRef(0)

  // 详情请求序号；新增、改点另一行、切 tab、关闭表单都会推进序号，使在途详情响应失效。
  const detailRequestRef = useRef(0)
  const invalidateDetailRequest = () => {
    detailRequestRef.current += 1
  }

  const resetFormProjects = useCallback(() => {
    formProjectsRequestRef.current += 1
    setFormProjects([])
    setFormProjectsState("idle")
    setFormProjectsError(undefined)
  }, [])

  const loadFormProjects = useCallback(
    async (tenantId?: string) => {
      const requestId = formProjectsRequestRef.current + 1
      formProjectsRequestRef.current = requestId
      if (platformMode && (tenantId === undefined || tenantId.length === 0)) {
        setFormProjects([])
        setFormProjectsState("idle")
        setFormProjectsError(undefined)
        return
      }
      // 先清空并进入 loading，避免加载期间显示上一次打开时的旧名称。
      setFormProjects([])
      setFormProjectsState("loading")
      setFormProjectsError(undefined)
      const result = await api.listProjectOptions(platformMode ? tenantId : undefined)
      if (formProjectsRequestRef.current !== requestId) return
      if (!result.ok) {
        setFormProjectsState("error")
        setFormProjectsError(errorMessage(result.error))
        return
      }
      setFormProjects(result.data)
      setFormProjectsState("ready")
    },
    [api, platformMode],
  )

  const [deleteTarget, setDeleteTarget] = useState<PartyListItem | null>(null)
  const [deleteError, setDeleteError] = useState<string | undefined>()
  const [deleting, setDeleting] = useState(false)

  const [deactivateTarget, setDeactivateTarget] = useState<PartyListItem | null>(null)
  const [deactivateError, setDeactivateError] = useState<string | undefined>()
  const [deactivating, setDeactivating] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    void api
      .list({
        type: tab,
        search,
        name: search,
        ...(fixedLevel === undefined ? {} : { level: fixedLevel }),
        ...(tenantFilter.length === 0 ? {} : { tenantId: tenantFilter }),
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      .then((result) => {
        if (controller.signal.aborted) return
        if (!result.ok) {
          setActionError(undefined)
          setLoadState("error")
          return
        }
        const nextItems = [...result.data.items]
        setItems(nextItems)
        setTotal(result.data.total)
        setLoadState(nextItems.length === 0 ? "empty" : "ready")
      })
    return () => {
      controller.abort()
    }
  }, [api, fixedLevel, page, reloadKey, search, tab, tenantFilter])

  const refresh = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  const handleTabChange = (value: string) => {
    if (fixedType !== undefined) return
    if (!isPartyType(value)) return
    invalidateDetailRequest()
    expandRequestRef.current += 1
    setExpanded(null)
    setTab(value)
    setPage(1)
    setActionError(undefined)
  }

  const handleTenantFilterChange = (value: string) => {
    expandRequestRef.current += 1
    setExpanded(null)
    setTenantFilter(value)
    setPage(1)
    setActionError(undefined)
    // 切换公司/路由重挂都清掉一次性口令，只存内存 state。
    setCredential(null)
  }

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    expandRequestRef.current += 1
    setExpanded(null)
    setSearch(searchInput.trim())
    setPage(1)
  }

  const handlePageChange = (nextPage: number) => {
    expandRequestRef.current += 1
    setExpanded(null)
    setPage(nextPage)
  }

  const openCreate = () => {
    invalidateDetailRequest()
    expandRequestRef.current += 1
    setExpanded(null)
    setEditing(null)
    setValues(emptyValues())
    setSelectedProjectIds([])
    setFormActive(true)
    setFormError(undefined)
    setDirty(false)
    setRegionCodes([])
    setRegionTouched(false)
    setFirstContactName("")
    setFirstContactPhone("")
    setFirstContactAccess(1)
    setFirstContactProjectIds([])
    setFirstContactError(undefined)
    resetFormProjects()
    setFormOpen(true)
    if (!platformMode) {
      void loadFormProjects()
    }
  }

  const openEdit = async (row: PartyListItem) => {
    const requestId = detailRequestRef.current + 1
    detailRequestRef.current = requestId
    expandRequestRef.current += 1
    setExpanded(null)
    setActionError(undefined)
    if (platformMode && !row.tenantId) {
      setActionError("缺少目标公司")
      return
    }
    // 编辑必须用详情回填真实资料；详情失败（含 404）不开空表单。
    const result = await api.detail(row.id, row.type, row.tenantId)
    // 等待期间用户已新增、改点另一行、切 tab 或关闭表单时，过期响应一律丢弃。
    if (detailRequestRef.current !== requestId) return
    if (!result.ok) {
      setActionError(errorMessage(result.error))
      return
    }
    const party = result.data.party
    // 名册提供单位归属，详情提供可编辑资料。
    setEditing(platformMode ? { ...party, tenantId: row.tenantId, tenantName: row.tenantName } : party)
    setValues(valuesFromRow(party))
    setSelectedProjectIds([...party.projectIds])
    setFormActive(party.isActive)
    setFormError(undefined)
    setDirty(false)
    setRegionCodes(party.regionCodes === null ? [] : [...party.regionCodes])
    setRegionTouched(false)
    setFormOpen(true)
    // 主管部门编辑没有关联项目/首联系人项目，不因项目列表失败阻断保存。
    if (party.type === "authority") {
      resetFormProjects()
    } else {
      void loadFormProjects(platformMode ? row.tenantId : undefined)
    }
  }

  const closeForm = () => {
    invalidateDetailRequest()
    resetFormProjects()
    setDirty(false)
    setFormError(undefined)
    setEditing(null)
  }

  const handleFormOpenChange = (open: boolean) => {
    if (!open) {
      invalidateDetailRequest()
      resetFormProjects()
      setDirty(false)
      setFormError(undefined)
      setFirstContactError(undefined)
      setEditing(null)
    }
    setFormOpen(open)
  }

  const handleFieldChange = (fieldId: string, value: string) => {
    setValues((previous) => ({ ...previous, [fieldId]: value }))
    setDirty(true)
    setFormError(undefined)
  }

  const handleRegionChange = (codes: string[]) => {
    setRegionCodes(codes)
    setRegionTouched(true)
    setDirty(true)
    setFormError(undefined)
  }

  /** 平台新建单位：显式选择目标公司；换公司清空已选项目并按新公司重新加载候选。 */
  const handleFormTenantChange = (tenantId: string) => {
    if (tenantId === formTenantId) return
    handleFieldChange("tenant", tenantId)
    setFirstContactError(undefined)
    setSelectedProjectIds([])
    setFirstContactProjectIds([])
    resetFormProjects()
    // 切换目标公司时一次性口令与已选项目一起清空。
    setCredential(null)
    if (tenantId.length > 0) {
      void loadFormProjects(tenantId)
    }
  }

  const toggleProject = (projectId: string, checked: boolean) => {
    setSelectedProjectIds((previous) =>
      checked ? [...previous.filter((id) => id !== projectId), projectId] : previous.filter((id) => id !== projectId),
    )
    setDirty(true)
  }

  const toggleFirstContactProject = (projectId: string, checked: boolean) => {
    setFirstContactProjectIds((previous) =>
      checked ? [...previous.filter((id) => id !== projectId), projectId] : previous.filter((id) => id !== projectId),
    )
    setDirty(true)
  }

  const toggleFirstContactAccess = (bit: number, checked: boolean) => {
    setFirstContactAccess((previous) => (checked ? previous | bit : previous & ~bit))
    setDirty(true)
  }

  /** 首联系人只能选本单位表单已选项目；主管可选当前公司全部项目。 */
  const firstContactProjects = useMemo(() => {
    const formType = editing?.type ?? tab
    if (formType === "authority") return formProjects
    const selected = new Set(selectedProjectIds)
    return formProjects.filter((project) => selected.has(project.id))
  }, [editing, formProjects, selectedProjectIds, tab])

  const buildFirstContact = (formType: PartyType): PartyFirstContactPayload | null | string => {
    const name = firstContactName.trim()
    const phone = firstContactPhone.trim()
    if (name.length === 0 && phone.length === 0) {
      return null
    }
    if (name.length === 0) {
      return "首联系人姓名与联系电话需要同时填写"
    }
    if (name.length > 50) {
      return "首联系人姓名不能超过50个字符"
    }
    if (phone.length === 0) {
      return "首联系人姓名与联系电话需要同时填写"
    }
    const phoneError = validateAccountPhone(phone)
    if (phoneError !== undefined) {
      return phoneError
    }
    const allowed = new Set(firstContactProjects.map((project) => project.id))
    return {
      name,
      phone,
      projectIds: firstContactProjectIds.filter((id) => allowed.has(id)),
      ...(formType === "contractor" ? {} : { partyAccess: firstContactAccess }),
    }
  }

  const handleSave = async (formValues: FormDialogValues): Promise<boolean | undefined> => {
    const formType = editing?.type ?? tab
    const targetTenantId = platformMode
      ? (editing === null ? formValues.tenant : editing.tenantId)
      : undefined
    if (platformMode && !targetTenantId) {
      setFormError("请选择所属公司")
      return false
    }
    const authorityRegionCodes =
      formType !== "authority" || (!regionTouched && !(platformMode && editing === null))
        ? undefined
        : regionCodes.length === 0
          ? null
          : regionCodes
    const platformEditPayload = platformMode && editing !== null
      ? buildPlatformEditPayload(editing, formValues, selectedProjectIds, authorityRegionCodes)
      : undefined
    if (platformEditPayload !== undefined && Object.keys(platformEditPayload).length === 0) {
      return undefined
    }
    if (platformMode && formType === "authority") {
      const requiredLevel = fixedLevel ?? 3
      if (regionCodes.length !== requiredLevel) {
        const label =
          requiredLevel === 1 ? "省级" : requiredLevel === 2 ? "省级、市级" : "省级、市级、区级"
        setFormError(`地区须选择到${label}`)
        return false
      }
    }
    // 需要项目候选的表单（关联项目/首联系人项目）在最新列表未就绪时禁止提交。
    if (formRequiresProjects && formProjectsState !== "ready") {
      setFormError(
        platformMode ? "所选公司项目尚未加载完成，请稍后重试" : "当前公司项目尚未加载完成，请稍后重试",
      )
      return false
    }
    if (editing === null) {
      const firstContact = buildFirstContact(formType)
      if (typeof firstContact === "string") {
        setFirstContactError(firstContact)
        return false
      }
      setFirstContactError(undefined)
      const result = await api.create(
        {
          type: formType,
          ...buildWritePayload(formType, formValues, selectedProjectIds, formActive, authorityRegionCodes),
          ...(firstContact === null ? {} : { firstContact }),
        },
        targetTenantId,
      )
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return false
      }
      if (result.data.temporaryPassword !== undefined && result.data.account !== undefined) {
        setCredential({
          name: result.data.account.name,
          password: result.data.temporaryPassword,
        })
      }
    } else {
      if (api.update === undefined) {
        setFormError("当前页面暂不支持编辑单位资料")
        return false
      }
      const result = await api.update(
        editing.id,
        editing.type,
        platformEditPayload ?? buildWritePayload(
          formType, formValues, selectedProjectIds, formActive, authorityRegionCodes,
        ),
        targetTenantId,
      )
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return false
      }
    }
    setFormError(undefined)
    setFirstContactError(undefined)
    refresh()
    return undefined
  }

  const applyToggleActive = async (row: PartyListItem, checked: boolean) => {
    if (api.update === undefined) {
      setActionError("当前页面暂不支持修改单位启用状态")
      return
    }
    const result = await api.update(row.id, row.type, { isActive: checked }, row.tenantId)
    if (!result.ok) {
      setActionError(errorMessage(result.error))
      return
    }
    setActionError(undefined)
    refresh()
  }

  const handleToggleActive = (row: PartyListItem, checked: boolean) => {
    if (!checked) {
      setDeactivateError(undefined)
      setDeactivateTarget(row)
      return
    }
    void applyToggleActive(row, true)
  }

  const confirmDeactivate = async () => {
    if (deactivateTarget === null) return
    if (api.update === undefined) {
      setDeactivateError("当前页面暂不支持修改单位启用状态")
      return
    }
    setDeactivating(true)
    const result = await api.update(
      deactivateTarget.id,
      deactivateTarget.type,
      { isActive: false },
      deactivateTarget.tenantId,
    )
    setDeactivating(false)
    if (!result.ok) {
      setDeactivateError(errorMessage(result.error))
      return
    }
    setDeactivateTarget(null)
    setDeactivateError(undefined)
    setActionError(undefined)
    refresh()
  }

  const confirmDelete = async () => {
    if (deleteTarget === null) return
    setDeleting(true)
    const result = await api.delete(deleteTarget.id, deleteTarget.type, deleteTarget.tenantId)
    setDeleting(false)
    if (!result.ok) {
      setDeleteError(errorMessage(result.error))
      return
    }
    setDeleteTarget(null)
    setDeleteError(undefined)
    if (expanded?.party.id === deleteTarget.id) setExpanded(null)
    refresh()
  }

  /** 展开某一行的联系人账号面板；再次点击同一行收起。 */
  const loadExpanded = async (row: PartyListItem) => {
    const requestId = expandRequestRef.current + 1
    expandRequestRef.current = requestId
    setExpanded({ party: row, detail: null, loading: true })
    const result = await api.detail(row.id, row.type, row.tenantId)
    if (expandRequestRef.current !== requestId) return
    if (!result.ok) {
      setExpanded({
        party: row,
        detail: null,
        loading: false,
        error: errorMessage(result.error),
      })
      return
    }
    setExpanded({ party: row, detail: result.data, loading: false })
  }

  const toggleExpanded = (row: PartyListItem) => {
    if (expanded?.party.id === row.id) {
      expandRequestRef.current += 1
      setExpanded(null)
      return
    }
    void loadExpanded(row)
  }

  /**
   * 联系人操作后的原地刷新：不切回 loading 态，避免卸载联系人面板而丢掉
   * 一次性口令弹窗、批量删除逐行结果与勾选状态。
   */
  const reloadExpanded = async () => {
    if (expanded === null) return
    const current = expanded
    const requestId = expandRequestRef.current + 1
    expandRequestRef.current = requestId
    const result = await api.detail(current.party.id, current.party.type, current.party.tenantId)
    if (expandRequestRef.current !== requestId) return
    if (!result.ok) {
      setExpanded({
        party: current.party,
        detail: current.detail,
        loading: false,
        error: errorMessage(result.error),
      })
      return
    }
    setExpanded({ party: current.party, detail: result.data, loading: false })
  }

  const columns = useMemo<ListColumn<PartyListItem>[]>(() => {
    const base: ListColumn<PartyListItem>[] = [
      {
        id: "name",
        header: "单位名称",
        render: (row) => (
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">{row.name}</span>
            {row.isActive ? null : <StatusTag status="停用" />}
          </div>
        ),
      },
    ]
    if (platformMode) {
      base.push({
        id: "tenantName",
        header: "所属公司",
        render: (row) => row.tenantName ?? "—",
      })
    }
    if (tab === "authority") {
      base.push(
        { id: "region", header: "地区", render: (row) => regionText(row) },
        { id: "level", header: "级别", render: (row) => levelText(row.level) },
      )
    }
    // 平台名册不返回信用代码，建设单位页仅在公司侧显示该列。
    if (tab === "owner" && !platformMode) {
      base.push({ id: "creditCode", header: "信用代码", render: (row) => row.creditCode ?? "—" })
    }
    if (tab === "contractor") {
      // 施工人数来自后端按本租户花名册行数的统计；零人时展示 0。
      base.push({ id: "workerCount", header: "施工人数", render: (row) => String(row.workerCount) })
    }
    base.push(
      { id: "contactName", header: "旧联系人", render: (row) => row.contactName ?? "—" },
      { id: "contactPhone", header: "旧联系方式", render: (row) => row.contactPhone ?? "—" },
    )
    if (tab === "owner") {
      base.push({ id: "projectCount", header: "关联项目数", render: (row) => String(row.projectCount) })
    }
    base.push({
      id: "accounts",
      header: "联系人账号",
      render: (row) => (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded?.party.id === row.id}
          onClick={() => toggleExpanded(row)}
        >
          <Users className="size-3.5" aria-hidden="true" />
          {expanded?.party.id === row.id ? "收起联系人" : "联系人"}
        </Button>
      ),
    })
    base.push({
      id: "actions",
      header: "单位操作",
      render: (row) => (
        <div className="flex items-center gap-2">
          {canManage ? (
            <Switch
              size="sm"
              checked={row.isActive}
              aria-label={`${row.name} 启用状态`}
              onCheckedChange={(checked) => {
                void handleToggleActive(row, checked)
              }}
            />
          ) : (
            <StatusTag status={row.isActive ? "启用" : "停用"} />
          )}
          {canManage ? (
            <>
              {canEditParty ? (
                <Button variant="ghost" size="sm" onClick={() => void openEdit(row)}>
                  编辑
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => {
                  setDeleteTarget(row)
                  setDeleteError(undefined)
                }}
              >
                删除
              </Button>
            </>
          ) : null}
        </div>
      ),
    })
    return base
  }, [canEditParty, canManage, expanded?.party.id, platformMode, tab])

  const formType = editing?.type ?? fixedType ?? tab
  const isEditing = editing !== null
  const formFields = useMemo(
    () => buildFields(formType, platformMode, isEditing),
    [formType, isEditing, platformMode],
  )
  const formGroups = [{ id: "basic", title: "基本信息" }]
  const projectSelectable = formType !== "authority"
  const projectTenantId = editing === null ? formTenantId : editing.tenantId
  const hasFirstContactInput = firstContactName.trim().length > 0 ||
    firstContactPhone.trim().length > 0 || firstContactProjectIds.length > 0
  // 先允许表单提示必选公司，选定后才用项目候选加载状态限制提交。
  const formRequiresProjects =
    formOpen &&
    (!platformMode || Boolean(projectTenantId)) &&
    (projectSelectable || (!isEditing && (!platformMode || hasFirstContactInput)))
  const typeLabel = TABS.find((item) => item.value === tab)?.label ?? ""
  const platformHeading = fixedType === "authority" ? `${levelText(fixedLevel ?? null)}${typeLabel}` : typeLabel
  const pageHeading = platformMode ? platformHeading : "参建单位"
  const pageDescription = platformMode
    ? fixedType === "authority"
      ? "按所属公司维护主管部门资料与联系人账号；三个入口分别对应省、市、区级。"
      : `按所属公司维护${typeLabel}资料与联系人账号；项目授权只能选择所属公司已有项目。`
    : "按主管部门、建设单位、施工单位分类维护单位资料与项目关联。"

  return (
    <div className="mx-auto flex max-w-[1080px] flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{pageHeading}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{pageDescription}</p>
      </div>

      <Tabs value={tab} onValueChange={handleTabChange}>
        {platformMode ? null : (
          <TabsList variant="line" aria-label="参建单位分类">
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        <TabsContent value={tab} className="mt-4">
          <ListPage
            loadState={loadState}
            columns={columns}
            rows={items}
            pagination={{
              total,
              page,
              pageSize: PAGE_SIZE,
              onPageChange: handlePageChange,
            }}
            filters={
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <form className="flex items-center gap-2" onSubmit={handleSearch}>
                    <Input
                      aria-label="按单位名称筛选"
                      placeholder="输入单位名称"
                      value={searchInput}
                      onChange={(event) => setSearchInput(event.target.value)}
                      className="w-56"
                    />
                    <Button type="submit" variant="outline" size="sm">
                      筛选
                    </Button>
                  </form>
                  {platformMode ? (
                    <Select<string>
                      value={tenantFilter.length === 0 ? "all" : tenantFilter}
                      items={[
                        { value: "all", label: "全部公司" },
                        ...tenantOptions.map((tenant) => ({
                          value: tenant.id,
                          label: tenant.name,
                        })),
                      ]}
                      onValueChange={(value) =>
                        handleTenantFilterChange(value === null || value === "all" ? "" : value)
                      }
                    >
                      <SelectTrigger aria-label="按所属公司筛选" className="w-56">
                        <SelectValue>
                          {tenantFilter.length === 0
                            ? "全部公司"
                            : (tenantOptions.find((tenant) => tenant.id === tenantFilter)?.name ??
                              "全部公司")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部公司</SelectItem>
                        {tenantOptions.map((tenant) => (
                          <SelectItem key={tenant.id} value={tenant.id}>
                            {tenant.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                </div>
                {canManage ? (
                  <Button size="sm" onClick={openCreate}>
                    <Plus className="size-3.5" aria-hidden="true" />
                    {platformMode ? `新增${typeLabel}` : "新增参建单位"}
                  </Button>
                ) : null}
              </div>
            }
            onRetry={refresh}
            emptyTitle="暂无数据"
            emptyDescription="当前分类或筛选条件下没有单位，可以调整条件后重试。"
            errorDescription="参建单位列表暂时无法显示，请稍后重试。"
          />
          {expanded !== null ? (
            <div className="mt-3">
              {expanded.loading ? (
                <p className="rounded-xl border border-input p-4 text-xs text-muted-foreground">
                  正在加载「{expanded.party.name}」的联系人账号…
                </p>
              ) : expanded.detail === null ? (
                <p role="alert" className="rounded-xl border border-input p-4 text-xs text-destructive">
                  {expanded.error ?? "联系人账号暂时无法显示，请稍后重试。"}
                </p>
              ) : (
                <PartyAccountList
                  partyId={expanded.party.id}
                  tenantId={expanded.party.tenantId}
                  partyType={expanded.party.type}
                  partyName={expanded.party.name}
                  accounts={expanded.detail.accounts}
                  legacyContact={expanded.detail.legacyContact}
                  partyProjects={expanded.detail.projects}
                  canManage={canManage}
                  canResetPassword={canResetContactPassword}
                  api={api}
                  onReload={reloadExpanded}
                />
              )}
            </div>
          ) : null}
          {actionError ? (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {actionError}
            </p>
          ) : null}
        </TabsContent>
      </Tabs>

      <FormDialog
        open={formOpen}
        onOpenChange={handleFormOpenChange}
        title={
          editing === null
            ? `新增${platformMode ? platformHeading : typeLabel}`
            : "编辑参建单位"
        }
        description={platformMode && !isEditing ? "显式选择所属公司后维护单位资料与联系人账号。" : "单位资料与项目关联。"}
        groups={formGroups}
        fields={formFields}
        values={values}
        onFieldChange={handleFieldChange}
        dirty={dirty}
        onCancel={closeForm}
        onDraft={() => undefined}
        onSave={handleSave}
        disableSubmit={formRequiresProjects && formProjectsState !== "ready"}
        renderField={(field, context) => {
          if (field.id === "tenant" && platformMode) {
            if (editing !== null) {
              const tenantName = editing.tenantName ??
                tenantOptions.find((tenant) => tenant.id === editing.tenantId)?.name
              return <Input id={context.fieldId} value={tenantName ?? editing.tenantId ?? ""} readOnly />
            }
            return (
              <div className="space-y-1.5">
                <Select<string>
                  value={formTenantId.length === 0 ? "none" : formTenantId}
                  items={[
                    { value: "none", label: "请选择所属公司" },
                    ...tenantOptions.map((tenant) => ({
                      value: tenant.id,
                      label: tenant.name,
                    })),
                  ]}
                  onValueChange={(value) =>
                    handleFormTenantChange(value === null || value === "none" ? "" : value)
                  }
                >
                  <SelectTrigger
                    id={context.fieldId}
                    aria-label="所属公司"
                    aria-required="true"
                    aria-invalid={context.invalid}
                    aria-describedby={context.invalid ? `${context.fieldId}-error` : undefined}
                  >
                    <SelectValue>
                      {formTenantId.length === 0
                        ? "请选择所属公司"
                        : (tenantOptions.find((tenant) => tenant.id === formTenantId)?.name ??
                          "请选择所属公司")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">请选择所属公司</SelectItem>
                    {tenantOptions.map((tenant) => (
                      <SelectItem key={tenant.id} value={tenant.id}>
                        {tenant.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )
          }
          return field.id === "region" && (editing?.type ?? tab) === "authority" ? (
            <AuthorityRegionField
              id={context.fieldId}
              value={regionCodes}
              legacyText={editing?.region ?? null}
              levels={fixedLevel ?? 3}
              loadRegions={api.listRegions}
              onChange={handleRegionChange}
            />
          ) : undefined
        }}
      >
        <div className="space-y-3">
          {formRequiresProjects && formProjectsState === "loading" ? (
            <p className="text-xs text-muted-foreground">正在加载当前公司项目…</p>
          ) : null}
          {formRequiresProjects && formProjectsState === "error" ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-input p-3 text-xs text-destructive"
            >
              <span>{formProjectsError ?? "当前公司项目加载失败，请稍后重试。"}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadFormProjects(platformMode ? projectTenantId : undefined)}
              >
                重试
              </Button>
            </div>
          ) : null}
          {formError ? (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          ) : null}
          {editing === null ? (
            <fieldset className="space-y-3 rounded-lg border border-dashed border-input p-3">
              <legend className="px-1 text-sm font-medium text-foreground">首联系人（可选）</legend>
              <p className="text-xs text-muted-foreground">
                填写首联系人后，单位与登录账号在同一事务开户；姓名与联系电话需同时填写，缺一项不提交。
              </p>
              {firstContactError !== undefined ? (
                <p role="alert" className="text-xs text-destructive">
                  {firstContactError}
                </p>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="first-contact-name">首联系人姓名</Label>
                  <Input
                    id="first-contact-name"
                    value={firstContactName}
                    maxLength={50}
                    onChange={(event) => {
                      setFirstContactName(event.target.value)
                      setFirstContactError(undefined)
                      setDirty(true)
                    }}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="first-contact-phone">首联系人联系电话</Label>
                  <Input
                    id="first-contact-phone"
                    value={firstContactPhone}
                    inputMode="tel"
                    placeholder="如：19900001234"
                    onChange={(event) => {
                      setFirstContactPhone(event.target.value)
                      setFirstContactError(undefined)
                      setDirty(true)
                    }}
                  />
                </div>
              </div>
              {formType === "contractor" ? null : (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium text-foreground">首联系人访问位</legend>
                  <div className="flex flex-wrap gap-4">
                    {[
                      { bit: 1, label: "首页" },
                      { bit: 2, label: "资料归档" },
                      { bit: 4, label: "事件提醒" },
                    ].map((option) => (
                      <label key={option.bit} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          aria-label={`首联系人访问位 ${option.label}`}
                          checked={(firstContactAccess & option.bit) !== 0}
                          onCheckedChange={(checked) =>
                            toggleFirstContactAccess(option.bit, checked === true)
                          }
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-foreground">首联系人项目</legend>
                <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-input p-2">
                  {formRequiresProjects && formProjectsState !== "ready" ? (
                    <p className="text-xs text-muted-foreground">项目列表尚未加载完成。</p>
                  ) : firstContactProjects.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {formType === "authority" ? "当前公司暂无可选项目。" : "请先在上方选择关联项目。"}
                    </p>
                  ) : (
                    firstContactProjects.map((project) => (
                      <label key={project.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          aria-label={`首联系人项目 ${formatCompanyProjectOption(project)}`}
                          checked={firstContactProjectIds.includes(project.id)}
                          onCheckedChange={(checked) =>
                            toggleFirstContactProject(project.id, checked === true)
                          }
                        />
                        <span>{formatCompanyProjectOption(project)}</span>
                      </label>
                    ))
                  )}
                </div>
              </fieldset>
            </fieldset>
          ) : null}
          {projectSelectable ? (
            <div className="space-y-2">
              <Label>关联项目</Label>
              <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-input p-2">
                {formProjectsState !== "ready" ? (
                  <p className="text-xs text-muted-foreground">项目列表尚未加载完成。</p>
                ) : formProjects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">当前公司暂无可关联项目。</p>
                ) : (
                  formProjects.map((project) => (
                    <label key={project.id} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={selectedProjectIds.includes(project.id)}
                        aria-label={`关联项目 ${formatCompanyProjectOption(project)}`}
                        onCheckedChange={(checked) => toggleProject(project.id, checked === true)}
                      />
                      <span>{formatCompanyProjectOption(project)}</span>
                    </label>
                  ))
                )}
              </div>
            </div>
          ) : null}
          {!platformMode || !isEditing ? (
            <>
              <div className="flex items-center justify-between rounded-lg border border-input px-3 py-2">
                <span className="text-sm">启用该单位</span>
                <Switch
                  aria-label="启用该单位"
                  checked={formActive}
                  onCheckedChange={(checked) => {
                    setFormActive(checked)
                    setDirty(true)
                  }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                停用后该单位所有联系人账号会立即退出登录；重新启用不会自动恢复联系人账号与项目岗位。
              </p>
            </>
          ) : null}
        </div>
      </FormDialog>

      <Dialog
        open={deactivateTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeactivateTarget(null)
            setDeactivateError(undefined)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>停用参建单位？</DialogTitle>
            <DialogDescription>
              停用「{deactivateTarget?.name ?? ""}」后该单位所有联系人账号会立即退出登录；重新启用不会自动恢复联系人账号与项目岗位。
            </DialogDescription>
          </DialogHeader>
          {deactivateError ? (
            <p role="alert" className="text-xs text-destructive">
              {deactivateError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setDeactivateTarget(null)
                setDeactivateError(undefined)
              }}
            >
              取消
            </Button>
            <Button variant="destructive" disabled={deactivating} onClick={() => void confirmDeactivate()}>
              {deactivating ? "停用中…" : "确认停用"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null)
            setDeleteError(undefined)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除参建单位？</DialogTitle>
            <DialogDescription>
              仅在没有联系人账号、项目成员和施工人员引用时可删除；删除后「{deleteTarget?.name ?? ""}」不再出现在列表与选项中。
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p role="alert" className="text-xs text-destructive">
              {deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setDeleteTarget(null)
                setDeleteError(undefined)
              }}
            >
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OneTimePasswordDialog
        open={credential !== null}
        userName={credential?.name ?? ""}
        temporaryPassword={credential?.password ?? null}
        onClose={() => setCredential(null)}
      />
    </div>
  )
}
