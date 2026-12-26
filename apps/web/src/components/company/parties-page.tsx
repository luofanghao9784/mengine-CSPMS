import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { FilterSelect } from "@/components/list/filter-select"
import { Grid, SearchField, Toolbar } from "@lanyun/ui"
import { PageHelp } from "@/components/ui/popover"
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { Pencil, Trash2, Plus, Users } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { AuthorityRegionField } from "@/components/company/authority-region-field"
import { PartyAccountList } from "@/components/company/party-account-list"
import { OneTimePasswordDialog } from "@/components/platform/platform-user-action-dialogs"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { clampListPage, ListPage } from "@/components/list"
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
import { buildPartyEditPayload, textOrNull } from "./party-edit-payload"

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
  readonly isActive?: boolean
}

/**
 * 平台参建单位页配置：固定类型、所属公司候选与能力开关。
 * 仅主管部门省/市/区入口需要固定级别。
 */
export interface PartiesPagePlatformConfig {
  readonly fixedType: PartyType
  readonly fixedLevel?: 1 | 2 | 3
  readonly tenants: readonly PartiesPageTenantOption[]
  /** 默认 true；平台名册不返回旧文字联系人字段，平台入口传 false 隐藏两列。 */
  readonly showLegacyContact?: boolean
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
  readonly companyType?: PartyType
  readonly platform?: PartiesPagePlatformConfig
}

function isPartyType(value: string): value is PartyType {
  return value === "authority" || value === "owner" || value === "contractor"
}

