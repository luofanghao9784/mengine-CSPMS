import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { DetailGrid } from "@/components/business/detail-grid"
import { FilterSelect } from "@/components/list/filter-select"
import { Grid, SearchField, Section, Toolbar } from "@lanyun/ui"
import { PageHelp } from "@/components/ui/popover"
import { formatLocalDateTime } from "@/lib/local-date-time"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Eye, KeyRound, Pencil, Plus, Trash2 } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { BatchBar, ListPage } from "@/components/list"
import type { ListColumn } from "@/components/list"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { createCompanyMembersApi } from "./company-members-api"
import type {
  CompanyMemberApiError,
  CompanyMemberDetail,
  CompanyMemberProfileUpdateInput,
  CompanyMemberRoleCode,
  CompanyMemberRoleOption,
  CompanyMemberRow,
  CompanyMembersApi,
  CompanyMembersViewer,
  CompanyMemberStatus,
} from "./types"

const ROLE_OPTIONS: readonly { value: CompanyMemberRoleCode; label: string }[] = [
  { value: "company_special", label: "特殊用户" },
  { value: "company_user", label: "普通用户" },
  { value: "company_readonly", label: "只读用户" },
]

/** 可分配角色：只有主管理员的下拉里才出现「公司管理员」。 */
export function roleOptionsFor(isOwner: boolean): readonly { value: CompanyMemberRoleCode; label: string }[] {
  return isOwner ? [...ROLE_OPTIONS, { value: "company_admin", label: "公司管理员" }] : ROLE_OPTIONS
}

const ROLE_FILTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "all", label: "全部角色" },
  { value: "company_admin", label: "公司管理员" },
  ...ROLE_OPTIONS,
]

const STATUS_FILTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "启用" },
  { value: "inactive", label: "停用" },
]

const CREATE_FIELDS: FormDialogField[] = [
  { id: "phone", groupId: "account", label: "电话", required: true, placeholder: "11 位手机号" },
  {
    id: "name",
    groupId: "account",
    label: "姓名",
    required: true,
    requiredMessage: "请填写真实姓名",
  },
]

const EMPTY_CREATE_VALUES: FormDialogValues = { phone: "", name: "" }

const PROFILE_FIELDS: FormDialogField[] = [
  { id: "name", groupId: "profile", label: "姓名", required: true, placeholder: "成员姓名" },
  { id: "phone", groupId: "profile", label: "手机号", placeholder: "不修改请留空；填写则替换为新号码" },
]

const EMPTY_PROFILE_VALUES: FormDialogValues = { name: "", phone: "" }

export interface CompanyMembersPageProps {
  canManage: boolean
  api?: CompanyMembersApi
  pageSize?: number
}

export function validateMemberCreate(values: FormDialogValues): string | null {
  const phone = values.phone?.trim() ?? ""
  if (phone.length < 3 || phone.length > 20) {
    return "电话长度需在 3–20 位"
  }
  return null
}

/** 新手机号只允许数字与常见分隔符；`x`/`X`、全角 `＊`、半角 `*` 等都视为粘贴的掩码。 */
const PHONE_NUMBER_PATTERN = /^[0-9+\-() ]+$/u

function isMaskedPhoneInput(phone: string): boolean {
  return !PHONE_NUMBER_PATTERN.test(phone) || !/[0-9]/u.test(phone)
}

export function validateMemberProfile(values: FormDialogValues): string | null {
  const name = values.name?.trim() ?? ""
  if (name.length === 0) return "请填写姓名"
  if (name.length > 50) return "姓名长度需在 1–50 位"

  const phone = values.phone?.trim() ?? ""
  if (phone.length > 0) {
    if (isMaskedPhoneInput(phone)) return "请填写新手机号，不要提交掩码"
    if (phone.length < 3 || phone.length > 20) return "手机号长度需在 3–20 位"
  }

  return null
}

/** 锁定规则与改角色/重置入口保持一致：自己、主管理员、非主管理员视角下的公司管理员。 */
function isMemberRowLocked(row: CompanyMemberRow, viewerIsOwner: boolean): boolean {
  return row.isSelf || row.isOwner || (!viewerIsOwner && row.roleCode === "company_admin")
}

/** 错误文案优先用接口返回；已知业务码给出固定提示，避免把撞号信息扩散成他租户资料。 */
function profileErrorMessage(error: CompanyMemberApiError): string {
  if (error.code === "MEMBER_PHONE_EXISTS") return "手机号已存在"
  if (error.code === "MEMBER_UPDATE_CONFLICT") return "成员资料已被修改，请刷新后重试"
  if (error.code === "CANNOT_MODIFY_OWNER") return error.message || "不能编辑主管理员的资料"
  return error.message || "保存失败，请稍后重试"
}

/** 删除接口的已知业务码给固定中文提示；未知错误保留服务端文案。 */
function deleteErrorMessage(error: CompanyMemberApiError): string {
  if (error.code === "MEMBER_ALREADY_INACTIVE") return "该成员已停用或已删除"
  if (error.code === "CANNOT_MODIFY_SELF") return "不能删除自己"
  if (error.code === "CANNOT_MODIFY_OWNER") return "不能删除主管理员"
  if (error.code === "FORBIDDEN") return error.message || "无权删除该成员"
  return error.message || "删除失败，请稍后重试"
}

function formatAddedAt(value: string): string {
  return formatLocalDateTime(value)
}

function statusLabel(status: CompanyMemberStatus): string {
  return status === "active" ? "启用" : "停用"
}

