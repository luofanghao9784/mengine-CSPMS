import { useEffect, useMemo, useState } from "react"
import { Plus, Search } from "lucide-react"

import { BatchBar, ListPage, type ListColumn } from "@/components/list"
import { FormDialog } from "@/components/form-dialog"
import type {
  FormDialogField,
  FormDialogFieldOption,
  FormDialogGroup,
  FormDialogValues,
} from "@/components/form-dialog"
import { StatusTag } from "@/components/business/status-tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
  listChiefCandidates,
  listCompanyProjects,
  listProjectStaff,
  removeProjectStaffMember,
  transitionCompanyProject,
  updateCompanyProject,
  updateProjectStaffPosition,
  type ChiefCandidate,
  type CompanyProject,
  type CompanyProjectList,
  type CompanyProjectStatus,
} from "@/lib/api/company-projects"
import type { ApiResult } from "@/lib/api/client"
import type { ApiError, NetworkError } from "@/lib/api/errors"

import {
  NO_CHIEF_VALUE,
  PROJECT_STATUS_TRANSITIONS,
  chiefMemberIdFromValue,
  chiefValueFromMember,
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
  createCompanyProject: typeof createCompanyProject
  updateCompanyProject: typeof updateCompanyProject
  transitionCompanyProject: typeof transitionCompanyProject
  batchCloseCompanyProjects: typeof batchCloseCompanyProjects
  batchDeleteCompanyProjects: typeof batchDeleteCompanyProjects
  deleteCompanyProject: typeof deleteCompanyProject
  listProjectStaff: typeof listProjectStaff
  addProjectStaffMember: typeof addProjectStaffMember
  updateProjectStaffPosition: typeof updateProjectStaffPosition
  removeProjectStaffMember: typeof removeProjectStaffMember
}

const defaultApi: CompanyProjectsApi = {
  listCompanyProjects,
  listChiefCandidates,
  createCompanyProject,
  updateCompanyProject,
  transitionCompanyProject,
  batchCloseCompanyProjects,
  batchDeleteCompanyProjects,
  deleteCompanyProject,
  listProjectStaff,
  addProjectStaffMember,
  updateProjectStaffPosition,
  removeProjectStaffMember,
}

const PAGE_SIZE = 10
const ALL_STATUS_VALUE = "__all__"

type Feedback = { kind: "success" | "error"; message: string }

type EditorState = {
  project: CompanyProject | null
  values: ProjectFormValues
}

function emptyValues(): ProjectFormValues {
  return {
    name: "",
    startDate: "",
    endDate: "",
    chiefMemberId: NO_CHIEF_VALUE,
  }
}

function valuesFromProject(project: CompanyProject): ProjectFormValues {
  return {
    name: project.name,
    startDate: project.startDate,
    endDate: project.endDate ?? "",
    chiefMemberId: chiefValueFromMember(project.chiefSupervisor?.memberId),
  }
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
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [refreshKey, setRefreshKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [candidates, setCandidates] = useState<ChiefCandidate[]>([])
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [formDirty, setFormDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const [staffProject, setStaffProject] = useState<CompanyProject | null>(null)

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
    setEditor({ project: null, values: emptyValues() })
    setFormDirty(false)
    setFormError(undefined)
  }

  const openEdit = (project: CompanyProject) => {
    setEditor({ project, values: valuesFromProject(project) })
    setFormDirty(false)
    setFormError(undefined)
  }

  const closeEditor = () => {
    setEditor(null)
    setFormDirty(false)
    setFormError(undefined)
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
    setFeedback({ kind: "success", message: `项目「${project.name}」已删除` })
    refresh()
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
    if (editor === null) return false
    const formValues: ProjectFormValues = {
      name: values.name ?? "",
      startDate: values.startDate ?? "",
      endDate: values.endDate ?? "",
      chiefMemberId: values.chiefMemberId ?? NO_CHIEF_VALUE,
    }
    const validationMessage = validateProjectForm(formValues)
    if (validationMessage !== null) {
      setFormError(validationMessage)
      return false
    }

    setSaving(true)
    setFormError(undefined)
    try {
      const chiefMemberId = chiefMemberIdFromValue(formValues.chiefMemberId)
      const result =
        editor.project === null
          ? await api.createCompanyProject({
              name: formValues.name.trim(),
              startDate: formValues.startDate,
              endDate: formValues.endDate.length > 0 ? formValues.endDate : null,
              chiefMemberId,
            })
          : await api.updateCompanyProject(editor.project.id, {
              name: formValues.name.trim(),
              startDate: formValues.startDate,
              endDate: formValues.endDate.length > 0 ? formValues.endDate : null,
              chiefMemberId,
            })
      if (!result.ok) {
        setFormError(mutationErrorMessage(result.error))
        return false
      }
      setFeedback({
        kind: "success",
        message: editor.project === null ? "项目已创建" : "项目已更新",
      })
      closeEditor()
      refresh()
      return true
    } finally {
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
        id: "chiefMemberId",
        groupId: "basic",
        label: "负责人（总监）",
        type: "select",
        options: chiefOptions,
      },
    ],
    [chiefOptions],
  )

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
              <Button size="sm" variant="destructive" onClick={() => void runDelete(row)}>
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
            confirmTitle: "结束所选项目？",
            confirmDescription: `将结束 ${closeableSelectedIds.length} 个项目，跳过 ${closeSkippedCount} 个不可结束项目。不符合状态的项目会单独返回失败。`,
            confirmLabel: "确认结束",
            onAction: (ids) => void runBatchClose(ids),
          },
          {
            id: "batch-delete",
            label: "删除项目",
            variant: "destructive",
            visible: canDelete,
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
        selectable={canManage || canDelete}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorTitle="项目列表加载失败"
        errorDescription={loadError ?? "请稍后重试。"}
        onRetry={refresh}
        emptyTitle="暂无项目"
        emptyDescription="当前筛选条件下没有项目，可调整筛选或新建项目。"
      />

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
            : "修改项目名称、时间或负责人。")
        }
        descriptionRole={formError ? "alert" : undefined}
        groups={formGroups}
        fields={formFields}
        values={editor?.values ?? emptyValues()}
        dirty={formDirty}
        onFieldChange={(fieldId, value) => {
          setEditor((current) =>
            current === null
              ? current
              : { ...current, values: { ...current.values, [fieldId]: value } },
          )
          setFormDirty(true)
        }}
        onCancel={closeEditor}
        onDraft={() => {
          setFeedback({ kind: "success", message: "表单已暂存。" })
        }}
        onSave={saveEditor}
        className={saving ? "pointer-events-none opacity-80" : undefined}
      />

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
