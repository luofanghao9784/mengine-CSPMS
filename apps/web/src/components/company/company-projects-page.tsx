import { SuccessFeedback } from "@/components/business/success-feedback"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { DetailGrid } from "@/components/business/detail-grid"
import { Section, SearchField, Toolbar } from "@lanyun/ui"
import { openBlobPreview } from "@/lib/open-blob-preview"
import { FilterSelect } from "@/components/list/filter-select"
import { NAVIGATE_EVENT } from "@/components/shell/shell-state"
import type { WorkspaceSwitchData } from "@/app/workspace-data"
import { useEffect, useMemo, useRef, useState } from "react"
import { Pencil, Stamp, Users, Plus, Trash2 } from "lucide-react"

import { BatchBar, ListPage, type ListColumn } from "@/components/list"
import { FormDialog } from "@/components/form-dialog"
import type {
  FormDialogField,
  FormDialogFieldOption,
  FormDialogGroup,
  FormDialogProps,
  FormDialogValues,
} from "@/components/form-dialog"
import { StatusTag } from "@/components/business/status-tag"
import { Button } from "@/components/ui/button"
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  COMPANY_PROJECT_STATUSES,
  COMPANY_PROJECT_STATUS_LABELS,
  addProjectStaffMember,
  batchCloseCompanyProjects,
  batchDeleteCompanyProjects,
  createCompanyProject,
  deleteCompanyProject,
  getCompanyProject,
  getCompanyProjectSeal,
  listChiefCandidates,
  listCompanyProjects,
  listProjectStaff,
  removeCompanyProjectSeal,
  removeProjectStaffMember,
  transitionCompanyProject,
  updateCompanyProject,
  updateProjectStaffPosition,
  uploadCompanyProjectSeal,
  PROJECT_STAFF_POSITION_LABELS,
  PROJECT_STAFF_POSITIONS,
  type AddProjectStaffInput,
  type ProjectStaffPosition,
  type ChiefCandidate,
  type CompanyProject,
  type CompanyProjectList,
  type CompanyProjectStatus,
  type UpdateCompanyProjectInput,
} from "@/lib/api/company-projects"
import type { ApiResult } from "@/lib/api/client"
import type { ApiError, NetworkError } from "@/lib/api/errors"

import {
  NO_CHIEF_VALUE,
  PROJECT_STATUS_TRANSITIONS,
  chiefMemberIdFromValue,
  chiefValueFromMember,
  formatProjectCostCents,
  parseProjectCostInput,
  validateProjectForm,
  type ProjectFormValues,
  type ProjectStatusTarget,
} from "./project-management"
import { ProjectFeeDialog } from "./project-fee-dialog"
import { ProjectStaffDialog } from "./project-staff-dialog"

export type CompanyProjectsApi = {
  listCompanyProjects: (query: {
    page: number
    pageSize: number
    name?: string
    status?: CompanyProjectStatus
  }) => Promise<ApiResult<CompanyProjectList>>
  listChiefCandidates: () => Promise<ApiResult<{ members: ChiefCandidate[] }>>
  getCompanyProject: typeof getCompanyProject
  createCompanyProject: typeof createCompanyProject
  updateCompanyProject: typeof updateCompanyProject
  transitionCompanyProject: typeof transitionCompanyProject
  batchCloseCompanyProjects: typeof batchCloseCompanyProjects
  batchDeleteCompanyProjects: typeof batchDeleteCompanyProjects
  deleteCompanyProject: typeof deleteCompanyProject
  getCompanyProjectSeal: typeof getCompanyProjectSeal
  uploadCompanyProjectSeal: typeof uploadCompanyProjectSeal
  removeCompanyProjectSeal: typeof removeCompanyProjectSeal
  listProjectStaff: typeof listProjectStaff
  addProjectStaffMember: typeof addProjectStaffMember
  updateProjectStaffPosition: typeof updateProjectStaffPosition
  removeProjectStaffMember: typeof removeProjectStaffMember
}

const defaultApi: CompanyProjectsApi = {
  listCompanyProjects,
  listChiefCandidates,
  getCompanyProject,
  createCompanyProject,
  updateCompanyProject,
  transitionCompanyProject,
  batchCloseCompanyProjects,
  batchDeleteCompanyProjects,
  deleteCompanyProject,
  getCompanyProjectSeal,
  uploadCompanyProjectSeal,
  removeCompanyProjectSeal,
  listProjectStaff,
  addProjectStaffMember,
  updateProjectStaffPosition,
  removeProjectStaffMember,
}

const PAGE_SIZE = 10
const ALL_STATUS_VALUE = "__all__"

/**
 * F-96e：只有声明为安全位图的电子章才允许内联预览（缩略图与新窗口）。
 * 其余内容仍可选择、替换、保存，但不把本地 blob 或接口返回的 blob 当同源文档打开。
 */
const INLINE_SEAL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

function canInlineSealPreview(contentType: string): boolean {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? ""
  return INLINE_SEAL_IMAGE_TYPES.has(base)
}

type Feedback = { kind: "success" | "error"; message: string }

const staffPositions = PROJECT_STAFF_POSITIONS.map((value) => ({
  value,
  label: PROJECT_STAFF_POSITION_LABELS[value],
}))

type StaffDraft = {
  tenantMemberId: string | null
  position: ProjectStaffPosition | null
}

type EditorState = {
  project: CompanyProject | null
  values: ProjectFormValues
  /** 打开弹窗时的基准值：PATCH 只发与它不同的字段（含费用）。 */
  initialValues: ProjectFormValues
}

function emptyValues(): ProjectFormValues {
  return {
    name: "",
    startDate: "",
    endDate: "",
    chiefMemberId: NO_CHIEF_VALUE,
    cost: "",
  }
}

