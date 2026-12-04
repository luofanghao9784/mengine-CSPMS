import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Plus, Search, Trash2 } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { ListPage } from "@/components/list"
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
  { id: "phone", groupId: "account", label: "电话", required: true, placeholder: "1990000xxxx" },
  {
    id: "name",
    groupId: "account",
    label: "姓名",
    required: true,
    requiredMessage: "用户添加失败,真实姓名未输入！",
    placeholder: "测试-成员",
  },
]

const EMPTY_CREATE_VALUES: FormDialogValues = { phone: "", name: "" }

/** 资料编辑字段：手机号留空表示不改；身份证后 6 位留空表示清除。 */
const PROFILE_FIELDS: FormDialogField[] = [
  { id: "name", groupId: "profile", label: "姓名", required: true, placeholder: "成员姓名" },
  { id: "phone", groupId: "profile", label: "手机号", placeholder: "不修改请留空；填写则替换为新号码" },
  {
    id: "idCardLast6",
    groupId: "profile",
    label: "身份证后 6 位",
    placeholder: "6 位数字，留空表示清除",
  },
]

const EMPTY_PROFILE_VALUES: FormDialogValues = { name: "", phone: "", idCardLast6: "" }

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

/** 资料编辑校验：仅姓名、新手机号与身份证后 6 位，拒绝完整证件号与掩码手机号。 */
export function validateMemberProfile(values: FormDialogValues): string | null {
  const name = values.name?.trim() ?? ""
  if (name.length === 0) return "请填写姓名"
  if (name.length > 50) return "姓名长度需在 1–50 位"

  const phone = values.phone?.trim() ?? ""
  if (phone.length > 0) {
    if (isMaskedPhoneInput(phone)) return "请填写新手机号，不要提交掩码"
    if (phone.length < 3 || phone.length > 20) return "手机号长度需在 3–20 位"
  }

  const idCardLast6 = values.idCardLast6?.trim() ?? ""
  if (idCardLast6.length > 0 && !/^[0-9]{6}$/u.test(idCardLast6)) {
    return "身份证后 6 位须为 6 位数字"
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
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString("zh-CN", { hour12: false })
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

  /**
   * 批量删除：`ListPage` 保留跨页勾选，因此不能用当前页 `rows` 反推可删项。
   * `selectedMembers` 记住每个已选成员的名称与 `canDelete`（成员出现在当前页时刷新，
   * 取消勾选时移除），确认文案与提交都按同一份集合计算。
   */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [selectedMembers, setSelectedMembers] = useState<Map<string, CompanyMemberRow>>(new Map())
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

  const profileReadOnly = profileTarget !== null && isMemberRowLocked(profileTarget, viewer.isOwner)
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

  /** 只把已勾选且 canDelete=true 的 id 交给批量接口；跨页勾选也按同一集合统计。 */
  const deletableSelectedIds = useMemo(
    () =>
      [...selectedIds].filter((id) => selectedMembers.get(id)?.canDelete === true),
    [selectedIds, selectedMembers],
  )
  const skippedSelectedCount = selectedIds.size - deletableSelectedIds.length

  /**
   * 同步已选成员的缓存：当前页出现的成员刷新名称与可删标记；取消勾选的 id 立即移除。
   * 不在当前页的已选成员保留上次在页面上读到的值，避免翻页后把可删项误判为不可删。
   */
  useEffect(() => {
    setSelectedMembers((previous) => {
      const next = new Map(previous)
      let changed = false
      for (const id of next.keys()) {
        if (!selectedIds.has(id)) {
          next.delete(id)
          changed = true
        }
      }
      for (const row of rows) {
        if (!selectedIds.has(row.id)) continue
        const before = previous.get(row.id)
        if (
          before === undefined ||
          before.canDelete !== row.canDelete ||
          before.name !== row.name
        ) {
          next.set(row.id, row)
          changed = true
        }
      }
      return changed ? next : previous
    })
  }, [rows, selectedIds])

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
    (row: CompanyMemberRow) => {
      if (!canManage || !viewer.canManage) return
      const requestId = profileRequestRef.current + 1
      profileRequestRef.current = requestId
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
            idCardLast6: result.data.idCardLast6 ?? "",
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
    const idCardLast6 = values.idCardLast6?.trim() ?? ""
    const input: CompanyMemberProfileUpdateInput = {
      name: values.name?.trim() ?? "",
      // 清空后提交 null，表示清除；未改时提交详情里的原值，不触碰手机号。
      idCardLast6: idCardLast6.length === 0 ? null : idCardLast6,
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
    setApplied({ name: nameInput.trim(), role: roleFilter, status: statusFilter })
    setPage(1)
  }

  const resetFilters = () => {
    setNameInput("")
    setRoleFilter("all")
    setStatusFilter("all")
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
    if (pendingActive === null) return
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
    const signatureFileToUpload = createSignatureFile
    const result = await api.create({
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
      setActionNotice("已加入本公司，沿用该账号原密码。")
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
          .map((item) => `${selectedMembers.get(item.id)?.name ?? item.id}：${item.message ?? "删除失败"}`)
          .join("；"),
      )
    }
    reload()
  }

  const columns = useMemo<ListColumn<CompanyMemberRow>[]>(() => {
    const base: ListColumn<CompanyMemberRow>[] = [
      { id: "employeeCode", header: "员工编号", className: "w-28", render: (row) => <span className="tnum">{row.employeeCode}</span> },
      { id: "name", header: "员工姓名", render: (row) => row.name },
      { id: "role", header: "员工角色", render: (row) => row.roleName },
      { id: "phone", header: "联系方式", className: "tnum", render: (row) => row.phoneMasked },
      { id: "createdAt", header: "添加时间", className: "whitespace-nowrap", render: (row) => formatAddedAt(row.createdAt) },
      { id: "status", header: "状态", className: "w-20", render: (row) => <StatusTag status={statusLabel(row.status)} /> },
    ]
    if (!canManageActions) {
      return base
    }
    return [
      ...base,
      {
        id: "actions",
        header: "操作",
        className: "w-96",
        render: (row) => {
          const locked = isMemberRowLocked(row, viewer.isOwner)
          if (locked) {
            return (
              <Button
                size="sm"
                variant="outline"
                aria-label={`查看 ${row.name} 的资料`}
                onClick={() => openProfile(row)}
              >
                详情
              </Button>
            )
          }
          return (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                aria-label={`编辑 ${row.name} 的资料`}
                onClick={() => openProfile(row)}
              >
                编辑
              </Button>
              <Select
                value={row.roleCode}
                onValueChange={(value) => {
                  if (value !== null) void changeRole(row, value as CompanyMemberRoleCode)
                }}
              >
                <SelectTrigger size="sm" aria-label={`修改 ${row.name} 的角色`} className="w-28">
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
              <Button
                size="sm"
                variant={row.status === "active" ? "destructive" : "outline"}
                onClick={() => setPendingActive({ row, active: row.status !== "active" })}
              >
                {row.status === "active" ? "停用" : "启用"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                aria-label={`重置 ${row.name} 的密码`}
                onClick={() => {
                  setActionError(undefined)
                  setActionNotice(undefined)
                  setPendingReset(row)
                }}
              >
                重置密码
              </Button>
              {row.canDelete === true ? (
                <Button
                  size="sm"
                  variant="destructive"
                  aria-label={`删除 ${row.name}`}
                  onClick={() => openDelete(row)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  删除
                </Button>
              ) : null}
            </div>
          )
        },
      },
    ]
  }, [assignableRoles, canManageActions, openDelete, openProfile, viewer.isOwner])

  const filters = (
    <div className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="member-name-filter">员工姓名</Label>
          <Input
            id="member-name-filter"
            value={nameInput}
            placeholder="搜索员工姓名"
            className="w-48"
            onChange={(event) => setNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyFilters()
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="member-role-filter">员工角色</Label>
          <Select
            value={roleFilter}
            onValueChange={(value) => {
              if (value !== null) setRoleFilter(value)
            }}
          >
            <SelectTrigger id="member-role-filter" className="w-36">
              <SelectValue>{optionLabel(filterRoleOptions, roleFilter)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {filterRoleOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="member-status-filter">状态</Label>
          <Select
            value={statusFilter}
            onValueChange={(value) => {
              if (value !== null) setStatusFilter(value)
            }}
          >
            <SelectTrigger id="member-status-filter" className="w-32">
              <SelectValue>{optionLabel(STATUS_FILTER_OPTIONS, statusFilter)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTER_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button onClick={applyFilters}>
          <Search aria-hidden="true" />
          查询
        </Button>
        <Button variant="ghost" onClick={resetFilters}>
          重置
        </Button>
        {canManage ? (
          <div className="ml-auto flex items-center gap-2">
            {canManageActions ? (
              <Button
                variant="destructive"
                disabled={deletableSelectedIds.length === 0}
                onClick={openBatchDelete}
              >
                <Trash2 aria-hidden="true" />
                批量删除
              </Button>
            ) : null}
            <Button onClick={openCreate}>
              <Plus aria-hidden="true" />
              添加账号
            </Button>
          </div>
        ) : null}
      </div>
      {actionError ? (
        <p role="alert" className="text-xs text-destructive">
          {actionError}
        </p>
      ) : null}
      {actionNotice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {actionNotice}
        </p>
      ) : null}
    </div>
  )

  const profileDescription =
    profileDetail === null
      ? ""
      : `员工编号 ${profileDetail.employeeCode} · ${profileDetail.roleName} · ` +
        `${statusLabel(profileDetail.status)} · 添加时间 ${formatAddedAt(profileDetail.createdAt)} · ` +
        `手机号 ${profileDetail.phoneMasked}。` +
        (profileReadOnly
          ? "该成员按现有锁定规则只能查看，不能编辑。"
          : "手机号留空表示不修改；身份证后 6 位须为 6 位数字，留空表示清除。")

  /** 待上传文件优先；否则显示已有签名（已标记删除时不显示）。 */
  const signaturePreviewUrl =
    signatureFileUrl ?? (signatureRemoveExisting ? null : signatureExistingUrl)
  const signatureCanDelete =
    signatureFile !== null ||
    (profileDetail?.hasSignature === true && !signatureRemoveExisting)

  return (
    <div className="mx-auto max-w-[1080px] space-y-4">
      <div>
        <h2 className="font-heading text-lg font-semibold">公司成员</h2>
        <p className="text-xs text-muted-foreground">管理本公司内部员工账号与角色。</p>
      </div>

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize, onPageChange: setPage }}
        filters={filters}
        selectable={canManageActions}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无公司成员"
        emptyDescription="当前筛选条件下没有成员，可以调整筛选条件后重试。"
      />

      <Dialog
        open={profileTarget !== null && profileState === "loading"}
        onOpenChange={(open) => {
          if (!open) closeProfile()
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>成员资料</DialogTitle>
            <DialogDescription>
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
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>成员资料</DialogTitle>
            <DialogDescription>无法加载成员详情，资料保持原样。</DialogDescription>
          </DialogHeader>
          <p role="alert" className="text-xs text-destructive">
            {profileError}
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={closeProfile}>
              关闭
            </Button>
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
          description={profileDescription}
          groups={[{ id: "profile", title: "资料信息" }]}
          fields={PROFILE_FIELDS}
          values={profileValues}
          dirty={profileDirty}
          onFieldChange={(fieldId, value) => {
            setProfileValues((previous) => ({ ...previous, [fieldId]: value }))
            setProfileDirty(true)
          }}
          onCancel={closeProfile}
          onDraft={() => undefined}
          onSave={submitProfile}
          readOnly={profileReadOnly}
          hideDraftAction
          disableSubmit={profileSaving || profileStale}
          saveLabel={profileSaving ? "保存中…" : "保存"}
        >
          {profileDetail.hasSignature === true || canEditSignature ? (
            <div className="space-y-1.5 border-t pt-3" data-testid="member-signature-field">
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
                    <div className="flex items-center gap-2">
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
                    </div>
                    {signatureFile !== null ? (
                      <p className="text-xs text-muted-foreground">{signatureFile.name}</p>
                    ) : null}
                    {signatureExistingError !== undefined ? (
                      <p role="status" className="text-xs text-muted-foreground">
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
                <p role="status" className="text-xs text-muted-foreground">
                  {signatureExistingError}
                </p>
              ) : null}
            </div>
          ) : null}
          {profileError ? (
            <p role="alert" className="text-xs text-destructive">
              {profileError}
            </p>
          ) : null}
        </FormDialog>
      ) : null}

      <FormDialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open) clearCreateSignature()
        }}
        title="添加账号"
        description="新增公司内部成员；初始密码由系统生成并只显示一次，首次登录须修改。电话已存在时只追加成员关系，不修改原密码。"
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
        onDraft={() => undefined}
        onSave={submitCreate}
      >
        <div className="space-y-3 border-t pt-3">
          <div className="space-y-1.5">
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
          <div className="space-y-1.5">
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
          <div className="space-y-1.5 border-t pt-3" data-testid="member-create-signature-field">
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
                <div className="flex items-center gap-2">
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
                </div>
                {createSignatureFile !== null ? (
                  <p className="text-xs text-muted-foreground">{createSignatureFile.name}</p>
                ) : null}
              </div>
            </div>
          </div>
          {createError ? (
            <p role="alert" className="text-xs text-destructive">
              {createError}
            </p>
          ) : null}
        </div>
      </FormDialog>

      <Dialog open={pendingActive !== null} onOpenChange={(open) => {
        if (!open) setPendingActive(null)
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{pendingActive?.active === false ? "停用成员" : "启用成员"}</DialogTitle>
            <DialogDescription>
              {pendingActive?.active === false
                ? `确认停用「${pendingActive.row.name}」？停用后该账号立即无法访问公司接口。`
                : `确认启用「${pendingActive?.row.name ?? ""}」？启用后需重新登录。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={pendingBusy} onClick={() => setPendingActive(null)}>
              取消
            </Button>
            <Button
              variant={pendingActive?.active === false ? "destructive" : "default"}
              disabled={pendingBusy}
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
        if (!open) setPendingReset(null)
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>重置密码</DialogTitle>
            <DialogDescription>
              {`确认重置「${pendingReset?.name ?? ""}」的密码？重置后该账号现有登录立即失效，` +
                "系统会生成一次性临时口令，且只显示一次；对方首次登录后必须修改密码。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={resetBusy} onClick={() => setPendingReset(null)}>
              取消
            </Button>
            <Button
              disabled={resetBusy}
              onClick={() => {
                void confirmReset()
              }}
            >
              {resetBusy ? "重置中…" : "确认重置"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => {
        if (!open) {
          setPendingDelete(null)
          setDeleteError(undefined)
        }
      }}>
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除成员</DialogTitle>
            <DialogDescription>
              {`确定要删除吗？将删除成员「${pendingDelete?.name ?? ""}」：删除后该账号在本公司停用、现有登录立即失效，` +
                "并从全部项目移出；此操作不可撤销。"}
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p role="alert" className="text-xs text-destructive">
              {deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={deleteBusy}
              onClick={() => {
                setPendingDelete(null)
                setDeleteError(undefined)
              }}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={deleteBusy}
              onClick={() => {
                void confirmDelete()
              }}
            >
              {deleteBusy ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={batchDeleteOpen} onOpenChange={(open) => {
        if (!open) {
          setBatchDeleteOpen(false)
          setBatchDeleteError(undefined)
          setBatchDeleteNotice(undefined)
        }
      }}>
        <DialogContent showCloseButton={false} className="sm:max-w-md">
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
            <p role="alert" className="text-xs text-destructive">
              {batchDeleteError}
            </p>
          ) : null}
          {batchDeleteNotice ? (
            <p role="status" className="text-xs text-muted-foreground">
              {batchDeleteNotice}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={batchDeleteBusy}
              onClick={() => {
                setBatchDeleteOpen(false)
                setBatchDeleteError(undefined)
                setBatchDeleteNotice(undefined)
              }}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={batchDeleteBusy || deletableSelectedIds.length === 0}
              onClick={() => {
                void confirmBatchDelete()
              }}
            >
              {batchDeleteBusy ? "删除中…" : `删除 ${deletableSelectedIds.length} 项`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={oneTimeCredential !== null} onOpenChange={(open) => {
        if (!open) setOneTimeCredential(null)
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>临时口令（仅显示一次）</DialogTitle>
            <DialogDescription>
              {`请把下面的口令交给「${oneTimeCredential?.name ?? ""}」，关闭后无法再次查看。` +
                "对方首次登录时会被要求立即修改密码。"}
            </DialogDescription>
          </DialogHeader>
          {oneTimeCredential?.signatureError !== undefined ? (
            <p role="alert" className="text-xs text-destructive">
              {`成员「${oneTimeCredential.name}」已创建，但电子签名上传失败：` +
                `${oneTimeCredential.signatureError}，签名未保存。`}
            </p>
          ) : null}
          <p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-sm" data-testid="one-time-password">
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
