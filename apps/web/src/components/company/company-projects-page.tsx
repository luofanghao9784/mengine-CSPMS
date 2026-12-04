import { useEffect, useMemo, useRef, useState } from "react"
import { Plus, Search, Trash2 } from "lucide-react"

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
} from "./project-management"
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
  api = defaultApi,
}: {
  permissions: ReadonlySet<string>
  api?: CompanyProjectsApi
}) {
  const canManage = permissions.has("company.project.manage")
  const canDelete = permissions.has("company.project.delete")

  const [page, setPage] = useState(1)
  const [nameInput, setNameInput] = useState("")
  const [appliedName, setAppliedName] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>(ALL_STATUS_VALUE)
  const [items, setItems] = useState<CompanyProject[]>([])
  const [total, setTotal] = useState(0)
  /** 批量删除入口只在接口至少返回一行可删（已结束且有主管理员身份）时出现。 */
  const hasDeletableProjects = useMemo(
    () => items.some((item) => item.canDelete),
    [items],
  )
  const canBatchDelete = canDelete && hasDeletableProjects
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [candidates, setCandidates] = useState<ChiefCandidate[]>([])
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [formDirty, setFormDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()
  /** 使用费用输入的行内错误；非法时不提交。 */
  const [costError, setCostError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const [staffProject, setStaffProject] = useState<CompanyProject | null>(null)
  /** 单条删除二次确认：立达仅对已结束项目提供行内删除，点击先弹确认。 */
  const [pendingDelete, setPendingDelete] = useState<CompanyProject | null>(null)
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
    setLoadError(undefined)
    void api
      .listCompanyProjects({
        page,
        pageSize: PAGE_SIZE,
        name: appliedName.length > 0 ? appliedName : undefined,
        status: statusFilter === ALL_STATUS_VALUE ? undefined : (statusFilter as CompanyProjectStatus),
      })
      .then((result) => {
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
        setSelectedIds((current) => {
          const visible = new Set(result.data.items.map((item) => item.id))
          return new Set([...current].filter((id) => visible.has(id)))
        })
      })
    return () => {
      active = false
    }
  }, [api, page, appliedName, statusFilter, refreshKey])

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

  const openCreate = () => {
    resetSealState()
    const initial = emptyValues()
    setEditor({ project: null, values: initial, initialValues: initial })
    setFormDirty(false)
    setFormError(undefined)
    setCostError(undefined)
  }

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

  const runTransition = async (project: CompanyProject, to: CompanyProjectStatus) => {
    const result = await api.transitionCompanyProject(project.id, { to })
    if (!result.ok) {
      setFeedback({ kind: "error", message: mutationErrorMessage(result.error) })
      return
    }
    setFeedback({
      kind: "success",
      message: `项目「${project.name}」已更新为${COMPANY_PROJECT_STATUS_LABELS[to]}`,
    })
    refresh()
  }

  const runDelete = async (project: CompanyProject) => {
    const result = await api.deleteCompanyProject(project.id)
    if (!result.ok) {
      setFeedback({ kind: "error", message: mutationErrorMessage(result.error) })
      return
    }
    setFeedback({ kind: "success", message: "删除成功" })
    refresh()
  }

  /**
   * 列表行的只读预览入口：不依赖 manage 权限，也不依赖项目是否可编辑。
   * 点击时才做鉴权 GET；只有安全位图才用同源 object URL 打开新窗口。
   */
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
      const url = URL.createObjectURL(result.data.blob)
      window.open(url, "_blank", "noopener,noreferrer")
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      setFeedback({
        kind: "error",
        message:
          error instanceof Error ? `电子章预览失败：${error.message}` : "电子章预览失败，请稍后重试",
      })
    }
  }

  const runBatchClose = async (ids: ReadonlySet<string>) => {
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
      message: `批量结束完成：成功 ${succeeded} 个，失败 ${failed} 个`,
    })
    refresh()
  }

  const runBatchDelete = async (ids: ReadonlySet<string>) => {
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
      message: `批量删除完成：成功 ${succeeded} 个，失败 ${failed} 个`,
    })
    refresh()
  }

  const saveEditor = async (values: FormDialogValues): Promise<boolean> => {
    // 同步防重入：不依赖按钮 disabled 或 CSS；第一次保存的项目与电子章步骤全部结束前，
    // 回车/点击再次进入都直接返回，不会重复创建、更新或上传。
    if (savingRef.current) return false
    if (editor === null) return false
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
      ...candidates.map((candidate) => ({
        value: candidate.id,
        label: candidate.displayName,
      })),
    ]
    const currentChief = editor?.project?.chiefSupervisor
    if (currentChief && !options.some((option) => option.value === currentChief.memberId)) {
      options.push({ value: currentChief.memberId, label: currentChief.displayName })
    }
    return options
  }, [candidates, editor?.project?.chiefSupervisor])

  const formFields = useMemo<FormDialogField[]>(
    () => [
      { id: "name", groupId: "basic", label: "项目名称", required: true, placeholder: "如：项目名称" },
      { id: "startDate", groupId: "basic", label: "开始时间", type: "date", required: true },
      { id: "endDate", groupId: "basic", label: "结束时间", type: "date" },
      {
        id: "cost",
        groupId: "basic",
        label: "使用费用（元）",
        placeholder: "如：1234.50，最多 2 位小数",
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
        <div className="space-y-1.5">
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
            <p id={`${fieldId}-cost-error`} role="alert" className="text-xs text-destructive">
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
        type={field.type === "date" ? "date" : "text"}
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
      { id: "code", header: "项目编号", render: (row) => <span className="tnum">{row.code}</span> },
      { id: "name", header: "项目名称", render: (row) => row.name },
      {
        id: "memberCount",
        header: "项目人数",
        className: "tnum",
        render: (row) => row.memberCount,
      },
      {
        id: "workerCount",
        header: "施工人数",
        className: "tnum",
        render: (row) => row.workerCount,
      },
      { id: "startDate", header: "开始时间", render: (row) => row.startDate },
      {
        id: "status",
        header: "项目状态",
        render: (row) => <StatusTag status={COMPANY_PROJECT_STATUS_LABELS[row.status]} />,
      },
      {
        id: "chiefSupervisor",
        header: "负责人",
        render: (row) => row.chiefSupervisor?.displayName ?? "—",
      },
      {
        id: "actions",
        header: "操作",
        render: (row) => (
          <div className="flex flex-wrap items-center gap-1">
            {/* 只读预览入口：只看列表行的 hasSeal，不依赖 manage 权限或项目可编辑状态。 */}
            {row.hasSeal ? (
              <Button size="sm" variant="ghost" onClick={() => void previewSeal(row)}>
                预览电子章
              </Button>
            ) : null}
            {canManage && row.status !== "closed" ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setStaffProject(row)}>
                  普通人员
                </Button>
                <Button size="sm" variant="ghost" onClick={() => openEdit(row)}>
                  编辑
                </Button>
              </>
            ) : null}
            {canManage
              ? PROJECT_STATUS_TRANSITIONS[row.status].map((target) => (
                  <Button
                    key={target.to}
                    size="sm"
                    variant="outline"
                    onClick={() => void runTransition(row, target.to)}
                  >
                    {target.label}
                  </Button>
                ))
              : null}
            {row.canDelete ? (
              <Button size="sm" variant="destructive" onClick={() => setPendingDelete(row)}>
                删除
              </Button>
            ) : null}
          </div>
        ),
      },
    ]
  }, [canManage])

  const filters = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          setPage(1)
          setAppliedName(nameInput.trim())
        }}
      >
        <div className="space-y-1">
          <label htmlFor="project-name-filter" className="text-xs text-muted-foreground">
            项目名称
          </label>
          <Input
            id="project-name-filter"
            value={nameInput}
            placeholder="按项目名称筛选"
            className="w-56"
            onChange={(event) => setNameInput(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="project-status-filter" className="text-xs text-muted-foreground">
            项目状态
          </label>
          <Select<string>
            value={statusFilter}
            items={[
              { value: ALL_STATUS_VALUE, label: "全部状态" },
              ...COMPANY_PROJECT_STATUSES.map((status) => ({
                value: status,
                label: COMPANY_PROJECT_STATUS_LABELS[status],
              })),
            ]}
            onValueChange={(value) => {
              setStatusFilter(value ?? ALL_STATUS_VALUE)
              setPage(1)
            }}
          >
            <SelectTrigger id="project-status-filter" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_STATUS_VALUE}>全部状态</SelectItem>
              {COMPANY_PROJECT_STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  {COMPANY_PROJECT_STATUS_LABELS[status]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" size="sm" variant="outline">
          <Search className="size-3.5" aria-hidden="true" />
          查询
        </Button>
      </form>
      {canManage ? (
        <Button size="sm" onClick={openCreate}>
          <Plus className="size-3.5" aria-hidden="true" />
          添加项目
        </Button>
      ) : null}
    </div>
  )

  return (
    <div className="mx-auto flex max-w-[1180px] flex-col gap-4">
      {feedback ? (
        <p
          role={feedback.kind === "error" ? "alert" : "status"}
          className={
            feedback.kind === "error"
              ? "rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
              : "rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700"
          }
        >
          {feedback.message}
        </p>
      ) : null}

      <BatchBar
        selectedIds={selectedIds}
        onDeselectAll={() => setSelectedIds(new Set())}
        actions={[
          {
            id: "batch-close",
            label: "结束项目",
            variant: "default",
            visible: canManage,
            requireConfirm: true,
            confirmTitle: "确定要结束吗？",
            confirmDescription: `将结束 ${closeableSelectedIds.length} 个项目，跳过 ${closeSkippedCount} 个不可结束项目。不符合状态的项目会单独返回失败。`,
            confirmLabel: "确认结束",
            onAction: (ids) => void runBatchClose(ids),
          },
          {
            id: "batch-delete",
            label: "删除项目",
            variant: "destructive",
            visible: canBatchDelete,
            requireConfirm: true,
            confirmTitle: "删除所选项目？",
            confirmDescription: `将删除 ${deletableSelectedIds.length} 个项目，跳过 ${deleteSkippedCount} 个不可删除项目。删除后不可恢复。`,
            onAction: (ids) => void runBatchDelete(ids),
          },
        ]}
      />

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={items}
        pagination={{
          total,
          page,
          pageSize: PAGE_SIZE,
          onPageChange: setPage,
        }}
        filters={filters}
        selectable={canManage || canBatchDelete}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorTitle="项目列表加载失败"
        errorDescription={loadError ?? "请稍后重试。"}
        onRetry={refresh}
        emptyTitle="暂无数据"
        emptyDescription="当前筛选条件下没有项目，可调整筛选或新建项目。"
      />

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>确定要删除此项目吗？删除后不可恢复</DialogTitle>
            <DialogDescription>
              {`项目「${pendingDelete?.name ?? ""}」将从列表中删除。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingDelete(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const project = pendingDelete
                setPendingDelete(null)
                if (project !== null) void runDelete(project)
              }}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <FormDialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) closeEditor()
        }}
        title={editor?.project === null ? "添加项目" : "编辑项目"}
        description={
          formError ??
          (editor?.project === null
            ? "填写项目信息，创建后状态为待审批。"
            : "修改项目名称、时间、负责人或使用费用。")
        }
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
        onDraft={() => {
          setFeedback({ kind: "success", message: "表单已暂存。" })
        }}
        onSave={saveEditor}
        disableSubmit={saving}
        preventDismiss={saving}
        className={saving ? "pointer-events-none opacity-80" : undefined}
      >
        {canManage ? (
          <div className="space-y-1.5 border-t pt-3" data-testid="project-seal-field">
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
                <div className="flex flex-wrap items-center gap-2">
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
                      variant="ghost"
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
                </div>
                {sealFile !== null ? (
                  <p className="text-xs text-muted-foreground">{sealFile.name}</p>
                ) : null}
                {sealFile !== null && !canInlineSealPreview(sealFile.type) ? (
                  <p className="text-xs text-muted-foreground">
                    该文件不是可内联预览的图片格式，保存后按附件下载。
                  </p>
                ) : null}
                {sealFile === null && sealExistingNonInline && !sealRemoveExisting ? (
                  <p className="text-xs text-muted-foreground">
                    已有电子章不是可内联预览的图片格式，可删除或重新选择。
                  </p>
                ) : null}
                {sealExistingError !== undefined ? (
                  <p role="status" className="text-xs text-muted-foreground">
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