function valuesFromProject(project: CompanyProject): ProjectFormValues {
  return {
    name: project.name,
    startDate: project.startDate,
    endDate: project.endDate ?? "",
    chiefMemberId: chiefValueFromMember(project.chiefSupervisor?.memberId),
    // 列表接口不返回费用；打开编辑后由详情接口回填并与基准值一起更新。
    cost: "",
  }
}

/**
 * F-96e：编辑时只把用户实际改过的项目字段发给 PATCH。
 * 弹窗初值来自打开时的列表行，未改动的字段必须省略；未动总监时省略 chiefMemberId，
 * 避免用旧初值把别人刚保存的总监清掉。用户明确改成「暂不指定」才发 null。
 */
function buildProjectPatch(
  initial: ProjectFormValues,
  current: ProjectFormValues,
): UpdateCompanyProjectInput {
  const patch: UpdateCompanyProjectInput = {}
  const name = current.name.trim()
  if (name !== initial.name.trim()) patch.name = name
  if (current.startDate !== initial.startDate) patch.startDate = current.startDate
  const endDate = current.endDate.length > 0 ? current.endDate : null
  const initialEndDate = initial.endDate.length > 0 ? initial.endDate : null
  if (endDate !== initialEndDate) patch.endDate = endDate
  if (current.chiefMemberId !== initial.chiefMemberId) {
    patch.chiefMemberId = chiefMemberIdFromValue(current.chiefMemberId)
  }
  if (current.cost !== initial.cost) {
    const parsed = parseProjectCostInput(current.cost)
    if (parsed.ok) patch.cost = parsed.cents
  }
  return patch
}

function mutationErrorMessage(error: ApiError | NetworkError): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后重试"
}

