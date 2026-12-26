import { FilterActions } from "@/components/list/filter-actions"
import { FilterSelect } from "@/components/list/filter-select"
import { Switch, SearchField, Toolbar } from "@lanyun/ui"
import { ChoiceSegments } from "@/components/ui/radio-group"
import { PageHelp } from "@/components/ui/popover"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Pencil, Plus } from "lucide-react"

import { localDateInUtc8 } from "@/components/daily-records/catalog"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { BatchBar, ListPage } from "@/components/list"
import type { ListColumn } from "@/components/list"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { formatCompanyProjectOption, listAllCompanyProjectOptions } from "@/lib/api/company-project-options"
import { listCompanyParties } from "@/lib/api/parties"

import { createWorkersApi } from "./workers-api"
import type {
  WorkerGender,
  WorkerRow,
  WorkerWriteInput,
  WorkersApi,
  WorkersViewer,
} from "./types"

const PAGE_SIZE = 10
/** 下拉里的「不选择」用哨兵值，提交前转成 null。 */
const NONE = "none"

const GENDER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "none", label: "未选择" },
  { value: "male", label: "男" },
  { value: "female", label: "女" },
]

const EMPTY_VALUES: FormDialogValues = {
  name: "",
  gender: "male",
  hometown: "",
  entryTime: "",
  screenTime: "",
  tel: "",
  partyId: NONE,
  projectId: NONE,
  position: "",
  isMigrantWorker: "no",
  isUnpaidWages: "no",
  isSignAContract: "no",
}

interface ProjectOption {
  readonly id: string
  readonly name: string
}

interface ContractorOption {
  readonly id: string
  readonly name: string
}

export interface WorkersPageProps {
  /** 当前公司有效权限点；写操作按钮按 `company.worker.manage` 显隐。 */
  permissions: ReadonlySet<string>
  /** 本公司项目，用于「工作项目」下拉。 */
  projects: readonly ProjectOption[]
  api?: WorkersApi
}

export function genderLabel(gender: WorkerGender | null): string {
  if (gender === "male") return "男"
  if (gender === "female") return "女"
  return "—"
}

function yesNoLabel(value: boolean): string {
  return value ? "是" : "否"
}

/** 与后端一致的前端预校验；服务端仍独立校验。 */
export function validateWorkerForm(values: FormDialogValues): string | null {
  const tel = values.tel?.trim() ?? ""
  if (tel.length > 0 && !/^\d{11}$/u.test(tel)) {
    return "手机号须为 11 位数字"
  }
  const entry = values.entryTime?.trim() ?? ""
  const screen = values.screenTime?.trim() ?? ""
  if (entry.length > 0 && screen.length > 0 && screen < entry) {
    return "出场时间不得早于进场时间"
  }
  return null
}

function valuesFromRow(row: WorkerRow): FormDialogValues {
  return {
    name: row.name,
    gender: row.gender ?? NONE,
    hometown: row.hometown ?? "",
    entryTime: row.entryTime ?? "",
    screenTime: row.screenTime ?? "",
    // 列表返回的是脱敏手机号，编辑时留空表示不修改。
    tel: "",
    partyId: row.partyId ?? NONE,
    projectId: row.projectId ?? NONE,
    position: row.position ?? "",
    isMigrantWorker: row.isMigrantWorker ? "yes" : "no",
    isUnpaidWages: row.isUnpaidWages ? "yes" : "no",
    isSignAContract: row.isSignAContract ? "yes" : "no",
  }
}