function errorMessage(error: ApiError | { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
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
  fields.push({ id: "name", groupId: "basic", label: "单位名称", fullWidth: !platformMode && tab === "authority", required: true })
  if (tab === "authority") {
    fields.push({
      id: "region",
      groupId: "basic",
      label: "地区",
      fullWidth: true,
      type: "custom",
    })
  }
  if (tab === "owner") {
    fields.push({
      id: "creditCode",
      groupId: "basic",
      label: "统一社会信用代码",
      fullWidth: platformMode,
      required: true,
      placeholder: "18位数字/大写字母，不含 IOSVZ",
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

export function PartiesPage({ permissions, projects, api: injectedApi, platform, companyType }: PartiesPageProps) {
  const platformMode = platform !== undefined
  const showLegacyContact = platform?.showLegacyContact !== false
  const fixedType = platform?.fixedType ?? companyType
  const fixedLevel = platform?.fixedLevel
  const tenantOptions = useMemo(() => platform?.tenants ?? [], [platform?.tenants])
  const createTenantOptions = useMemo(
    () => tenantOptions.filter((tenant) => tenant.isActive !== false),
    [tenantOptions],
  )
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
  // 表单重开或切换目标公司时，作废在途保存对表单的后续更新。
  const formSessionRef = useRef(0)
  const [editing, setEditing] = useState<(PartyListItem & { readonly listLevel: PartyListItem["level"] }) | null>(null)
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
  const [firstPassword, setFirstPassword] = useState("")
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
  const expandRequestRef = useRef<{ readonly party: PartyListItem } | null>(null)
  const collapseExpanded = (party?: PartyListItem) => {
    if (party !== undefined && expandRequestRef.current?.party.id !== party.id) return
    expandRequestRef.current = null
    setExpanded(null)
  }

  // 编辑详情请求序号只用于作废在途响应，不改动已打开的表单。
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
        const { items: nextItems, total: nextTotal } = result.data
        if (nextItems.length === 0 && nextTotal > 0) {
          const lastPage = clampListPage(page, nextTotal, PAGE_SIZE)
          if (lastPage < page) {
            setPage(lastPage)
            return
          }
        }
        setItems([...nextItems])
        setTotal(nextTotal)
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
    collapseExpanded()
    setCredential(null)
    setTab(value)
    setPage(1)
    setActionError(undefined)
  }

  const handleTenantFilterChange = (value: string) => {
    invalidateDetailRequest()
    collapseExpanded()
    setTenantFilter(value)
    setPage(1)
    setActionError(undefined)
    // 切换公司/路由重挂都清掉一次性口令，只存内存 state。
    setCredential(null)
  }

  const clearSearch = () => {
    invalidateDetailRequest()
    collapseExpanded()
    setSearch("")
    setSearchInput("")
    setPage(1)
  }

  const clearFilters = () => {
    clearSearch()
    if (platformMode) handleTenantFilterChange("")
  }

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    invalidateDetailRequest()
    collapseExpanded()
    setSearch(searchInput.trim())
    setPage(1)
  }

  const handlePageChange = (nextPage: number) => {
    invalidateDetailRequest()
    collapseExpanded()
    setPage(nextPage)
  }

  const openCreate = () => {
    formSessionRef.current += 1
    invalidateDetailRequest()
    collapseExpanded()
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
    setFirstPassword("")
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
    collapseExpanded()
    setActionError(undefined)
    if (platformMode && !row.tenantId) {
      setActionError("缺少目标公司")
      return
    }
    // 编辑必须用详情回填真实资料；详情失败（含 404）不开空表单。
    const result = await api.detail(row.id, row.type, row.tenantId)
    if (detailRequestRef.current !== requestId) return
    if (!result.ok) {
      setActionError(errorMessage(result.error))
      return
    }
    const party = result.data.party
    formSessionRef.current += 1
    // 保留打开时的名册级别，表单资料仍以详情为准。
    setEditing({
      ...party,
      ...(platformMode ? { tenantId: row.tenantId, tenantName: row.tenantName } : {}),
      listLevel: row.level,
    })
    setValues(valuesFromRow(party))
    setSelectedProjectIds([...party.projectIds])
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
    setFirstPassword("")
    formSessionRef.current += 1
    invalidateDetailRequest()
    resetFormProjects()
    setDirty(false)
    setFormError(undefined)
    setEditing(null)
  }

  const handleFormOpenChange = (open: boolean) => {
    if (!open) setFirstPassword("")
    formSessionRef.current += 1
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
    formSessionRef.current += 1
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
    if (!checked) setFirstContactProjectIds((current) => current.filter((id) => id !== projectId))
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
      if (firstPassword) return "设置初始密码时请填写首联系人姓名和联系电话"
      if (firstContactProjectIds.length) return "已选择授权项目，请填写首联系人姓名和联系电话"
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
    if (firstPassword && firstPassword.trim().length < 8) return "初始密码至少 8 位"
    const allowed = new Set(firstContactProjects.map((project) => project.id))
    return {
      name,
      phone,
      ...(!platformMode && firstPassword ? { initialPassword: firstPassword } : {}),
      projectIds: firstContactProjectIds.filter((id) => allowed.has(id)),
      ...(formType === "contractor" ? {} : { partyAccess: firstContactAccess }),
    }
  }

  const handleSave = async (formValues: FormDialogValues): Promise<boolean | undefined> => {
    const session = formSessionRef.current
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
    const editPayload = editing === null
      ? {}
      : buildPartyEditPayload(editing, formValues, selectedProjectIds, authorityRegionCodes)
    if (editing !== null && Object.keys(editPayload).length === 0) {
      if (editing.type === "authority" && editing.level !== editing.listLevel) {
        setFormError(
          `主管部门级别与名册不一致（名册：${levelText(editing.listLevel)}，详情：${levelText(editing.level)}），请刷新名册后重新编辑。`,
        )
        return false
      }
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
    let result: Awaited<ReturnType<PartiesPageApi["create"]>>
    if (editing === null) {
      const firstContact = buildFirstContact(formType)
      if (typeof firstContact === "string") {
        setFirstContactError(firstContact)
        return false
      }
      setFirstContactError(undefined)
      result = await api.create(
        {
          type: formType,
          ...buildWritePayload(formType, formValues, selectedProjectIds, formActive, authorityRegionCodes),
          ...(firstContact === null ? {} : { firstContact }),
        },
        targetTenantId,
      )
    } else {
      if (api.update === undefined) {
        setFormError("当前页面暂不支持编辑单位资料")
        return false
      }
      result = await api.update(
        editing.id,
        editing.type,
        editPayload,
        targetTenantId,
      )
    }
    if (result.ok) refresh()
    if (formSessionRef.current !== session) return false
    if (!result.ok) {
      setFormError(errorMessage(result.error))
      return false
    }
    if (editing === null && result.data.temporaryPassword !== undefined && result.data.account !== undefined) {
      setCredential({
        name: result.data.account.name,
        password: result.data.temporaryPassword,
      })
    }
    setFormError(undefined)
    setFirstContactError(undefined)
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
    collapseExpanded(row)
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
    collapseExpanded(deactivateTarget)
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
    collapseExpanded(deleteTarget)
    refresh()
  }

  /** 展开某一行的联系人账号面板；再次点击同一行收起。 */
  const loadExpanded = async (row: PartyListItem) => {
    const request = { party: row }
    expandRequestRef.current = request
    setExpanded({ party: row, detail: null, loading: true })
    const result = await api.detail(row.id, row.type, row.tenantId)
    if (expandRequestRef.current !== request) return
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
      collapseExpanded()
      return
    }
    void loadExpanded(row)
  }

  /**
   * 联系人操作后的原地刷新：不切回 loading 态，避免卸载联系人面板而丢掉
   * 一次性口令弹窗、批量删除逐行结果与勾选状态。
   */
  const reloadExpanded = async () => {
    if (expanded === null || expandRequestRef.current?.party !== expanded.party) return
    const { party } = expanded
    const request = { party }
    expandRequestRef.current = request
    const result = await api.detail(party.id, party.type, party.tenantId)
    if (expandRequestRef.current !== request) return
    if (!result.ok) {
      const error = errorMessage(result.error)
      setExpanded((current) => current === null ? current : { ...current, loading: false, error })
      return
    }
    setExpanded({ party, detail: result.data, loading: false })
  }

  const columns = useMemo<ListColumn<PartyListItem>[]>(() => {
    const base: ListColumn<PartyListItem>[] = [
      {
        id: "name",
        header: "单位名称",
        render: (row) => (
          <div className="flex items-center gap-2">
            <span className="line-clamp-2 min-w-0 font-medium text-foreground" title={row.name}>{row.name}</span>
            {row.isActive ? null : <StatusTag status="停用" />}
          </div>
        ),
      },
    ]
    if (platformMode) {
      base.push({
        id: "tenantName",
        header: "所属公司",
        render: (row) => <span className="line-clamp-2" title={row.tenantName ?? undefined}>{row.tenantName ?? "—"}</span>,
      })
    }
    if (tab === "authority") {
      base.push(
        { id: "region", header: "地区", render: (row) => regionText(row) },
        { id: "level", header: "级别", render: (row) => levelText(row.level) },
      )
    }
    if (tab === "contractor") {
      // 施工人数来自后端按本租户花名册行数的统计；零人时展示 0。
      base.push({
        id: "workerCount", header: "施工人数", render: (row) => (
          <div>
            <span>{row.workerCount}</span>
            {!platformMode && row.onSiteCount !== undefined && <div className="ly-footnote text-muted-foreground">今日在场 {row.onSiteCount}</div>}
          </div>
        ),
      })
    }
    if (tab === "owner") {
      base.push({ id: "projectCount", header: "关联项目数", render: (row) => String(row.projectCount) })
    }
    if (!platformMode) {
      base.push({
        id: "linkedProjects",
        header: "关联项目",
        render: (row) => {
          const names = row.projectIds.map((id) =>
            projects.find((project) => project.id === id)?.name ?? "未在当前项目列表",
          ).join("、")
          return <span className="line-clamp-2" title={names}>{names || "未关联"}</span>
        },
      })
    }
    // 平台名册不返回信用代码，建设单位页仅在公司侧显示该列。
    if (tab === "owner" && !platformMode) {
      base.push({ id: "creditCode", header: "信用代码", render: (row) => row.creditCode ?? "—" })
    }
    if (showLegacyContact) {
      base.push(
        { id: "contactName", header: "旧联系人", className: "w-20", render: (row) => row.contactName ?? "—" },
        { id: "contactPhone", header: "旧联系方式", render: (row) => row.contactPhone ?? "—" },
      )
    }
    base.push({
      id: "accounts",
      header: "联系人账号",
      render: (row) => (
        <Button
          variant="outline"
          size="xs"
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
      className: canManage ? "w-28" : "w-20",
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
            <ActionMenu>
              {canEditParty ? (
                <Button variant="outline" size="xs" onClick={() => void openEdit(row)}>
                  <Pencil className="size-3.5" aria-hidden="true" />
                  编辑
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setDeleteTarget(row)
                  setDeleteError(undefined)
                }}
              >
                <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                删除
              </Button>
            </ActionMenu>
          ) : null}
        </div>
      ),
    })
    return base
  }, [canEditParty, canManage, expanded?.party.id, platformMode, projects, showLegacyContact, tab])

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
  const projectOptionsMessage = {
    idle: "请先选择所属公司。",
    loading: "正在加载项目…",
    error: "项目加载失败，请点击重试。",
    ready: undefined,
  }[formProjectsState]
  const typeLabel = TABS.find((item) => item.value === tab)?.label ?? ""
  const platformHeading = fixedType === "authority" ? `${levelText(fixedLevel ?? null)}${typeLabel}` : typeLabel
  const pageHeading = platformMode ? platformHeading : companyType ? `${typeLabel}管理` : "参建单位"
  const pageDescription = platformMode
    ? fixedType === "authority"
      ? "按所属公司维护主管部门资料与联系人账号；三个入口分别对应省、市、区级。"
      : `按所属公司维护${typeLabel}资料与联系人账号；项目授权只能选择所属公司已有项目。`
    : companyType ? `维护${typeLabel}资料、联系人账号和关联项目。` : "按主管部门、建设单位、施工单位分类维护单位资料与项目关联。"

  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      <h2 className="sr-only">{pageHeading}</h2>

      <Tabs value={tab} onValueChange={handleTabChange}>
        <TabsContent value={tab} className="mt-4">
          <ListPage
            primaryColumn="name"
            loadState={loadState}
            columns={columns}
            rows={items}
            onRowOpen={toggleExpanded}
            pagination={{
              total,
              page,
              pageSize: PAGE_SIZE,
              onPageChange: handlePageChange,
            }}
            appliedFilters={{
              onClear: clearFilters,
              items: [
                {
                  label: "所属公司",
                  value: tenantOptions.find((tenant) => tenant.id === tenantFilter)?.name,
                  remove: () => handleTenantFilterChange(""),
                },
                {
                  label: "单位名称",
                  value: search,
                  remove: clearSearch,
                },
              ],
            }}
            filters={
              <Toolbar className="page-toolbar"
                actions={<>
                  <PageHelp>{pageDescription}</PageHelp>
                  {canManage ? (
                    <Button size="sm" onClick={openCreate}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      {fixedType ? `新增${typeLabel}` : "新增参建单位"}
                    </Button>
                  ) : null}
                </>}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {fixedType ? null : (
                    <TabsList aria-label="参建单位分类">
                      {TABS.map((item) => (
                        <TabsTrigger key={item.value} value={item.value}>
                          {item.label}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  )}
                  {platformMode ? (
                    <FilterSelect
                      aria-label="按所属公司筛选"
                      className="w-56"
                      value={tenantFilter.length === 0 ? "all" : tenantFilter}
                      options={[
                        { value: "all", label: "全部公司" },
                        ...tenantOptions.map((tenant) => ({
                          value: tenant.id,
                          label: tenant.name,
                        })),
                      ]}
                      onValueChange={(value) =>
                        handleTenantFilterChange(value === null || value === "all" ? "" : value)
                      }
                    />
                  ) : null}
                  <form className="flex items-center gap-2" onSubmit={handleSearch}>
                    <SearchField
                      aria-label="按单位名称筛选"
                      placeholder="输入单位名称"
                      value={searchInput}
                      onChange={(event) => setSearchInput(event.target.value)}
                      className="w-56"
                    />
                    <FilterActions onReset={clearFilters} />
                  </form>
                </div>
              </Toolbar>
            }
            onRetry={refresh}
            emptyTitle="暂无数据"
            emptyDescription="当前分类或筛选条件下没有单位，可以调整条件后重试。"
            errorDescription="参建单位列表暂时无法显示，请稍后重试。"
          />
          {expanded !== null ? (
            <div className="mt-3">
              {expanded.loading ? (
                <p className="rounded-xl border border-input p-4 ly-footnote text-muted-foreground">
                  正在加载「{expanded.party.name}」的联系人账号…
                </p>
              ) : expanded.detail === null ? (
                <p role="alert" className="rounded-xl border border-input p-4 ly-footnote text-destructive">
                  {expanded.error ?? "联系人账号暂时无法显示，请稍后重试。"}
                </p>
              ) : (
                <PartyAccountList
                  key={expanded.party.id}
                  partyId={expanded.party.id}
                  tenantId={expanded.party.tenantId}
                  partyType={expanded.party.type}
                  partyName={expanded.party.name}
                  accounts={expanded.detail.accounts}
                  legacyContact={expanded.detail.legacyContact}
                  partyProjects={expanded.detail.projects}
                  reloadError={expanded.error}
                  canManage={canManage}
                  canResetPassword={canResetContactPassword}
                  api={api}
                  onReload={reloadExpanded}
                />
              )}
            </div>
          ) : null}
          {actionError ? (
            <p role="alert" className="mt-2 ly-footnote text-destructive">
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
        description={platformMode && !isEditing ? "请先选择所属公司。" : undefined}
        groups={formGroups}
        fields={formFields}
        values={values}
        onFieldChange={handleFieldChange}
        dirty={dirty}
        onCancel={closeForm}
        submitError={formError}
        onSave={handleSave}
        disableSubmit={!isEditing && formRequiresProjects && formProjectsState !== "ready"}
        renderField={(field, context) => {
          if (field.id === "tenant" && platformMode) {
            if (editing !== null) {
              const tenantName = editing.tenantName ??
                tenantOptions.find((tenant) => tenant.id === editing.tenantId)?.name
              return <Input id={context.fieldId} value={tenantName ?? "所属公司暂不可用"} readOnly />
            }
            return (
              <div className="space-y-1">
                <Select<string>
                  value={formTenantId.length === 0 ? "none" : formTenantId}
                  items={[
                    { value: "none", label: "请选择所属公司" },
                    ...createTenantOptions.map((tenant) => ({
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
                    className="w-full"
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
                    {createTenantOptions.map((tenant) => (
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
              fixedLevel={fixedLevel}
              loadRegions={api.listRegions}
              onChange={handleRegionChange}
            />
          ) : undefined
        }}
      >
        <div className="space-y-3">
          {formProjectsState === "loading" ? (
            <p className="ly-footnote text-muted-foreground">正在加载当前公司项目…</p>
          ) : null}
          {formProjectsState === "error" ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-input p-3 ly-footnote text-destructive"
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
          {projectSelectable ? (
            <fieldset className="space-y-2">
              <legend className="ly-body font-medium text-foreground">关联项目</legend>
              <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-input p-2">
                {projectOptionsMessage !== undefined ? (
                  <p className="ly-footnote text-muted-foreground">{projectOptionsMessage}</p>
                ) : formProjects.length === 0 ? (
                  <p className="ly-footnote text-muted-foreground">当前公司暂无可关联项目。</p>
                ) : (
                  formProjects.map((project) => (
                    <label key={project.id} className="flex items-center gap-2 ly-body">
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
            </fieldset>
          ) : null}
          {editing === null ? (
            <fieldset className="cspms-form-section space-y-3">
              <legend className="px-1 ly-body font-medium text-foreground">首联系人（可选）</legend>
              <p className="ly-footnote text-muted-foreground">
                填写姓名和联系电话可同时开通登录账号。请勾选该联系人可访问的项目。
              </p>
              {firstContactError !== undefined ? (
                <p role="alert" className="ly-footnote text-destructive">
                  {firstContactError}
                </p>
              ) : null}
              <Grid min={208} className="cspms-field-grid">
                <div className="space-y-1">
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
                <div className="space-y-1">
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
              </Grid>
              {!platformMode && (
                <div className="space-y-1">
                  <Label htmlFor="first-contact-password">首联系人初始密码</Label>
                  <Input
                    id="first-contact-password"
                    type="password"
                    autoComplete="new-password"
                    maxLength={256}
                    placeholder="至少 8 位，留空自动生成，首次登录须修改"
                    value={firstPassword}
                    onChange={(event) => {
                      setFirstPassword(event.currentTarget.value)
                      setFirstContactError(undefined)
                      setDirty(true)
                    }}
                  />
                </div>
              )}
              {formType === "contractor" ? null : (
                <fieldset className="space-y-2">
                  <legend className="ly-body font-medium text-foreground">首联系人访问权限</legend>
                  <div className="flex flex-wrap gap-4">
                    {[
                      { bit: 1, label: "首页" },
                      { bit: 2, label: "资料归档" },
                      { bit: 4, label: "事件提醒" },
                    ].map((option) => (
                      <label key={option.bit} className="flex items-center gap-2 ly-body">
                        <Checkbox
                          aria-label={`首联系人访问权限 ${option.label}`}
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
                <legend className="ly-body font-medium text-foreground">首联系人项目</legend>
                {!platformMode && tab !== "authority" && firstContactProjects.length > 0 && (
                  <Button type="button" size="sm" variant="outline" onClick={() => {
                    setFirstContactProjectIds(firstContactProjects.map((item) => item.id))
                    setDirty(true)
                  }}>授权全部已选项目</Button>
                )}
                <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-input p-2">
                  {projectOptionsMessage !== undefined ? (
                    <p className="ly-footnote text-muted-foreground">{projectOptionsMessage}</p>
                  ) : firstContactProjects.length === 0 ? (
                    <p className="ly-footnote text-muted-foreground">
                      {formProjects.length === 0 ? "当前公司暂无可选项目。" : "请先在上方选择关联项目。"}
                    </p>
                  ) : (
                    firstContactProjects.map((project) => (
                      <label key={project.id} className="flex items-center gap-2 ly-body">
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
          {!isEditing ? (
            <>
              <div className="cspms-form-section flex items-center justify-between">
                <span className="ly-body">启用该单位</span>
                <Switch
                  aria-label="启用该单位"
                  checked={formActive}
                  onCheckedChange={(checked) => {
                    setFormActive(checked)
                    setDirty(true)
                  }}
                />
              </div>
              <p className="ly-footnote text-muted-foreground">
                停用后该单位所有联系人账号会立即退出登录；重新启用不会自动恢复联系人账号与项目岗位。
              </p>
            </>
          ) : null}
        </div>
      </FormDialog>

      <Dialog
        open={deactivateTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deactivating) {
            setDeactivateTarget(null)
            setDeactivateError(undefined)
          }
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>停用参建单位？</DialogTitle>
            <DialogDescription>
              停用「{deactivateTarget?.name ?? ""}」后该单位所有联系人账号会立即退出登录；重新启用不会自动恢复联系人账号与项目岗位。
            </DialogDescription>
          </DialogHeader>
          {deactivateError ? (
            <p role="alert" className="ly-footnote text-destructive">
              {deactivateError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deactivating}
              onClick={() => {
                setDeactivateTarget(null)
                setDeactivateError(undefined)
              }}
            >
              取消
            </Button>
            <Button loading={deactivating} variant="default" onClick={() => void confirmDeactivate()}>
              确认停用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteTarget(null)
            setDeleteError(undefined)
          }
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>删除参建单位？</DialogTitle>
            <DialogDescription>
              仅在没有联系人账号、项目成员和施工人员引用时可删除；删除后「{deleteTarget?.name ?? ""}」不再出现在列表与选项中。
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p role="alert" className="ly-footnote text-destructive">
              {deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => {
                setDeleteTarget(null)
                setDeleteError(undefined)
              }}
            >
              取消
            </Button>
            <Button loading={deleting} variant="default" onClick={() => void confirmDelete()}>
              确认删除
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