export function CompanyProjectsPage({
  permissions,
  canCreate,
  workspace,
  api = defaultApi,
}: {
  permissions: ReadonlySet<string>
  canCreate: boolean
  workspace?: Pick<WorkspaceSwitchData, "currentTenantId" | "projects" | "refreshProjects"> | null
  api?: CompanyProjectsApi
}) {
  const canManage = permissions.has("company.project.manage")
  const canDelete = permissions.has("company.project.delete")
  const [focusId, setFocusId] = useState(() =>
    canManage && typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("focus") : null,
  )
  const clearFocus = () => {
    if (!focusId) return
    setFocusId(null)
    const url = new URL(window.location.href)
    url.searchParams.delete("focus")
    window.history.replaceState(window.history.state, "", url)
  }

  const [page, setPage] = useState(1)
  const [nameInput, setNameInput] = useState("")
  const [appliedName, setAppliedName] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>(ALL_STATUS_VALUE)
  const [items, setItems] = useState<CompanyProject[]>([])
  const [total, setTotal] = useState(0)
  /** 批量删除入口只在接口至少返回一行可删（已结束、未登记平台收费且有主管理员身份）时出现。 */
  const hasDeletableProjects = useMemo(
    () => items.some((item) => item.canDelete),
    [items],
  )
  const canBatchDelete = canDelete && hasDeletableProjects
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)
  const previousProjects = useRef(workspace?.projects)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [candidates, setCandidates] = useState<ChiefCandidate[]>([])
  const [draftStaff, setDraftStaff] = useState<StaffDraft[]>([])
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [formDirty, setFormDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()
  /** 使用费用输入的行内错误；非法时不提交。 */
  const [costError, setCostError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const [viewing, setViewing] = useState<CompanyProject | null>(null)
  const [priceProject, setPriceProject] = useState<CompanyProject | null>(null)
  const [staffProject, setStaffProject] = useState<CompanyProject | null>(null)
  const [pendingAction, setPendingAction] = useState<{
    project: CompanyProject
    target: ProjectStatusTarget | null
  } | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState("")
  const actionRunning = useRef(false)
  /** F-96e 电子章：本地待上传文件优先，编辑时用带权限接口取已有章预览。 */
  const [sealFile, setSealFile] = useState<File | null>(null)
  const [sealFileUrl, setSealFileUrl] = useState<string | null>(null)
  const [sealExistingUrl, setSealExistingUrl] = useState<string | null>(null)
  const [sealExistingError, setSealExistingError] = useState<string | undefined>()
  const [sealExistingNonInline, setSealExistingNonInline] = useState(false)
  const [sealRemoveExisting, setSealRemoveExisting] = useState(false)
  const sealInputRef = useRef<HTMLInputElement | null>(null)
  /** 同步的提交中标记：项目创建/更新与电子章写入全部结束前，重复保存直接返回。 */
  const savingRef = useRef(false)

  useEffect(() => {
    if (!canManage) return
    let active = true
    void api.listChiefCandidates().then((result) => {
      if (!active) return
      if (result.ok) {
        setCandidates(result.data.members)
      } else {
        setFeedback({ kind: "error", message: `负责人候选加载失败：${mutationErrorMessage(result.error)}` })
      }
    })
    return () => {
      active = false
    }
  }, [api, canManage])

  useEffect(() => {
    let active = true
    setLoadState("loading")
    setSelectedIds(new Set())
    setLoadError(undefined)
    const request = focusId && canManage
      ? api.getCompanyProject(focusId).then((result) => result.ok
        ? { ok: true as const, data: { items: [result.data], total: 1 } }
        : result)
      : api.listCompanyProjects({
        page,
        pageSize: PAGE_SIZE,
        name: appliedName.length > 0 ? appliedName : undefined,
        status: statusFilter === ALL_STATUS_VALUE ? undefined : (statusFilter as CompanyProjectStatus),
      })
    void request.then((result) => {
      if (!active) return
      if (!result.ok) {
        setItems([])
        setTotal(0)
        setLoadError(mutationErrorMessage(result.error))
        setLoadState("error")
        return
      }
      setItems(result.data.items)
      setTotal(result.data.total)
      setLoadState(result.data.items.length === 0 ? "empty" : "ready")
    })
    return () => {
      active = false
    }
  }, [api, page, appliedName, statusFilter, refreshKey, canManage, focusId])

  // 切换器取得新数据时，仅在当前公司列表已过期时重查，保留原筛选和页码。
  useEffect(() => {
    if (!workspace || previousProjects.current === workspace.projects) return
    if (loadState === "loading") return
    previousProjects.current = workspace.projects
    if (loadState === "error") return
    const query = appliedName.toLowerCase()
    const projects = workspace.projects.filter((project) => {
      if (project.tenantId !== workspace.currentTenantId) return false
      if (focusId) return project.projectId === focusId
      if (statusFilter !== ALL_STATUS_VALUE && project.status !== statusFilter) return false
      return !query || project.name.toLowerCase().includes(query)
    })
    const byId = new Map(projects.map((project) => [project.projectId, project]))
    const changed = items.some((item) => {
      const project = byId.get(item.id)
      return !project || project.status !== item.status || project.name !== item.name
    })
    if (changed || projects.length !== total) {
      setRefreshKey((value) => value + 1)
    }
  }, [workspace, loadState, items, total, focusId, appliedName, statusFilter])

  /** 每次打开/关闭新建或编辑弹窗都清空本地电子章状态，避免串用。 */
  const resetSealState = () => {
    setSealFile(null)
    setSealFileUrl(null)
    setSealExistingUrl(null)
    setSealExistingError(undefined)
    setSealExistingNonInline(false)
    setSealRemoveExisting(false)
  }

  /** 待上传文件的本地预览；只有安全位图才创建 object URL，替换/关闭时释放。 */
  useEffect(() => {
    if (sealFile === null || !canInlineSealPreview(sealFile.type)) {
      setSealFileUrl(null)
      return
    }
    const url = URL.createObjectURL(sealFile)
    setSealFileUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [sealFile])

  const sealProjectId = editor?.project?.id ?? null
  const sealProjectHasSeal = editor?.project?.hasSeal === true

  /** 已有电子章通过带 Authorization 头的接口取 blob 预览；不把令牌拼进 URL。 */
  useEffect(() => {
    if (
      sealProjectId === null ||
      !sealProjectHasSeal ||
      sealRemoveExisting ||
      sealFile !== null
    ) {
      setSealExistingUrl(null)
      setSealExistingError(undefined)
      setSealExistingNonInline(false)
      return
    }
    let active = true
    let createdUrl: string | null = null
    setSealExistingUrl(null)
    setSealExistingError(undefined)
    setSealExistingNonInline(false)
    void api
      .getCompanyProjectSeal(sealProjectId)
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setSealExistingError(result.error.message || "电子章预览加载失败")
          return
        }
        // 后端对非位图按 octet-stream + attachment 返回，前端同样不把它当文档打开。
        if (!canInlineSealPreview(result.data.blob.type)) {
          setSealExistingNonInline(true)
          return
        }
        createdUrl = URL.createObjectURL(result.data.blob)
        setSealExistingUrl(createdUrl)
      })
      .catch((error: unknown) => {
        if (!active) return
        setSealExistingError(error instanceof Error ? error.message : "电子章预览加载失败")
      })
    return () => {
      active = false
      if (createdUrl !== null) URL.revokeObjectURL(createdUrl)
    }
  }, [api, sealProjectId, sealProjectHasSeal, sealRemoveExisting, sealFile])

  const refresh = () => {
    window.dispatchEvent(new Event("company-tasks-changed"))
    void workspace?.refreshProjects?.()
    setSelectedIds(new Set())
    setRefreshKey((value) => value + 1)
  }

  const selectedProjects = useMemo(
    () => items.filter((item) => selectedIds.has(item.id)),
    [items, selectedIds],
  )
  const closeableSelectedIds = useMemo(
    () => selectedProjects.filter((project) => project.canClose).map((project) => project.id),
    [selectedProjects],
  )
  const deletableSelectedIds = useMemo(
    () => selectedProjects.filter((project) => project.canDelete).map((project) => project.id),
    [selectedProjects],
  )
  const closeSkippedCount = selectedProjects.length - closeableSelectedIds.length
  const deleteSkippedCount = selectedProjects.length - deletableSelectedIds.length

  /** 批量提交前再按行能力过滤一次，确保请求体只含当前可操作的 id。 */
  const actionableIds = (
    ids: ReadonlySet<string>,
    predicate: (project: CompanyProject) => boolean,
  ): string[] => {
    const projectsById = new Map(items.map((item) => [item.id, item]))
    return [...ids].filter((id) => {
      const project = projectsById.get(id)
      return project !== undefined && predicate(project)
    })
  }

  const changeDraftStaff = (rows: StaffDraft[]) => {
    if (savingRef.current) return
    setDraftStaff(rows)
    setFormDirty(true)
    setFormError(undefined)
  }

  const openCreate = () => {
    setDraftStaff([])
    resetSealState()
    const initial = emptyValues()
    setEditor({ project: null, values: initial, initialValues: initial })
    setFormDirty(false)
    setFormError(undefined)
    setCostError(undefined)
  }

  useEffect(() => {
    if (!canCreate) return
    const consumeCreateRequest = () => {
      const url = new URL(window.location.href)
      if (url.pathname !== "/company/projects" || url.searchParams.get("create") !== "1") return
      url.searchParams.delete("create")
      window.history.replaceState(window.history.state, "", url)
      openCreate()
    }
    consumeCreateRequest()
    window.addEventListener(NAVIGATE_EVENT, consumeCreateRequest)
    return () => window.removeEventListener(NAVIGATE_EVENT, consumeCreateRequest)
  }, [canCreate])

  const openEdit = (project: CompanyProject) => {
    resetSealState()
    const initial = valuesFromProject(project)
    setEditor({ project, values: initial, initialValues: initial })
    setFormDirty(false)
    setFormError(undefined)
    setCostError(undefined)
  }

  const closeEditor = () => {
    resetSealState()
    setEditor(null)
    setDraftStaff([])
    setFormDirty(false)
    setFormError(undefined)
    setCostError(undefined)
  }

  /** 列表不返回费用：打开编辑后按详情接口回显（分 → 元），同时更新 PATCH 基准值。 */
  const editingProjectId = editor?.project?.id ?? null
  useEffect(() => {
    if (editingProjectId === null) return
    let active = true
    void api.getCompanyProject(editingProjectId).then((result) => {
      if (!active || !result.ok) return
      const cost =
        result.data.cost === undefined || result.data.cost === null
          ? ""
          : formatProjectCostCents(result.data.cost)
      setEditor((current) => {
        if (current === null || current.project?.id !== editingProjectId) return current
        // 用户已在详情返回前改过费用：不回填，避免覆盖输入。
        if (current.values.cost !== current.initialValues.cost) return current
        return {
          ...current,
          values: { ...current.values, cost },
          initialValues: { ...current.initialValues, cost },
        }
      })
    })
    return () => {
      active = false
    }
  }, [api, editingProjectId])

  const chooseSealFile = (file: File | null) => {
    if (savingRef.current || file === null) return
    // 再选即替换；已标记删除时不 PUT，重新选择会撤销删除标记。
    setSealFile(file)
    setSealRemoveExisting(false)
    setSealExistingError(undefined)
    setFormDirty(true)
  }

  const removeSeal = () => {
    if (savingRef.current) return
    // 先清掉待上传文件；已有电子章时标记待删除，点保存才发 DELETE。
    // 否则「先选替换文件、再点删除」只会撤销这次更换，旧电子章仍在。
    setSealFile(null)
    if (editor?.project?.hasSeal === true) {
      setSealRemoveExisting(true)
    }
    setFormDirty(true)
  }

  const requestAction = (project: CompanyProject, target: ProjectStatusTarget | null) => {
    setActionError("")
    setFeedback(null)
    setPendingAction({ project, target })
  }

  const confirmAction = async () => {
    if (!pendingAction || actionRunning.current) return
    const { project, target } = pendingAction
    const current = items.find((row) => row.id === project.id)
    const allowed = target ? canManage && current?.status === project.status : canDelete && current?.canDelete
    if (!allowed || loadState !== "ready") {
      setActionError("项目状态或权限已变化，请关闭后重新选择。")
      return
    }
    actionRunning.current = true
    setActionBusy(true)
    setActionError("")
    try {
      if (target) {
        const result = await api.transitionCompanyProject(project.id, { to: target.to })
        if (!result.ok) {
          setActionError(mutationErrorMessage(result.error))
          return
        }
        const status = COMPANY_PROJECT_STATUS_LABELS[result.data.project.status]
        setFeedback({ kind: "success", message: `项目「${project.name}」已更新为${status}` })
      } else {
        const result = await api.deleteCompanyProject(project.id)
        if (!result.ok) {
          setActionError(mutationErrorMessage(result.error))
          return
        }
        setFeedback({ kind: "success", message: "删除成功" })
      }
      setPendingAction(null)
      refresh()
    } catch {
      setActionError("未确认操作结果，请刷新列表核对项目状态。")
    } finally {
      actionRunning.current = false
      setActionBusy(false)
    }
  }

  const previewSeal = async (project: CompanyProject) => {
    try {
      const result = await api.getCompanyProjectSeal(project.id)
      if (!result.ok) {
        setFeedback({
          kind: "error",
          message: `电子章预览失败：${result.error.message || "请稍后重试"}`,
        })
        return
      }
      if (!canInlineSealPreview(result.data.blob.type)) {
        setFeedback({
          kind: "error",
          message: "该电子章不是可内联预览的图片格式，无法在页面中预览。",
        })
        return
      }
      openBlobPreview(result.data.blob)
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error ? `电子章预览失败：${error.message}` : "电子章预览失败，请稍后重试",
      })
    }
  }

  const runBatchClose = async (ids: ReadonlySet<string>) => {
    if (!canManage || loadState !== "ready") return
    const targetIds = actionableIds(ids, (project) => project.canClose)
    if (targetIds.length === 0) {
      setFeedback({
        kind: "error",
        message: "所选项目中没有可结束的项目（仅进行中项目可结束），未提交请求。",
      })
      return
    }
    const result = await api.batchCloseCompanyProjects(targetIds)
    if (!result.ok) {
      setFeedback({ kind: "error", message: mutationErrorMessage(result.error) })
      return
    }
    const succeeded = result.data.results.filter((item) => item.ok).length
    const failed = result.data.results.length - succeeded
    setFeedback({
      kind: failed === 0 ? "success" : "error",
      message: `批量申请结束：成功 ${succeeded} 个，失败 ${failed} 个，跳过 ${ids.size - targetIds.length} 个`,
    })
    refresh()
  }

  const runBatchDelete = async (ids: ReadonlySet<string>) => {
    if (!canBatchDelete || loadState !== "ready") return
    const targetIds = actionableIds(ids, (project) => project.canDelete)
    if (targetIds.length === 0) {
      setFeedback({
        kind: "error",
        message: "所选项目中没有可删除的项目（仅已结束项目可删除），未提交请求。",
      })
      return
    }
    const result = await api.batchDeleteCompanyProjects(targetIds)
    if (!result.ok) {
      setFeedback({ kind: "error", message: mutationErrorMessage(result.error) })
      return
    }
    const succeeded = result.data.results.filter((item) => item.ok).length
    const failed = result.data.results.length - succeeded
    setFeedback({
      kind: failed === 0 ? "success" : "error",
      message: `批量删除完成：成功 ${succeeded} 个，失败 ${failed} 个，跳过 ${ids.size - targetIds.length} 个`,
    })
    refresh()
  }

  const saveEditor = async (values: FormDialogValues): Promise<boolean> => {
    // 同步防重入：不依赖按钮 disabled 或 CSS；第一次保存的项目与电子章步骤全部结束前，
    // 回车/点击再次进入都直接返回，不会重复创建、更新或上传。
    if (savingRef.current) return false
    if (editor === null || (editor.project === null && !canCreate)) return false
    const formValues: ProjectFormValues = {
      name: values.name ?? "",
      startDate: values.startDate ?? "",
      endDate: values.endDate ?? "",
      chiefMemberId: values.chiefMemberId ?? NO_CHIEF_VALUE,
      cost: values.cost ?? "",
    }
    const validationMessage = validateProjectForm(formValues)
    if (validationMessage !== null) {
      setFormError(validationMessage)
      return false
    }
    const staff: AddProjectStaffInput[] = []
    for (const { tenantMemberId, position } of draftStaff) {
      if (!tenantMemberId || !position) {
        setFormError("请选择普通人员和岗位，或移除未填写的行。")
        return false
      }
      if (tenantMemberId === formValues.chiefMemberId || staff.some((row) => row.tenantMemberId === tenantMemberId)) {
        setFormError("同一成员不能重复担任项目岗位。")
        return false
      }
      staff.push({ tenantMemberId, position })
    }
    const parsedCost = parseProjectCostInput(formValues.cost)
    if (!parsedCost.ok) {
      setCostError(parsedCost.message)
      return false
    }
    setCostError(undefined)

    savingRef.current = true
    setSaving(true)
    setFormError(undefined)
    try {
      const editingProject = editor.project
      const isCreate = editingProject === null
      const sealFileToUpload = sealFile
      const sealShouldRemove = sealRemoveExisting
      let projectId: string

      if (editingProject === null) {
        const result = await api.createCompanyProject({
          name: formValues.name.trim(),
          startDate: formValues.startDate,
          endDate: formValues.endDate.length > 0 ? formValues.endDate : null,
          chiefMemberId: chiefMemberIdFromValue(formValues.chiefMemberId),
          ...(staff.length ? { staff } : {}),
          ...(parsedCost.cents === null ? {} : { cost: parsedCost.cents }),
        })
        if (!result.ok) {
          setFormError(mutationErrorMessage(result.error))
          return false
        }
        projectId = result.data.id
      } else {
        // 编辑只发用户实际改过的字段；未改名称/日期/总监时完全不发 PATCH。
        const patch = buildProjectPatch(editor.initialValues, formValues)
        if (Object.keys(patch).length > 0) {
          const result = await api.updateCompanyProject(editingProject.id, patch)
          if (!result.ok) {
            setFormError(mutationErrorMessage(result.error))
            return false
          }
        }
        projectId = editingProject.id
      }

      // 电子章用独立接口，不随 PATCH 覆盖：编辑名称/日期/总监不会清掉已有章。
      // 新建先确认项目创建，再上传电子章；失败不回滚项目，也不吞掉失败原因。
      // 资料与章都改时保持先 PATCH 后写章；PATCH 失败已在上面返回，不会走到这里。
      let sealFailure: string | undefined
      if (sealShouldRemove || sealFileToUpload !== null) {
        try {
          const sealResult = sealShouldRemove
            ? await api.removeCompanyProjectSeal(projectId)
            : await api.uploadCompanyProjectSeal(projectId, sealFileToUpload as File)
          if (!sealResult.ok) {
            sealFailure = sealResult.error.message || "请稍后重试"
          }
        } catch (error) {
          sealFailure = error instanceof Error ? error.message : "请稍后重试"
        }
      }

      closeEditor()
      refresh()
      if (sealFailure !== undefined) {
        setFeedback({
          kind: "error",
          message: isCreate
            ? `项目已创建，电子章未保存：${sealFailure}`
            : `项目已更新，但电子章${sealShouldRemove ? "删除" : "上传"}失败：${sealFailure}，电子章未保存。`,
        })
      } else if (sealShouldRemove) {
        setFeedback({ kind: "success", message: "项目已更新，电子章已删除" })
      } else if (sealFileToUpload !== null) {
        setFeedback({ kind: "success", message: isCreate ? "项目已创建，电子章已保存" : "项目已更新，电子章已保存" })
      } else {
        setFeedback({ kind: "success", message: isCreate ? "项目已创建" : "项目已更新" })
      }
      return true
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const formGroups = useMemo<FormDialogGroup[]>(
    () => [{ id: "basic", title: "项目信息" }],
    [],
  )

  const chiefOptions = useMemo<FormDialogFieldOption[]>(() => {
    const options: FormDialogFieldOption[] = [
      { value: NO_CHIEF_VALUE, label: "暂不指定" },
      ...candidates
        .filter((candidate) => !draftStaff.some((row) => row.tenantMemberId === candidate.id))
        .map((candidate) => ({
          value: candidate.id,
          label: candidate.displayName,
        })),
    ]
    const currentChief = editor?.project?.chiefSupervisor
    if (currentChief && !options.some((option) => option.value === currentChief.memberId)) {
      options.push({ value: currentChief.memberId, label: currentChief.displayName })
    }
    return options
  }, [candidates, draftStaff, editor?.project?.chiefSupervisor])

  const formFields = useMemo<FormDialogField[]>(
    () => [
      { id: "name", groupId: "basic", label: "项目名称", fullWidth: true, required: true, placeholder: "如：项目名称" },
      { id: "startDate", groupId: "basic", label: "开始时间", type: "date", required: true },
      { id: "endDate", groupId: "basic", label: "结束时间", type: "date" },
      {
        id: "cost",
        groupId: "basic",
        label: "使用费用（元）",
        placeholder: "最多 2 位小数",
      },
      {
        id: "chiefMemberId",
        groupId: "basic",
        label: "负责人（总监）",
        type: "select",
        options: chiefOptions,
      },
    ],
    [chiefOptions],
  )

  const editorValues: FormDialogValues = editor?.values ?? emptyValues()
  // 保存期间禁用字段的键盘交互；平时沿用 FormDialog 的内置控件。
  const renderProjectField: FormDialogProps["renderField"] = (field, { fieldId, invalid }) => {
    if (field.id === "cost") {
      return (
        <div className="space-y-1">
          <Input
            id={fieldId}
            type="text"
            inputMode="decimal"
            value={editorValues[field.id] ?? ""}
            placeholder={field.placeholder}
            disabled={saving}
            aria-invalid={Boolean(costError) || invalid}
            aria-describedby={costError ? `${fieldId}-cost-error` : undefined}
            onChange={(event) => {
              if (savingRef.current) return
              setCostError(undefined)
              setEditor((current) =>
                current === null
                  ? current
                  : {
                      ...current,
                      values: { ...current.values, cost: event.target.value },
                    },
              )
              setFormDirty(true)
            }}
          />
          {costError ? (
            <p id={`${fieldId}-cost-error`} role="alert" className="ly-footnote text-destructive">
              {costError}
            </p>
          ) : null}
        </div>
      )
    }
    if (!saving) return undefined
    const value = editorValues[field.id] ?? ""
    if (field.type === "select") {
      return (
        <Select<string> value={value} items={field.options ?? []} disabled>
          <SelectTrigger id={fieldId} className="w-full" aria-invalid={invalid}>
            <SelectValue />
          </SelectTrigger>
        </Select>
      )
    }
    return (
      <Input
        id={fieldId}
        type="text"
        value={value}
        placeholder={field.placeholder}
        disabled
        aria-invalid={invalid}
      />
    )
  }

  /** 待上传文件优先；否则显示已有电子章（已标记删除时不显示）。 */
  const sealPreviewUrl = sealFileUrl ?? (sealRemoveExisting ? null : sealExistingUrl)
  const sealCanDelete =
    sealFile !== null || (editor?.project?.hasSeal === true && !sealRemoveExisting)

  const columns = useMemo<ListColumn<CompanyProject>[]>(() => {
    return [
      {
        id: "name",
        header: "项目名称",
        render: (row) => (
          <div className="min-w-0">
            <span className="line-clamp-2 font-medium" title={row.name}>{row.name}</span>
          </div>
        ),
      },
      {
        id: "status",
        header: "项目状态",
        className: "w-22",
        render: (row) => (
          <div>
            <StatusTag status={COMPANY_PROJECT_STATUS_LABELS[row.status]} />
            {row.deleteBlockedReason && (
              <div className="mt-1 ly-footnote text-muted-foreground">{row.deleteBlockedReason}</div>
            )}
          </div>
        ),
      },
      {
        id: "chiefSupervisor",
        header: "项目总监",
        className: "w-19",
        render: (row) => row.chiefSupervisor?.displayName ?? "未指定",
      },
      {
        id: "workerCount",
        header: "施工人数",
        className: "tnum w-24",
        render: (row) => (
          <div>
            <span>{row.workerCount}</span>
            {row.onSiteCount !== undefined && <div className="ly-footnote text-muted-foreground">今日在场 {row.onSiteCount}</div>}
          </div>
        ),
      },
      {
        id: "memberCount",
        header: "项目人数",
        className: "tnum w-16",
        render: (row) => row.memberCount,
      },
      { id: "startDate", header: "开始时间", className: "ly-num ly-r text-right", render: (row) => row.startDate },
      {
        id: "actions",
        header: "操作",
        className: "w-24",
        render: (row) => (
          <ActionMenu>
            {/* 只读预览入口：只看列表行的 hasSeal，不依赖 manage 权限或项目可编辑状态。 */}
            {row.hasSeal ? (
              <Button size="xs" variant="outline" onClick={() => void previewSeal(row)}>
                <Stamp className="size-3.5" aria-hidden="true" />
                预览电子章
              </Button>
            ) : null}
            {canManage && (
              <Button size="xs" variant="outline" onClick={() => setPriceProject(row)}>
                费用与状态记录
              </Button>
            )}
            {canManage && row.status !== "closed" ? (
              <>
                <Button size="xs" variant="outline" onClick={() => setStaffProject(row)}>
                  <Users className="size-3.5" aria-hidden="true" />
                  普通人员
                </Button>
                <Button size="xs" variant="outline" onClick={() => openEdit(row)}>
                  <Pencil className="size-3.5" aria-hidden="true" />
                  编辑
                </Button>
              </>
            ) : null}
            {canManage && PROJECT_STATUS_TRANSITIONS[row.status].map((target) => (
              <Button key={target.to} size="sm" variant="ghost" onClick={() => requestAction(row, target)}>
                {target.label}
              </Button>
            ))}
            {canDelete && row.canDelete ? (
              <Button size="xs" variant="outline" onClick={() => requestAction(row, null)}>
                <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                删除
              </Button>
            ) : null}
          </ActionMenu>
        ),
      },
    ]
  }, [canManage, canDelete])

  const resetFilters = () => {
    clearFocus()
    setAppliedName("")
    setNameInput("")
    setStatusFilter(ALL_STATUS_VALUE)
    setSelectedIds(new Set())
    setPage(1)
  }

  const filters = (
    <Toolbar className="page-toolbar"
      actions={canCreate ? (
        <Button size="sm" onClick={openCreate}>
          <Plus className="size-3.5" aria-hidden="true" />
          添加项目
        </Button>
      ) : null}
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          setPage(1)
          clearFocus()
          setAppliedName(nameInput.trim())
        }}
      >
        {focusId && (
          <Button type="button" variant="outline" onClick={clearFocus}>查看全部项目</Button>
        )}
        <div className="space-y-1">
          <label htmlFor="project-status-filter" className="ly-footnote text-muted-foreground">
            项目状态
          </label>
          <FilterSelect
            id="project-status-filter"
            className="w-40"
            value={statusFilter}
            options={[
              { value: ALL_STATUS_VALUE, label: "全部状态" },
              ...COMPANY_PROJECT_STATUSES.map((status) => ({
                value: status,
                label: COMPANY_PROJECT_STATUS_LABELS[status],
              })),
            ]}
            onValueChange={(value) => {
              clearFocus()
              setStatusFilter(value ?? ALL_STATUS_VALUE)
              setPage(1)
            }}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="project-name-filter" className="ly-footnote text-muted-foreground">
            项目名称
          </label>
          <SearchField aria-label={undefined}
            id="project-name-filter"
            value={nameInput}
            placeholder="按项目名称筛选"
            className="w-56"
            onChange={(event) => setNameInput(event.target.value)}
          />
        </div>
        <FilterActions onReset={resetFilters} />
      </form>
    </Toolbar>
  )

  return (
    <div className="cspms-page flex w-full flex-col gap-4">
      {canManage && priceProject && (
        <ProjectFeeDialog mode="company" project={priceProject} onClose={() => setPriceProject(null)}
        />
      )}
      {feedback?.kind === "error" ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-body text-destructive">{feedback.message}</p>
      ) : feedback ? (
        <SuccessFeedback message={feedback.message} />
      ) : null}

      <ListPage
        primaryColumn="name"
        loadState={loadState}
        columns={columns}
        rows={items}
        pagination={{
          total,
          page,
          pageSize: PAGE_SIZE,
          onPageChange: setPage,
        }}
        appliedFilters={{
          onClear: resetFilters,
          items: [
            {
              label: "状态",
              value: statusFilter === ALL_STATUS_VALUE ? "" : COMPANY_PROJECT_STATUS_LABELS[statusFilter as CompanyProjectStatus],
              remove: () => {
                setStatusFilter(ALL_STATUS_VALUE)
                setPage(1)
              },
            },
            {
              label: "项目名称",
              value: appliedName,
              remove: () => {
                setAppliedName("")
                setNameInput("")
                setPage(1)
              },
            },
          ],
        }}
        filters={filters}
        onRowOpen={setViewing}
        selectable={canManage || canBatchDelete}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorTitle="项目列表加载失败"
        errorDescription={loadError ?? "请稍后重试。"}
        onRetry={refresh}
        emptyTitle="暂无数据"
        emptyDescription={canCreate ? "当前筛选条件下没有项目，可调整筛选或新建项目。" : undefined}
      />

      <BatchBar
        selectedIds={selectedIds}
        onDeselectAll={() => setSelectedIds(new Set())}
        actions={[
          {
            id: "batch-close",
            label: "批量申请结束",
            variant: "default",
            visible: canManage,
            eligibleCount: closeableSelectedIds.length,
            disabledReason: closeableSelectedIds.length === 0 ? "所选项目中没有可结束的项目（仅进行中项目可结束），未提交请求。" : undefined,
            requireConfirm: true,
            confirmTitle: "批量申请结束项目？",
            confirmDescription: `将为 ${closeableSelectedIds.length} 个项目申请结束，跳过 ${closeSkippedCount} 个不可结束项目。申请后由公司确认结束或驳回。`,
            confirmLabel: "确认申请",
            onAction: runBatchClose,
          },
          {
            id: "batch-delete",
            label: "删除项目",
            variant: "destructive",
            visible: canBatchDelete,
            eligibleCount: deletableSelectedIds.length,
            disabledReason: deletableSelectedIds.length === 0 ? "所选项目中没有可删除的项目（仅已结束项目可删除），未提交请求。" : undefined,
            requireConfirm: true,
            confirmTitle: "删除所选项目？",
            confirmDescription: `将删除 ${deletableSelectedIds.length} 个项目，跳过 ${deleteSkippedCount} 个不可删除项目。删除后不可恢复。`,
            onAction: runBatchDelete,
          },
        ]}
      />

      <Dialog open={viewing !== null} onOpenChange={(open) => { if (!open) setViewing(null) }}>
        <DialogContent kind="detail">
          <DialogHeader>
            <DialogTitle>项目详情</DialogTitle>
          </DialogHeader>
          {viewing && (
            <Section title={viewing.name} actions={<StatusTag status={COMPANY_PROJECT_STATUS_LABELS[viewing.status]} />}>
              <DetailGrid items={columns
                .filter((column) => !["actions", "name", "status"].includes(column.id))
                .map((column) => ({ label: column.header, value: column.render(viewing) }))} />
              {viewing.deleteBlockedReason && (
                <p className="mt-3 border-t pt-3 ly-footnote text-muted-foreground">{viewing.deleteBlockedReason}</p>
              )}
            </Section>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open && !actionBusy) setPendingAction(null)
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>
              {pendingAction?.target ? `${pendingAction.target.label}项目？` : "确定要删除此项目吗？删除后不可恢复"}
            </DialogTitle>
            <DialogDescription>
              {pendingAction?.target ? (
                <>
                  项目「{pendingAction.project.name}」将从「{COMPANY_PROJECT_STATUS_LABELS[pendingAction.project.status]}」
                  变为「{COMPANY_PROJECT_STATUS_LABELS[pendingAction.target.to]}」。{pendingAction.target.effect}
                </>
              ) : `项目「${pendingAction?.project.name ?? ""}」将从列表中删除。`}
            </DialogDescription>
          </DialogHeader>
          {actionError && <p role="alert" className="ly-footnote text-destructive">{actionError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={actionBusy} onClick={() => setPendingAction(null)}>取消</Button>
            <Button loading={actionBusy} onClick={confirmAction}>
              {pendingAction?.target?.label ?? "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <FormDialog
        open={editor !== null && (editor.project !== null || canCreate)}
        onOpenChange={(open) => {
          if (!open) closeEditor()
        }}
        title={editor?.project === null ? "添加项目" : "编辑项目"}
        description={formError}
        descriptionRole={formError ? "alert" : undefined}
        groups={formGroups}
        fields={formFields}
        values={editorValues}
        dirty={formDirty}
        onFieldChange={(fieldId, value) => {
          if (savingRef.current) return
          setEditor((current) =>
            current === null
              ? current
              : { ...current, values: { ...current.values, [fieldId]: value } },
          )
          setFormDirty(true)
        }}
        renderField={renderProjectField}
        onCancel={closeEditor}
        hideDraftAction
        onDraft={() => undefined}
        onSave={saveEditor}
        disableSubmit={saving}
        preventDismiss={saving}
        className={saving ? "pointer-events-none opacity-80" : undefined}
      >
        {canManage && editor?.project ? (
          <div className="cspms-form-section flex flex-wrap items-center justify-between gap-3">
            <span className="ly-body font-medium">普通人员</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => setStaffProject(editor.project)}
            >
              管理人员和岗位
            </Button>
          </div>
        ) : null}
        {canCreate && editor?.project === null ? (
          <div className="cspms-form-section space-y-2">
            <div className="flex items-center justify-between">
              <span className="ly-body font-medium">普通人员</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || draftStaff.length >= candidates.filter(
                  (candidate) => candidate.id !== editor.values.chiefMemberId,
                ).length}
                onClick={() => changeDraftStaff([...draftStaff, { tenantMemberId: null, position: null }])}
              >
                添加人员
              </Button>
            </div>
            {draftStaff.map((row, index) => {
              const available = candidates
                .filter(({ id }) => id !== editor.values.chiefMemberId
                  && !draftStaff.some((other) => other !== row && other.tenantMemberId === id))
                .map(({ id, displayName }) => ({ value: id, label: displayName }))
              const updateRow = (values: Partial<StaffDraft>) => {
                changeDraftStaff(draftStaff.map((item) => item === row ? { ...item, ...values } : item))
              }
              return (
                <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
                  <Select<string>
                    value={row.tenantMemberId}
                    items={available}
                    disabled={saving}
                    onValueChange={(tenantMemberId) => updateRow({ tenantMemberId })}
                  >
                    <SelectTrigger className="w-full" aria-label={`普通人员 ${index + 1}`}>
                      <SelectValue placeholder="请选择人员" />
                    </SelectTrigger>
                    <SelectContent>
                      {available.map(({ value, label }) => (
                        <SelectItem key={value} value={value}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select<ProjectStaffPosition>
                    value={row.position}
                    items={staffPositions}
                    disabled={saving}
                    onValueChange={(position) => updateRow({ position })}
                  >
                    <SelectTrigger className="w-full" aria-label={`岗位 ${index + 1}`}>
                      <SelectValue placeholder="请选择岗位" />
                    </SelectTrigger>
                    <SelectContent>
                      {staffPositions.map(({ value, label }) => (
                        <SelectItem key={value} value={value}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saving}
                    onClick={() => changeDraftStaff(draftStaff.filter((item) => item !== row))}
                  >
                    移除
                  </Button>
                </div>
              )
            })}
          </div>
        ) : null}
        {canManage ? (
          <div className="cspms-form-section space-y-2" data-testid="project-seal-field">
            <Label htmlFor="project-seal-input">上传电子章</Label>
            <div className="flex items-start gap-3">
              <div className="relative flex size-24 items-center justify-center overflow-hidden rounded-md border border-dashed bg-muted/40">
                <button
                  type="button"
                  aria-label="上传电子章"
                  className="absolute inset-0 flex items-center justify-center"
                  disabled={saving}
                  onClick={() => sealInputRef.current?.click()}
                >
                  {sealPreviewUrl !== null ? (
                    <img
                      src={sealPreviewUrl}
                      alt="电子章预览"
                      className="size-full object-contain"
                    />
                  ) : (
                    <Plus className="size-5 text-muted-foreground" aria-hidden="true" />
                  )}
                </button>
                {/* 不设 accept：文件类型/大小完全由后端与既有基础设施决定，前端不校验。 */}
                <input
                  ref={sealInputRef}
                  id="project-seal-input"
                  type="file"
                  className="sr-only"
                  aria-label="选择电子章文件"
                  disabled={saving}
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null
                    chooseSealFile(file)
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
                    disabled={saving}
                    onClick={() => sealInputRef.current?.click()}
                  >
                    {sealPreviewUrl !== null || sealFile !== null ? "更换" : "选择文件"}
                  </Button>
                  {sealPreviewUrl !== null ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label="预览电子章"
                      disabled={saving}
                      onClick={() => window.open(sealPreviewUrl, "_blank", "noopener,noreferrer")}
                    >
                      预览
                    </Button>
                  ) : null}
                  {sealCanDelete ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label="删除电子章"
                      disabled={saving}
                      onClick={removeSeal}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      删除
                    </Button>
                  ) : null}
                </ActionMenu>
                {sealFile !== null ? (
                  <p className="ly-footnote text-muted-foreground">{sealFile.name}</p>
                ) : null}
                {sealFile !== null && !canInlineSealPreview(sealFile.type) ? (
                  <p className="ly-footnote text-muted-foreground">
                    该文件不是可内联预览的图片格式，保存后按附件下载。
                  </p>
                ) : null}
                {sealFile === null && sealExistingNonInline && !sealRemoveExisting ? (
                  <p className="ly-footnote text-muted-foreground">
                    已有电子章不是可内联预览的图片格式，可删除或重新选择。
                  </p>
                ) : null}
                {sealExistingError !== undefined ? (
                  <p role="status" className="ly-footnote text-muted-foreground">
                    {sealExistingError}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </FormDialog>

      <ProjectStaffDialog
        open={staffProject !== null}
        onOpenChange={(open) => {
          if (!open) setStaffProject(null)
        }}
        project={staffProject}
        candidates={candidates}
        readOnly={staffProject?.status === "closed"}
        onMembershipChange={refresh}
        api={api}
      />
    </div>
  )
}