function buildInput(values: FormDialogValues, editing: boolean): WorkerWriteInput {
  const optional = (value: string | undefined): string | null => {
    const trimmed = value?.trim() ?? ""
    return trimmed.length === 0 ? null : trimmed
  }
  const input: WorkerWriteInput = {
    name: values.name?.trim() ?? "",
    gender: values.gender === "male" || values.gender === "female" ? values.gender : null,
    hometown: optional(values.hometown),
    entryTime: optional(values.entryTime),
    screenTime: optional(values.screenTime),
    partyId: values.partyId === NONE || values.partyId === undefined ? null : values.partyId,
    projectId: values.projectId === NONE || values.projectId === undefined ? null : values.projectId,
    position: optional(values.position),
    isMigrantWorker: values.isMigrantWorker === "yes",
    isUnpaidWages: values.isUnpaidWages === "yes",
    isSignAContract: values.isSignAContract === "yes",
  }
  const tel = optional(values.tel)
  // 编辑时手机号留空表示保持原值，不能提交成 null 把号码清掉。
  return editing && tel === null ? input : { ...input, tel }
}

export function WorkersPage({ permissions, projects, api: injectedApi }: WorkersPageProps) {
  const canManageByPermission = permissions.has("company.worker.manage")
  const api = useMemo(() => injectedApi ?? createWorkersApi(), [injectedApi])

  const [nameInput, setNameInput] = useState("")
  const [projectFilter, setProjectFilter] = useState("")
  const [partyFilter, setPartyFilter] = useState("")
  const [siteFilter, setSiteFilter] = useState("")
  const [applied, setApplied] = useState<{ name?: string; projectId?: string; partyId?: string; onSite?: boolean }>({})
  const [page, setPage] = useState(1)

  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [rows, setRows] = useState<WorkerRow[]>([])
  const [total, setTotal] = useState(0)
  const [viewer, setViewer] = useState<WorkersViewer>({ canManage: false })
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)

  const canListProjects = permissions.has("company.project.view")
  const [openProjects, setOpenProjects] = useState<readonly ProjectOption[]>([])
  const [contractors, setContractors] = useState<ContractorOption[]>([])

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<WorkerRow | null>(null)
  const [values, setValues] = useState<FormDialogValues>(EMPTY_VALUES)
  const [formError, setFormError] = useState<string | undefined>(undefined)
  const [dirty, setDirty] = useState(false)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined)
  const [deleting, setDeleting] = useState(false)

  const canManage = canManageByPermission && viewer.canManage

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoadState("loading")
    setLoadError(undefined)
    const run = async () => {
      try {
        const result = await api.list({
          page,
          pageSize: PAGE_SIZE,
          ...applied,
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
  }, [api, applied, page, reloadKey])

  useEffect(() => {
    if (!canManageByPermission) return
    let cancelled = false
    const loadContractors = async () => {
      const options: ContractorOption[] = []
      for (let page = 1; !cancelled; page += 1) {
        const result = await listCompanyParties({ type: "contractor", search: "", page, pageSize: 100 })
        if (cancelled) return
        if (!result.ok) {
          setActionError(result.error.message || "施工单位列表加载失败")
          return
        }
        options.push(...result.data.items.map(({ id, name }) => ({ id, name })))
        if (options.length >= result.data.total || result.data.items.length === 0) break
      }
      if (!cancelled) setContractors(options)
    }
    void loadContractors()
      .catch((error: unknown) => {
        if (cancelled) return
        setActionError(error instanceof Error ? error.message : "施工单位列表加载失败")
      })
    return () => {
      cancelled = true
    }
  }, [canManageByPermission, reloadKey])

  useEffect(() => {
    if (!formOpen || !canListProjects) return
    let current = true
    setOpenProjects([])
    void listAllCompanyProjectOptions(true).then((result) => {
      if (!current) return
      if (!result.ok) {
        setFormError(result.error.message)
        return
      }
      setOpenProjects(result.data.map((item) => ({ id: item.id, name: formatCompanyProjectOption(item) })))
    })
    return () => { current = false }
  }, [formOpen, canListProjects])

  const applyFilters = () => {
    const name = nameInput.trim()
    setApplied({
      ...(name ? { name } : {}),
      ...(projectFilter ? { projectId: projectFilter } : {}),
      ...(partyFilter ? { partyId: partyFilter } : {}),
      ...(siteFilter ? { onSite: siteFilter === "on" } : {}),
    })
    setSelectedIds(new Set())
    setPage(1)
  }

  const resetFilters = () => {
    setNameInput("")
    setProjectFilter("")
    setPartyFilter("")
    setSiteFilter("")
    setApplied({})
    setSelectedIds(new Set())
    setPage(1)
  }

  const openCreate = () => {
    setEditing(null)
    setValues(EMPTY_VALUES)
    setFormError(undefined)
    setDirty(false)
    setFormOpen(true)
  }

  const openEdit = (row: WorkerRow) => {
    setEditing(row)
    setValues(valuesFromRow(row))
    setFormError(undefined)
    setDirty(false)
    setFormOpen(true)
  }

  const submitForm = async (formValues: FormDialogValues): Promise<boolean> => {
    setFormError(undefined)
    const validation = validateWorkerForm(formValues)
    if (validation !== null) {
      setFormError(validation)
      return false
    }
    const input = buildInput(formValues, editing !== null)
    const result = editing === null
      ? await api.create(input)
      : await api.update(editing.id, { ...input, expectedProjectId: editing.projectId })
    if (!result.ok) {
      setFormError(result.error.message.length > 0 ? result.error.message : "保存失败，请稍后再试")
      return false
    }
    setFormOpen(false)
    setEditing(null)
    setDirty(false)
    reload()
    return true
  }

  const confirmDelete = async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setDeleting(true)
    setActionError(undefined)
    const result = await api.remove(ids)
    setDeleting(false)
    if (!result.ok) {
      setDeleteError(result.error.message.length > 0 ? result.error.message : "删除失败，请稍后再试")
      return
    }
    setDeleteOpen(false)
    setDeleteError(undefined)
    setSelectedIds(new Set())
    reload()
  }

  const partyOptions = useMemo<readonly { value: string; label: string }[]>(
    () => [{ value: NONE, label: "未选择" }, ...contractors.map((item) => ({ value: item.id, label: item.name }))],
    [contractors],
  )

  const projectOptions = useMemo(() => {
    const available = canListProjects ? openProjects : projects
    const options = available.map((item) => ({ value: item.id, label: item.name }))
    // 已结束的原项目仍须回显，不能作为其他人员的调入目标。
    if (editing?.projectId && !available.some((item) => item.id === editing.projectId)) {
      options.unshift({ value: editing.projectId, label: editing.projectName ?? "原项目" })
    }
    return [{ value: NONE, label: "未选择" }, ...options]
  }, [canListProjects, openProjects, projects, editing])

  const changeField = (fieldId: string, value: string) => {
    setValues((previous) => {
      if (editing && fieldId === "projectId" && previous.projectId !== value) {
        const original = value === (editing.projectId ?? NONE)
        return {
          ...previous, projectId: value,
          entryTime: original ? editing.entryTime ?? "" : value === NONE ? "" : localDateInUtc8(),
          screenTime: original ? editing.screenTime ?? "" : "",
        }
      }
      return { ...previous, [fieldId]: value }
    })
    setDirty(true)
    setFormError(undefined)
  }

  const formFields = useMemo<FormDialogField[]>(
    () => [
      { id: "name", groupId: "basic", label: "员工姓名", required: true },
      { id: "gender", groupId: "basic", label: "性别", type: "custom" },
      { id: "hometown", groupId: "basic", label: "籍贯", fullWidth: true },
      { id: "entryTime", groupId: "basic", label: "进场时间", type: "date" },
      { id: "screenTime", groupId: "basic", label: "出场时间", type: "date" },
      { id: "tel", groupId: "basic", fullWidth: true, label: editing === null ? "手机号" : "手机号（留空则不修改）", placeholder: "11 位数字" },
      { id: "partyId", groupId: "work", label: "所属单位", type: "select", options: [...partyOptions] },
      { id: "projectId", groupId: "work", label: "工作项目", type: "select", options: [...projectOptions] },
      { id: "position", groupId: "work", label: "工种" },
      { id: "isMigrantWorker", groupId: "work", label: "是否农民工", type: "custom" },
      { id: "isUnpaidWages", groupId: "work", label: "是否拖欠工资", type: "custom" },
      { id: "isSignAContract", groupId: "work", label: "是否签订合同", type: "custom" },
    ],
    [editing, partyOptions, projectOptions],
  )

  const columns = useMemo<ListColumn<WorkerRow>[]>(() => {
    const base: ListColumn<WorkerRow>[] = [
      { id: "name", header: "人员名字", render: (row) => row.name },
      {
        id: "project",
        header: "所在项目",
        render: (row) => (
          <div className="whitespace-normal break-words">
            <span className="line-clamp-2" title={row.projectName ?? undefined}>{row.projectName ?? "—"}</span>
            {row.onSite !== undefined && (
              <div className="ly-footnote">
                {!row.projectId ? "未分配" : row.onSite ? "今日在场" :
                  row.screenTime && row.screenTime <= localDateInUtc8() ? "已出场" : "未进场"}
              </div>
            )}
          </div>
        ),
      },
      { id: "position", header: "人员岗位", render: (row) => <span className="line-clamp-2" title={row.position ?? undefined}>{row.position ?? "—"}</span> },
      { id: "party", header: "所属单位", render: (row) => <span className="line-clamp-2" title={row.partyName ?? undefined}>{row.partyName ?? "—"}</span> },
      { id: "tel", header: "联系方式", className: "tnum", render: (row) => row.telMasked ?? "—" },
      { id: "isMigrantWorker", header: "是否农民工", className: "w-24", render: (row) => yesNoLabel(row.isMigrantWorker) },
      { id: "gender", header: "性别", className: "w-16", render: (row) => genderLabel(row.gender) },
    ]
    if (!canManage) {
      return base
    }
    return [
      ...base,
      {
        id: "actions",
        header: "操作",
        className: "w-24",
        render: (row) => (
          <Button variant="outline" size="xs" onClick={() => openEdit(row)}>
            <Pencil className="size-3.5" aria-hidden="true" />
            编辑
          </Button>
        ),
      },
    ]
  }, [canManage])

  const filters = (
    <div className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <Toolbar className="page-toolbar"
        actions={<>
          <PageHelp>维护本公司施工人员花名册。</PageHelp>
          {canManage ? (
            <div className="flex items-center gap-2">
              <Button onClick={openCreate}>
                <Plus aria-hidden="true" />
                添加施工人员
              </Button>
            </div>
          ) : null}
        </>}
      >
        <label className="grid gap-1 ly-body">
          <FilterSelect
            className="max-w-48" aria-label="项目筛选" value={projectFilter}
            onValueChange={setProjectFilter}
            options={[
              { value: "", label: "全部项目" },
              ...projects.map((item) => ({ value: item.id, label: item.name })),
            ]}
          />
        </label>
        {canManage && (
          <label className="grid gap-1 ly-body">
            <FilterSelect
              className="max-w-44" aria-label="单位筛选" value={partyFilter}
              onValueChange={setPartyFilter}
              options={[
                { value: "", label: "全部施工单位" },
                ...contractors.map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
          </label>
        )}
        <label className="grid gap-1 ly-body">
          <FilterSelect
            aria-label="在场状态" value={siteFilter} onValueChange={setSiteFilter}
            options={[
              { value: "", label: "全部状态" },
              { value: "on", label: "今日在场" },
              { value: "off", label: "今日不在场" },
            ]}
          />
        </label>
        <div className="space-y-1">
          <Label htmlFor="worker-name-filter">人员名字</Label>
          <SearchField aria-label={undefined}
            id="worker-name-filter"
            value={nameInput}
            placeholder="搜索人员名字"
            className="w-48"
            onChange={(event) => setNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) applyFilters()
            }}
          />
        </div>
        <FilterActions onQuery={applyFilters} onReset={resetFilters} />
      </Toolbar>
      {actionError ? (
        <p role="alert" className="ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}
    </div>
  )

  return (
    <div className="cspms-page w-full space-y-4">
      <h2 className="sr-only">施工人员管理</h2>

      <ListPage
        primaryColumn="name"
        loadState={loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
        appliedFilters={{
          onClear: resetFilters,
          items: [
            {
              label: "项目",
              value: projects.find((item) => item.id === applied.projectId)?.name,
              remove: () => {
                setProjectFilter("")
                setApplied({ ...applied, projectId: undefined })
                setPage(1)
                setSelectedIds(new Set())
              },
            },
            {
              label: "单位",
              value: contractors.find((item) => item.id === applied.partyId)?.name,
              remove: () => {
                setPartyFilter("")
                setApplied({ ...applied, partyId: undefined })
                setPage(1)
                setSelectedIds(new Set())
              },
            },
            {
              label: "在场状态",
              value: applied.onSite === undefined ? "" : applied.onSite ? "今日在场" : "今日不在场",
              remove: () => {
                setSiteFilter("")
                setApplied({ ...applied, onSite: undefined })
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
        selectable={canManage}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无数据"
        emptyDescription="当前筛选条件下没有施工人员，可以调整筛选条件后重试。"
      />
      <BatchBar
        selectedIds={selectedIds}
        onDeselectAll={() => setSelectedIds(new Set())}
        actions={[
          {
            id: "delete",
            label: "删除施工人员档案",
            visible: canManage,
            onAction: () => {
              setDeleteError(undefined)
              setDeleteOpen(true)
            },
          },
        ]}
      />

      <FormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        title="员工信息"
        groups={[
          { id: "basic", title: "基本信息" },
          { id: "work", title: "任职信息", columns: 3 },
        ]}
        fields={formFields}
        values={values}
        dirty={dirty}
        hideDraftAction
        saveLabel={editing ? "保存修改" : "添加施工人员"}
        onFieldChange={changeField}
        renderField={(field, { fieldId }) => {
          if (field.type !== "custom") return undefined
          if (field.id === "gender") {
            return (
              <ChoiceSegments
                id={fieldId}
                label={field.label}
                options={GENDER_OPTIONS}
                value={values.gender ?? NONE}
                onChange={(value) => changeField(field.id, value)}
              />
            )
          }
          return (
            <Switch
              id={fieldId}
              label={field.label}
              checked={values[field.id] === "yes"}
              onChange={(checked) => changeField(field.id, checked ? "yes" : "no")}
            />
          )
        }}
        onCancel={() => {
          setEditing(null)
          setValues(EMPTY_VALUES)
          setFormError(undefined)
          setDirty(false)
        }}
        onDraft={() => undefined}
        submitError={formError}
        onSave={submitForm}
      >
        {editing && values.projectId !== (editing.projectId ?? NONE) && (
          <p className="ly-body text-muted-foreground">
            {values.projectId === NONE ? "保存后解除原项目分配，保留已在场的历史。" :
              "进场时间为调入日期，默认为今天。原项目从该日起不再计入在场人数。"}
          </p>
        )}
        {editing && !!editing.previousProjects?.length && (
          <section className="space-y-1 ly-body" aria-label="转场记录">
            <h3 className="font-medium">转场前的在场记录</h3>
            {editing.previousProjects.map((item) => (
              <p className="text-muted-foreground" key={item.enteredOn}>
                {item.projectName} · {item.enteredOn} 进场 · {item.leftOn} 出场
              </p>
            ))}
          </section>
        )}
      </FormDialog>

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteOpen(false)
            setDeleteError(undefined)
          }
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>删除施工人员档案</DialogTitle>
            <DialogDescription>
              将删除 {selectedIds.size} 份施工人员档案，仅影响花名册，不删除登录账号。
            </DialogDescription>
            <ul className="max-h-40 overflow-auto ly-body" aria-label="待删除人员">
              {rows.filter(row => selectedIds.has(row.id)).map(row => (
                <li key={row.id} className="wrap-anywhere">
                  {row.name}{row.projectName && ` · ${row.projectName}`}
                </li>
              ))}
            </ul>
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
                setDeleteOpen(false)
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
    </div>
  )
}