function optionLabel(options: readonly { value: string; label: string }[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value
}

export function CompanyMembersPage({ canManage, api: injectedApi, pageSize = 10 }: CompanyMembersPageProps) {
  const api = useMemo(() => injectedApi ?? createCompanyMembersApi(), [injectedApi])

  const [nameInput, setNameInput] = useState("")
  const [roleFilter, setRoleFilter] = useState("all")
  const [statusFilter, setStatusFilter] = useState("all")
  const [applied, setApplied] = useState({ name: "", role: "all", status: "all" })
  const [page, setPage] = useState(1)

  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [rows, setRows] = useState<CompanyMemberRow[]>([])
  const [total, setTotal] = useState(0)
  const [viewer, setViewer] = useState<CompanyMembersViewer>({ isOwner: false, canManage: false })
  /** 角色列表接口：成功时以下拉数据为准；失败时筛选项回退本地常量，下拉仍按 isOwner 收敛。 */
  const [roleRecords, setRoleRecords] = useState<readonly CompanyMemberRoleOption[] | null>(null)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)

  const [createOpen, setCreateOpen] = useState(false)
  const [createValues, setCreateValues] = useState<FormDialogValues>(EMPTY_CREATE_VALUES)
  const [createRole, setCreateRole] = useState<CompanyMemberRoleCode>("company_user")
  const [createActive, setCreateActive] = useState(true)
  const [createError, setCreateError] = useState<string | undefined>(undefined)
  const [createDirty, setCreateDirty] = useState(false)
  /**
   * F-95f：新建成员的电子签名只保留 1 个待上传文件，点「保存」创建成功后才 PUT。
   * 与成员资料对话框分开存放，打开「添加账号」时清空，避免带入刚才编辑的签名。
   */
  const [createSignatureFile, setCreateSignatureFile] = useState<File | null>(null)
  const [createSignatureFileUrl, setCreateSignatureFileUrl] = useState<string | null>(null)
  const createSignatureInputRef = useRef<HTMLInputElement | null>(null)

  const [pendingActive, setPendingActive] = useState<{ row: CompanyMemberRow; active: boolean } | null>(null)
  const [pendingBusy, setPendingBusy] = useState(false)

  const [pendingReset, setPendingReset] = useState<CompanyMemberRow | null>(null)
  const [resetBusy, setResetBusy] = useState(false)

  /** 单条删除：只有后端 `canDelete === true` 的行才会出现入口。 */
  const [pendingDelete, setPendingDelete] = useState<CompanyMemberRow | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const selectedMembers = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows])
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [batchDeleteBusy, setBatchDeleteBusy] = useState(false)
  const [batchDeleteError, setBatchDeleteError] = useState<string | undefined>(undefined)
  const [batchDeleteNotice, setBatchDeleteNotice] = useState<string | undefined>(undefined)
  /** 一次性口令只保存在这个对话框状态里，关闭即丢弃，不写列表、不落任何存储。 */
  const [oneTimeCredential, setOneTimeCredential] = useState<
    { name: string; temporaryPassword: string; signatureError?: string } | null
  >(null)
  const [actionNotice, setActionNotice] = useState<string | undefined>(undefined)

  /** 详情/编辑对话框：打开时先 GET，关闭即丢弃表单输入；请求用序号防止过期响应回填。 */
  const [profileTarget, setProfileTarget] = useState<CompanyMemberRow | null>(null)
  const [profileState, setProfileState] = useState<"idle" | "loading" | "ready" | "error">("idle")
  const [profileDetail, setProfileDetail] = useState<CompanyMemberDetail | null>(null)
  const [profileValues, setProfileValues] = useState<FormDialogValues>(EMPTY_PROFILE_VALUES)
  const [profileDirty, setProfileDirty] = useState(false)
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileError, setProfileError] = useState<string | undefined>(undefined)
  /** 并发冲突后不再用旧 `updatedAt` 提交，必须关闭重开重新读详情。 */
  const [profileStale, setProfileStale] = useState(false)
  const profileRequestRef = useRef(0)

  /**
   * F-95e 电子签名：只保留 1 个待上传文件，再选即替换；点「保存」才 PUT。
   * 预览优先用本地文件，否则用带权限接口取回的 blob；不设 accept、不做类型/大小校验。
   */
  const [signatureFile, setSignatureFile] = useState<File | null>(null)
  const [signatureFileUrl, setSignatureFileUrl] = useState<string | null>(null)
  const [signatureExistingUrl, setSignatureExistingUrl] = useState<string | null>(null)
  const [signatureExistingError, setSignatureExistingError] = useState<string | undefined>(undefined)
  const [signatureRemoveExisting, setSignatureRemoveExisting] = useState(false)
  const signatureInputRef = useRef<HTMLInputElement | null>(null)

  const [viewOnly, setViewOnly] = useState(false)
  const profileReadOnly = viewOnly || (profileTarget !== null && isMemberRowLocked(profileTarget, viewer.isOwner))
  /**
   * F-95e：签名预览只需要查看权（详情接口已鉴权）；写控件用详情返回的
   * `canEditProfile`，与后端资料编辑同一套锁定规则。保留既有 `profileReadOnly`
   * 对「自己」的 UI 锁定，防止打开只读详情时误出现写入口。
   */
  const canEditSignature = profileDetail?.canEditProfile === true && !profileReadOnly
  const existingSignatureMemberId =
    profileDetail?.hasSignature === true ? profileDetail.id : null

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  const canManageActions = canManage && viewer.canManage

  const deletableSelectedIds = useMemo(
    () =>
      [...selectedIds].filter((id) => selectedMembers.get(id)?.canDelete === true),
    [selectedIds, selectedMembers],
  )
  const skippedSelectedCount = selectedIds.size - deletableSelectedIds.length

  const closeProfile = useCallback(() => {
    profileRequestRef.current += 1
    setProfileTarget(null)
    setProfileState("idle")
    setProfileDetail(null)
    setProfileValues(EMPTY_PROFILE_VALUES)
    setProfileDirty(false)
    setProfileSaving(false)
    setProfileError(undefined)
    setProfileStale(false)
    setSignatureFile(null)
    setSignatureFileUrl(null)
    setSignatureExistingUrl(null)
    setSignatureExistingError(undefined)
    setSignatureRemoveExisting(false)
  }, [])

  const openProfile = useCallback(
    (row: CompanyMemberRow, readOnly = false) => {
      if (!canManage || !viewer.canManage) return
      const requestId = profileRequestRef.current + 1
      profileRequestRef.current = requestId
      setViewOnly(readOnly)
      setProfileTarget(row)
      setProfileState("loading")
      setProfileDetail(null)
      setProfileValues(EMPTY_PROFILE_VALUES)
      setProfileDirty(false)
      setProfileSaving(false)
      setProfileError(undefined)
      setProfileStale(false)
      setSignatureFile(null)
      setSignatureFileUrl(null)
      setSignatureExistingUrl(null)
      setSignatureExistingError(undefined)
      setSignatureRemoveExisting(false)
      void (async () => {
        try {
          const result = await api.get(row.id)
          if (profileRequestRef.current !== requestId) return
          if (!result.ok) {
            setProfileState("error")
            setProfileError(profileErrorMessage(result.error))
            return
          }
          setProfileDetail(result.data)
          setProfileValues({
            name: result.data.name,
            phone: "",
          })
          setProfileState("ready")
        } catch (error) {
          if (profileRequestRef.current !== requestId) return
          setProfileState("error")
          setProfileError(error instanceof Error ? error.message : "成员详情加载失败")
        }
      })()
    },
    [api, canManage, viewer.canManage],
  )

  /** 待上传文件的本地预览；替换/关闭时释放旧 object URL。 */
  useEffect(() => {
    if (signatureFile === null) {
      setSignatureFileUrl(null)
      return
    }
    const url = URL.createObjectURL(signatureFile)
    setSignatureFileUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [signatureFile])

  /** 已有签名通过带 Authorization 头的接口取 blob 预览；不把令牌拼进 URL。 */
  useEffect(() => {
    if (existingSignatureMemberId === null || signatureRemoveExisting || signatureFile !== null) {
      setSignatureExistingUrl(null)
      setSignatureExistingError(undefined)
      return
    }
    let cancelled = false
    let createdUrl: string | null = null
    setSignatureExistingError(undefined)
    void (async () => {
      try {
        const result = await api.getSignature(existingSignatureMemberId)
        if (cancelled) return
        if (!result.ok) {
          setSignatureExistingError(result.error.message || "电子签名预览加载失败")
          return
        }
        createdUrl = URL.createObjectURL(result.data.blob)
        setSignatureExistingUrl(createdUrl)
      } catch (error) {
        if (cancelled) return
        setSignatureExistingError(error instanceof Error ? error.message : "电子签名预览加载失败")
      }
    })()
    return () => {
      cancelled = true
      if (createdUrl !== null) URL.revokeObjectURL(createdUrl)
    }
  }, [api, existingSignatureMemberId, signatureRemoveExisting, signatureFile])

  /** 新建成员待上传文件的本地预览；取消、重开或创建完成后释放旧 object URL。 */
  useEffect(() => {
    if (createSignatureFile === null) {
      setCreateSignatureFileUrl(null)
      return
    }
    const url = URL.createObjectURL(createSignatureFile)
    setCreateSignatureFileUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [createSignatureFile])

  const clearCreateSignature = () => {
    setCreateSignatureFile(null)
    setCreateSignatureFileUrl(null)
  }

  /** 只保留 1 张：再选一张直接替换，不上传、不校验类型/大小。 */
  const chooseCreateSignatureFile = (file: File | null) => {
    if (file === null) return
    setCreateSignatureFile(file)
  }

  const removeCreateSignature = () => {
    setCreateSignatureFile(null)
  }

  const chooseSignatureFile = (file: File | null) => {
    if (file === null) return
    // 只保留 1 张：再选一张直接替换，不上传、不校验类型/大小。
    setSignatureFile(file)
    setSignatureRemoveExisting(false)
    setSignatureExistingError(undefined)
  }

  const removeSignature = () => {
    // 先清掉待上传文件；打开详情时已有签名则必须标记待删除。
    // 否则「先选替换文件、再点删除」只会撤销这次更换，保存时不发 DELETE，旧签名仍在。
    setSignatureFile(null)
    if (profileDetail?.hasSignature === true) {
      setSignatureRemoveExisting(true)
    }
  }

  const submitProfile = async (values: FormDialogValues): Promise<boolean> => {
    if (profileTarget === null || profileDetail === null || profileStale) return false
    if (profileDetail.updatedAt.length === 0) {
      setProfileError("成员详情缺少更新时间，请关闭后重新打开")
      return false
    }
    const validation = validateMemberProfile(values)
    if (validation !== null) {
      setProfileError(validation)
      return false
    }
    const phone = values.phone?.trim() ?? ""
    const input: CompanyMemberProfileUpdateInput = {
      name: values.name?.trim() ?? "",
      updatedAt: profileDetail.updatedAt,
      // 详情只有掩码手机号：只有用户真的输入了新号码才提交 phone。
      ...(phone.length > 0 ? { phone } : {}),
    }
    setProfileSaving(true)
    setProfileError(undefined)
    const result = await api.updateProfile(profileTarget.id, input)
    if (!result.ok) {
      setProfileSaving(false)
      setProfileError(profileErrorMessage(result.error))
      if (result.error.code === "MEMBER_UPDATE_CONFLICT") setProfileStale(true)
      return false
    }
    // 资料已保存：回填新的 updatedAt，签名失败后重试不会因为并发标记被拦住。
    setProfileDetail(result.data)
    setProfileDirty(false)

    const signatureChanged = signatureRemoveExisting || signatureFile !== null
    if (signatureChanged) {
      // 先 PUT/DELETE 签名，成功后才提示整体保存成功；失败时资料仍在，错误明确展示。
      // 已标记删除时只发一次 DELETE（不再 PUT 替换文件）；只有本地选择被撤销时不发任何签名请求。
      const signatureResult = signatureRemoveExisting
        ? await api.removeSignature(profileTarget.id)
        : signatureFile !== null
          ? await api.uploadSignature(profileTarget.id, signatureFile)
          : null
      if (signatureResult !== null && !signatureResult.ok) {
        setProfileSaving(false)
        setProfileError(
          `资料已保存，但电子签名${signatureRemoveExisting ? "删除" : "上传"}失败：` +
            `${signatureResult.error.message || "请稍后重试"}`,
        )
        reload()
        return false
      }
    }
    setProfileSaving(false)
    closeProfile()
    setActionNotice(signatureChanged ? "成员资料与电子签名已保存。" : "成员资料已保存。")
    reload()
    return true
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const result = await api.listRoles()
        if (cancelled) return
        setRoleRecords(result.ok ? [...result.data.roles] : null)
      } catch {
        if (!cancelled) setRoleRecords(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [api])

  useEffect(() => {
    let cancelled = false
    setLoadState("loading")
    setLoadError(undefined)
    const run = async () => {
      try {
        const result = await api.list({
          page,
          pageSize,
          ...(applied.name.length > 0 ? { name: applied.name } : {}),
          ...(applied.role !== "all" ? { roleCode: applied.role } : {}),
          ...(applied.status !== "all" ? { status: applied.status as CompanyMemberStatus } : {}),
        })
        if (cancelled) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(result.error.message)
          return
        }
        const currentIds = new Set(result.data.items.map((row) => row.id))
        setSelectedIds((previous) => new Set([...previous].filter((id) => currentIds.has(id))))
        setRows([...result.data.items])
        setTotal(result.data.total)
        setViewer(result.data.viewer)
        setLoadState(result.data.items.length === 0 ? "empty" : "ready")
      } catch (error) {
        if (cancelled) return
        setLoadState("error")
        setLoadError(error instanceof Error ? error.message : "列表加载失败")
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [api, applied, page, pageSize, reloadKey])

  const applyFilters = () => {
    setSelectedIds(new Set())
    setApplied({ name: nameInput.trim(), role: roleFilter, status: statusFilter })
    setPage(1)
  }

  const resetFilters = () => {
    setNameInput("")
    setRoleFilter("all")
    setStatusFilter("all")
    setSelectedIds(new Set())
    setApplied({ name: "", role: "all", status: "all" })
    setPage(1)
  }

  const filterRoleOptions = useMemo<readonly { value: string; label: string }[]>(() => {
    if (roleRecords === null) return ROLE_FILTER_OPTIONS
    return [
      { value: "all", label: "全部角色" },
      ...roleRecords.map((role) => ({ value: role.code, label: role.name })),
    ]
  }, [roleRecords])

  /**
   * 可提交下拉只取接口 `assignable=true` 的项；接口失败时回退到本地常量，
   * 但仍然按 `viewer.isOwner` 收敛，绝不把「公司管理员」开放给非主管理员。
   */
  const assignableRoles = useMemo(() => {
    if (roleRecords !== null) {
      return roleRecords
        .filter((role) => role.assignable)
        .map((role) => ({ value: role.code, label: role.name }))
    }
    return roleOptionsFor(viewer.isOwner)
  }, [roleRecords, viewer.isOwner])

  const changeRole = async (row: CompanyMemberRow, roleCode: CompanyMemberRoleCode) => {
    setActionError(undefined)
    const result = await api.setRole(row.id, roleCode)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    reload()
  }

  const confirmSetActive = async () => {
    if (pendingActive === null || pendingBusy) return
    setPendingBusy(true)
    setActionError(undefined)
    const result = await api.setActive(pendingActive.row.id, pendingActive.active)
    setPendingBusy(false)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    setPendingActive(null)
    reload()
  }

  const openCreate = () => {
    setCreateValues(EMPTY_CREATE_VALUES)
    const preferred = assignableRoles.find((option) => option.value === "company_user")
    setCreateRole(preferred?.value ?? assignableRoles[0]?.value ?? "company_user")
    setCreateActive(true)
    setCreateError(undefined)
    setCreateDirty(false)
    // 每次打开都从空签名开始，绝不带上刚才编辑某成员时的待上传/已有签名。
    clearCreateSignature()
    setCreateOpen(true)
  }

  const submitCreate = async (values: FormDialogValues) => {
    setCreateError(undefined)
    setActionNotice(undefined)
    setActionError(undefined)
    const validation = validateMemberCreate(values)
    if (validation !== null) {
      setCreateError(validation)
      return false
    }
    if (values.initialPassword && values.initialPassword.trim().length < 8) {
      setCreateError("初始密码至少 8 位")
      return false
    }
    const signatureFileToUpload = createSignatureFile
    const result = await api.create({
      ...(values.initialPassword ? { initialPassword: values.initialPassword } : {}),
      phone: values.phone?.trim() ?? "",
      name: values.name?.trim() ?? "",
      roleCode: createRole,
      isActive: createActive,
    })
    if (!result.ok) {
      setCreateError(result.error.message)
      return false
    }
    // 成员已创建：同一确认动作里再上传签名；失败不回滚成员，也不吞掉一次性口令。
    let signatureFailure: string | undefined
    if (signatureFileToUpload !== null) {
      try {
        const signatureResult = await api.uploadSignature(result.data.id, signatureFileToUpload)
        if (!signatureResult.ok) {
          signatureFailure = signatureResult.error.message || "请稍后重试"
        }
      } catch (error) {
        // 网络异常也算签名未保存；成员已经创建，必须把真实原因展示出来。
        signatureFailure = error instanceof Error ? error.message : "请稍后重试"
      }
    }
    setCreateOpen(false)
    setCreateValues(EMPTY_CREATE_VALUES)
    clearCreateSignature()
    setCreateError(undefined)
    setCreateDirty(false)
    if (result.data.temporaryPassword !== undefined) {
      setOneTimeCredential({
        name: result.data.name,
        temporaryPassword: result.data.temporaryPassword,
        ...(signatureFailure !== undefined ? { signatureError: signatureFailure } : {}),
      })
    } else {
      setActionNotice(result.data.customCredentialSet
        ? "成员已创建，首次登录须修改密码。"
        : "已加入本公司，沿用该账号原密码。")
    }
    if (signatureFailure !== undefined) {
      setActionError(
        `成员「${result.data.name}」已创建，但电子签名上传失败：${signatureFailure}，签名未保存。`,
      )
    } else if (signatureFileToUpload !== null) {
      setActionNotice("成员已创建，电子签名已保存。")
    }
    reload()
    return true
  }

  const confirmReset = async () => {
    if (pendingReset === null) return
    setResetBusy(true)
    setActionError(undefined)
    setActionNotice(undefined)
    const result = await api.resetPassword(pendingReset.id)
    setResetBusy(false)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    setOneTimeCredential({
      name: pendingReset.name,
      temporaryPassword: result.data.temporaryPassword,
    })
    setPendingReset(null)
    reload()
  }

  const openDelete = useCallback(
    (row: CompanyMemberRow) => {
      if (!canManageActions || row.canDelete !== true) return
      setActionError(undefined)
      setActionNotice(undefined)
      setDeleteError(undefined)
      setPendingDelete(row)
    },
    [canManageActions],
  )

  const confirmDelete = async () => {
    if (pendingDelete === null) return
    setDeleteBusy(true)
    setDeleteError(undefined)
    setActionError(undefined)
    const result = await api.remove(pendingDelete.id)
    setDeleteBusy(false)
    if (!result.ok) {
      setDeleteError(deleteErrorMessage(result.error))
      return
    }
    setPendingDelete(null)
    setSelectedIds((previous) => {
      const next = new Set(previous)
      next.delete(pendingDelete.id)
      return next
    })
    setActionNotice(`已删除「${pendingDelete.name}」，其登录已失效并从全部项目移出。`)
    reload()
  }

  const openBatchDelete = () => {
    if (!canManageActions || deletableSelectedIds.length === 0) return
    setActionError(undefined)
    setActionNotice(undefined)
    setBatchDeleteError(undefined)
    setBatchDeleteNotice(undefined)
    setBatchDeleteOpen(true)
  }

  const confirmBatchDelete = async () => {
    if (deletableSelectedIds.length === 0) {
      // 零可删项绝不发请求；保留对话框让用户看到原因。
      setBatchDeleteNotice("所选成员均不可删除，未发送请求。")
      setBatchDeleteError(undefined)
      return
    }
    setBatchDeleteBusy(true)
    setBatchDeleteError(undefined)
    setActionError(undefined)
    setBatchDeleteNotice(undefined)
    const result = await api.batchDelete(deletableSelectedIds)
    setBatchDeleteBusy(false)
    if (!result.ok) {
      setBatchDeleteError(result.error.message || "批量删除失败，请稍后再试")
      return
    }
    const succeeded = result.data.results.filter((item) => item.ok)
    const failed = result.data.results.filter((item) => !item.ok)
    setBatchDeleteOpen(false)
    setSelectedIds(new Set())
    setActionNotice(
      `批量删除完成：成功 ${succeeded.length} 项${failed.length > 0 ? `，失败 ${failed.length} 项` : ""}。`,
    )
    if (failed.length > 0) {
      setActionError(
        failed
          .map((item) => `${selectedMembers.get(item.id)?.name ?? "未找到成员"}：${item.message ?? "删除失败"}`)
          .join("；"),
      )
    }
    reload()
  }

  const columns = useMemo<ListColumn<CompanyMemberRow>[]>(() => {
    const base: ListColumn<CompanyMemberRow>[] = [
      { id: "name", header: "员工姓名", render: (row) => row.name },
      {
        id: "role",
        header: "员工角色",
        className: "w-24",
        render: (row) => canManageActions && !isMemberRowLocked(row, viewer.isOwner) ? (
          <Select
            value={row.roleCode}
            onValueChange={(value) => {
              if (value !== null) void changeRole(row, value as CompanyMemberRoleCode)
            }}
          >
            <SelectTrigger size="sm" aria-label={`修改 ${row.name} 的角色`} className="w-24">
              <SelectValue>{optionLabel(assignableRoles, row.roleCode)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {assignableRoles.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : row.roleName,
      },
      { id: "status", header: "状态", className: "w-20", render: (row) => <StatusTag status={statusLabel(row.status)} /> },
      { id: "phone", header: "联系方式", className: "tnum", render: (row) => row.phoneMasked },
      { id: "createdAt", header: "添加时间", className: "whitespace-nowrap ly-num ly-r text-right", render: (row) => formatAddedAt(row.createdAt) },
    ]
    if (!canManageActions) {
      return base
    }
    return [
      ...base,
      {
        id: "actions",
        header: "操作",
        className: "w-20",
        render: (row) => {
          const locked = isMemberRowLocked(row, viewer.isOwner)
          if (locked) {
            return (
              <Button
                size="xs"
                variant="outline"
                aria-label={`查看 ${row.name} 的资料`}
                onClick={() => openProfile(row)}
              >
                <Eye className="size-3.5" aria-hidden="true" />
                详情
              </Button>
            )
          }
          return (
            <ActionMenu>
              <Button
                size="xs"
                variant="outline"
                aria-label={`编辑 ${row.name} 的资料`}
                onClick={() => openProfile(row)}
              >
                <Pencil className="size-3.5" aria-hidden="true" />
                编辑
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setActionError(undefined)
                  setPendingActive({ row, active: row.status !== "active" })
                }}
              >
                {row.status === "active" ? <span className="text-destructive">停用</span> : "启用"}
              </Button>
              <Button
                size="xs"
                variant="outline"
                aria-label={`重置 ${row.name} 的密码`}
                onClick={() => {
                  setActionError(undefined)
                  setActionNotice(undefined)
                  setPendingReset(row)
                }}
              >
                <KeyRound className="size-3.5" aria-hidden="true" />
                重置密码
              </Button>
              {row.canDelete === true ? (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={`删除 ${row.name}`}
                  onClick={() => openDelete(row)}
                >
                  <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                  删除
                </Button>
              ) : null}
            </ActionMenu>
          )
        },
      },
    ]
  }, [assignableRoles, canManageActions, openDelete, openProfile, viewer.isOwner])

  const filters = (
    <div className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <Toolbar className="page-toolbar"
        actions={<>
          <PageHelp>管理本公司内部员工账号与角色。</PageHelp>
          {canManage ? (
            <div className="flex items-center gap-2">
              <Button onClick={openCreate}>
                <Plus aria-hidden="true" />
                添加账号
              </Button>
            </div>
          ) : null}
        </>}
      >
        <div className="space-y-1">
          <Label htmlFor="member-role-filter">员工角色</Label>
          <FilterSelect
            id="member-role-filter"
            className="w-36"
            value={roleFilter}
            onValueChange={(value) => {
              if (value !== null) setRoleFilter(value)
            }}
            options={filterRoleOptions}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="member-status-filter">状态</Label>
          <FilterSelect
            id="member-status-filter"
            className="w-32"
            value={statusFilter}
            onValueChange={(value) => {
              if (value !== null) setStatusFilter(value)
            }}
            options={STATUS_FILTER_OPTIONS}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="member-name-filter">员工姓名</Label>
          <SearchField aria-label={undefined}
            id="member-name-filter"
            value={nameInput}
            placeholder="搜索员工姓名"
            className="w-48"
            onChange={(event) => setNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) applyFilters()
            }}
          />
        </div>
        <FilterActions onQuery={applyFilters} onReset={resetFilters} />
      </Toolbar>
      {actionError && pendingActive === null && pendingReset === null ? (
        <p role="alert" className="ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}
      {actionNotice ? (
        <p role="status" className="ly-footnote text-muted-foreground">
          {actionNotice}
        </p>
      ) : null}
    </div>
  )

  const profileDescription =
    profileDetail === null
      ? ""
      : `${profileDetail.roleName} · ` +
        `${statusLabel(profileDetail.status)} · 添加时间 ${formatAddedAt(profileDetail.createdAt)} · ` +
        `手机号 ${profileDetail.phoneMasked}。` +
        (profileReadOnly
          ? "成员资料仅供查看。"
          : "手机号留空表示不修改。")

  /** 待上传文件优先；否则显示已有签名（已标记删除时不显示）。 */
  const signaturePreviewUrl =
    signatureFileUrl ?? (signatureRemoveExisting ? null : signatureExistingUrl)
  const signatureCanDelete =
    signatureFile !== null ||
    (profileDetail?.hasSignature === true && !signatureRemoveExisting)

  return (
    <div className="cspms-page cspms-members w-full">
      <h2 className="sr-only">公司成员</h2>

      <ListPage
        primaryColumn="name"
        loadState={loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize, onPageChange: setPage }}
        appliedFilters={{
          onClear: resetFilters,
          items: [
            {
              label: "角色",
              value: applied.role === "all" ? "" : optionLabel(filterRoleOptions, applied.role),
              remove: () => {
                setRoleFilter("all")
                setApplied({ ...applied, role: "all" })
                setPage(1)
                setSelectedIds(new Set())
              },
            },
            {
              label: "状态",
              value: applied.status === "all" ? "" : optionLabel(STATUS_FILTER_OPTIONS, applied.status),
              remove: () => {
                setStatusFilter("all")
                setApplied({ ...applied, status: "all" })
                setPage(1)
                setSelectedIds(new Set())
              },
            },
            {
              label: "姓名",
              value: applied.name,
              remove: () => {
                setNameInput("")
                setApplied({ ...applied, name: "" })
                setPage(1)
                setSelectedIds(new Set())
              },
            },
          ],
        }}
        filters={filters}
        onRowOpen={canManageActions ? (row) => openProfile(row, true) : undefined}
        selectable={canManageActions}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无公司成员"
      />
      <BatchBar
        selectedIds={selectedIds}
        onDeselectAll={() => setSelectedIds(new Set())}
        actions={[
          {
            id: "delete",
            label: "批量删除",
            visible: canManageActions,
            eligibleCount: deletableSelectedIds.length,
            disabledReason: deletableSelectedIds.length ? undefined : "所选对象不可删除",
            onAction: openBatchDelete,
          },
        ]}
      />

      <Dialog
        open={profileTarget !== null && profileState === "loading"}
        onOpenChange={(open) => {
          if (!open) closeProfile()
        }}
      >
        <DialogContent kind="message">
          <DialogHeader>
            <DialogTitle>成员资料</DialogTitle>
            <DialogDescription role="status">
              {`正在加载「${profileTarget?.name ?? ""}」的资料…`}
            </DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>

      <Dialog
        open={profileTarget !== null && profileState === "error"}
        onOpenChange={(open) => {
          if (!open) closeProfile()
        }}
      >
        <DialogContent kind="message">
          <DialogHeader>
            <DialogTitle>成员资料</DialogTitle>
            <DialogDescription>无法加载成员详情，资料保持原样。</DialogDescription>
          </DialogHeader>
          <p role="alert" className="ly-footnote text-destructive">
            {profileError}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={closeProfile}>
              关闭
            </Button>
            {profileTarget && canManageActions && (
              <Button onClick={() => openProfile(profileTarget, viewOnly)}>重试</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {profileState === "ready" && profileDetail !== null ? (
        <FormDialog
          open
          onOpenChange={(open) => {
            if (!open) closeProfile()
          }}
          title={profileReadOnly ? "成员详情" : "编辑成员资料"}
          description={profileReadOnly ? undefined : profileDescription}
          groups={profileReadOnly ? [] : [{ id: "profile", title: "资料信息" }]}
          fields={PROFILE_FIELDS}
          values={profileValues}
          dirty={profileDirty}
          onFieldChange={(fieldId, value) => {
            setProfileValues((previous) => ({ ...previous, [fieldId]: value }))
            setProfileDirty(true)
          }}
          onCancel={closeProfile}
          onDraft={() => undefined}
          submitError={profileError}
          onSave={submitProfile}
          readOnly={profileReadOnly}
          hideDraftAction
          disableSubmit={profileSaving || profileStale}
        >
          {profileReadOnly && (
            <Section title={profileValues.name} actions={<StatusTag status={statusLabel(profileDetail.status)} />}>
              <DetailGrid items={[
                { label: "角色", value: profileDetail.roleName },
                { label: "手机号", value: (
                  <input aria-label="手机号" className="w-full" disabled value={profileDetail.phoneMasked || "—"} />
                ) },
                { label: "添加时间", value: formatAddedAt(profileDetail.createdAt) },
              ]} />
            </Section>
          )}
          {profileDetail.hasSignature === true || canEditSignature ? (
            <div className="cspms-form-section space-y-2" data-testid="member-signature-field">
              <Label htmlFor="member-signature-input">电子签名</Label>
              {canEditSignature ? (
                <div className="flex items-start gap-3">
                  <div className="relative flex size-24 items-center justify-center overflow-hidden rounded-md border border-dashed bg-muted/40">
                    <button
                      type="button"
                      aria-label="上传电子签名"
                      className="absolute inset-0 flex items-center justify-center"
                      onClick={() => signatureInputRef.current?.click()}
                    >
                      {signaturePreviewUrl !== null ? (
                        <img
                          src={signaturePreviewUrl}
                          alt="电子签名预览"
                          className="size-full object-contain"
                        />
                      ) : (
                        <Plus className="size-5 text-muted-foreground" aria-hidden="true" />
                      )}
                    </button>
                    {/* 不设 accept：文件类型/大小完全由后端与既有基础设施决定，前端不校验。 */}
                    <input
                      ref={signatureInputRef}
                      id="member-signature-input"
                      type="file"
                      className="sr-only"
                      aria-label="选择电子签名文件"
                      onChange={(event) => {
                        const file = event.target.files?.[0] ?? null
                        chooseSignatureFile(file)
                        event.target.value = ""
                      }}
                    />
                  </div>
                  <div className="space-y-2">
                    <ActionMenu>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => signatureInputRef.current?.click()}
                      >
                        {signaturePreviewUrl !== null || signatureFile !== null ? "更换" : "选择文件"}
                      </Button>
                      {signatureCanDelete ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label="删除电子签名"
                          onClick={removeSignature}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                          删除
                        </Button>
                      ) : null}
                    </ActionMenu>
                    {signatureFile !== null ? (
                      <p className="ly-footnote text-muted-foreground">{signatureFile.name}</p>
                    ) : null}
                    {signatureExistingError !== undefined ? (
                      <p role="status" className="ly-footnote text-muted-foreground">
                        {signatureExistingError}
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="flex size-24 items-center justify-center overflow-hidden rounded-md border border-dashed bg-muted/40">
                  {signatureExistingUrl !== null ? (
                    <img
                      src={signatureExistingUrl}
                      alt="电子签名预览"
                      className="size-full object-contain"
                    />
                  ) : null}
                </div>
              )}
              {!canEditSignature && signatureExistingError !== undefined ? (
                <p role="status" className="ly-footnote text-muted-foreground">
                  {signatureExistingError}
                </p>
              ) : null}
            </div>
          ) : null}
        </FormDialog>
      ) : null}

      <FormDialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open) {
            setCreateValues(EMPTY_CREATE_VALUES)
            clearCreateSignature()
          }
        }}
        title="添加账号"
        description="新账号首次登录须改密。电话已存在时只追加成员关系，保留原账号资料和密码。"
        groups={[{ id: "account", title: "账号信息" }]}
        fields={CREATE_FIELDS}
        values={createValues}
        dirty={createDirty}
        onFieldChange={(fieldId, value) => {
          setCreateValues((previous) => ({ ...previous, [fieldId]: value }))
          setCreateDirty(true)
        }}
        onCancel={() => {
          setCreateValues(EMPTY_CREATE_VALUES)
          setCreateError(undefined)
          setCreateDirty(false)
          clearCreateSignature()
        }}
        submitError={createError}
        onSave={submitCreate}
      >
        <Grid min={220} className="cspms-field-grid cspms-form-section">
          <div className="col-span-full space-y-1">
            <Label htmlFor="member-create-password">初始密码</Label>
            <Input id="member-create-password" type="password" autoComplete="new-password"
              placeholder="至少 8 位，留空自动生成" maxLength={256}
              value={createValues.initialPassword ?? ""}
              onChange={(event) => {
                const initialPassword = event.currentTarget.value
                setCreateValues(previous => ({ ...previous, initialPassword }))
                setCreateDirty(true)
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="member-create-role">员工角色</Label>
            <Select
              value={createRole}
              onValueChange={(value) => {
                if (value !== null) setCreateRole(value as CompanyMemberRoleCode)
                setCreateDirty(true)
              }}
            >
              <SelectTrigger id="member-create-role" className="w-full">
                <SelectValue>{optionLabel(assignableRoles, createRole)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {assignableRoles.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="member-create-active">启用状态</Label>
            <Select
              value={createActive ? "active" : "inactive"}
              onValueChange={(value) => {
                setCreateActive(value === "active")
                setCreateDirty(true)
              }}
            >
              <SelectTrigger id="member-create-active" className="w-full">
                <SelectValue>{createActive ? "启用" : "停用"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">启用</SelectItem>
                <SelectItem value="inactive">停用</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </Grid>
        <div className="cspms-form-section space-y-2" data-testid="member-create-signature-field">
          <Label htmlFor="member-create-signature-input">电子签名</Label>
          <div className="flex items-start gap-3">
            <div className="relative flex size-24 items-center justify-center overflow-hidden rounded-md border border-dashed bg-muted/40">
              <button
                type="button"
                aria-label="上传电子签名"
                className="absolute inset-0 flex items-center justify-center"
                onClick={() => createSignatureInputRef.current?.click()}
              >
                {createSignatureFileUrl !== null ? (
                  <img
                    src={createSignatureFileUrl}
                    alt="电子签名预览"
                    className="size-full object-contain"
                  />
                ) : (
                  <Plus className="size-5 text-muted-foreground" aria-hidden="true" />
                )}
              </button>
              {/* 不设 accept：文件类型/大小完全由后端与既有基础设施决定，前端不校验。 */}
              <input
                ref={createSignatureInputRef}
                id="member-create-signature-input"
                type="file"
                className="sr-only"
                aria-label="选择电子签名文件"
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null
                  chooseCreateSignatureFile(file)
                  event.target.value = ""
                }}
              />
            </div>
            <div className="space-y-2">
              <ActionMenu>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => createSignatureInputRef.current?.click()}
                >
                  {createSignatureFileUrl !== null ? "更换" : "选择文件"}
                </Button>
                {createSignatureFile !== null ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="删除电子签名"
                    onClick={removeCreateSignature}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    删除
                  </Button>
                ) : null}
              </ActionMenu>
              {createSignatureFile !== null ? (
                <p className="ly-footnote text-muted-foreground">{createSignatureFile.name}</p>
              ) : null}
            </div>
          </div>
        </div>
      </FormDialog>

      <Dialog open={pendingActive !== null} onOpenChange={(open) => {
        if (!open && !pendingBusy) setPendingActive(null)
      }}>
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>{pendingActive?.active === false ? "停用成员" : "启用成员"}</DialogTitle>
            <DialogDescription>
              {pendingActive?.active === false
                ? `确认停用「${pendingActive.row.name}」？停用后该账号立即无法访问公司接口。`
                : `确认启用「${pendingActive?.row.name ?? ""}」？启用后需重新登录。`}
            </DialogDescription>
          </DialogHeader>
          {actionError && <p role="alert" className="ly-footnote text-destructive">{actionError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={pendingBusy} onClick={() => setPendingActive(null)}>
              取消
            </Button>
            <Button
              variant={pendingActive?.active === false ? "destructive" : "default"}
              loading={pendingBusy}
              onClick={() => {
                void confirmSetActive()
              }}
            >
              {pendingActive?.active === false ? "确认停用" : "确认启用"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingReset !== null} onOpenChange={(open) => {
        if (!open && !resetBusy) setPendingReset(null)
      }}>
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>重置密码</DialogTitle>
            <DialogDescription>
              {`确认重置「${pendingReset?.name ?? ""}」的密码？重置后该账号现有登录立即失效，` +
                "系统会生成一次性临时口令，且只显示一次；对方首次登录后必须修改密码。"}
            </DialogDescription>
          </DialogHeader>
          {actionError && <p role="alert" className="ly-footnote text-destructive">{actionError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={resetBusy} onClick={() => setPendingReset(null)}>
              取消
            </Button>
            <Button loading={resetBusy}
              onClick={() => {
                void confirmReset()
              }}
            >
              确认重置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => {
        if (!open && !deleteBusy) {
          setPendingDelete(null)
          setDeleteError(undefined)
        }
      }}>
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>删除成员</DialogTitle>
            <DialogDescription>
              {`确定要删除吗？将删除成员「${pendingDelete?.name ?? ""}」：删除后该账号在本公司停用、现有登录立即失效，` +
                "并从全部项目移出；此操作不可撤销。"}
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
              disabled={deleteBusy}
              onClick={() => {
                setPendingDelete(null)
                setDeleteError(undefined)
              }}
            >
              取消
            </Button>
            <Button loading={deleteBusy}
              variant="default"
              onClick={() => {
                void confirmDelete()
              }}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={batchDeleteOpen} onOpenChange={(open) => {
        if (!open && !batchDeleteBusy) {
          setBatchDeleteOpen(false)
          setBatchDeleteError(undefined)
          setBatchDeleteNotice(undefined)
        }
      }}>
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>批量删除成员</DialogTitle>
            <DialogDescription>
              {`已勾选 ${selectedIds.size} 名成员，其中 ${deletableSelectedIds.length} 名可删除。` +
                (skippedSelectedCount > 0
                  ? `不可删除的 ${skippedSelectedCount} 名（自己、主管理员或超出权限）将跳过，不会提交。`
                  : "") +
                "删除后这些账号在本公司停用、登录立即失效，并从全部项目移出；此操作不可撤销。"}
            </DialogDescription>
          </DialogHeader>
          {batchDeleteError ? (
            <p role="alert" className="ly-footnote text-destructive">
              {batchDeleteError}
            </p>
          ) : null}
          {batchDeleteNotice ? (
            <p role="status" className="ly-footnote text-muted-foreground">
              {batchDeleteNotice}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={batchDeleteBusy}
              onClick={() => {
                setBatchDeleteOpen(false)
                setBatchDeleteError(undefined)
                setBatchDeleteNotice(undefined)
              }}
            >
              取消
            </Button>
            <Button loading={batchDeleteBusy}
              variant="default"
              disabled={batchDeleteBusy || deletableSelectedIds.length === 0}
              onClick={() => {
                void confirmBatchDelete()
              }}
            >
              {`删除 ${deletableSelectedIds.length} 项`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={oneTimeCredential !== null} onOpenChange={(open) => {
        if (!open) setOneTimeCredential(null)
      }}>
        <DialogContent kind="message">
          <DialogHeader>
            <DialogTitle>临时口令（仅显示一次）</DialogTitle>
            <DialogDescription>
              {`请把下面的口令交给「${oneTimeCredential?.name ?? ""}」，关闭后无法再次查看。` +
                "对方首次登录时会被要求立即修改密码。"}
            </DialogDescription>
          </DialogHeader>
          {oneTimeCredential?.signatureError !== undefined ? (
            <p role="alert" className="ly-footnote text-destructive">
              {`成员「${oneTimeCredential.name}」已创建，但电子签名上传失败：` +
                `${oneTimeCredential.signatureError}，签名未保存。`}
            </p>
          ) : null}
          <p className="break-all rounded-md bg-muted px-3 py-2 font-mono ly-body" data-testid="one-time-password">
            {oneTimeCredential?.temporaryPassword}
          </p>
          <DialogFooter>
            <Button onClick={() => setOneTimeCredential(null)}>我已记录</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
