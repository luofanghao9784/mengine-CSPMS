import { useCallback, useEffect, useMemo, useState } from "react"
import { Plus, Search, Trash2 } from "lucide-react"

import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { ListPage } from "@/components/list"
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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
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

const YES_NO_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "no", label: "否" },
  { value: "yes", label: "是" },
]

const EMPTY_VALUES: FormDialogValues = {
  name: "",
  gender: "male",
  idCardLast6: "",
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
  const idCard = values.idCardLast6?.trim() ?? ""
  if (idCard.length > 0 && !/^\d{6}$/u.test(idCard)) {
    return "身份证后六位须为 6 位数字"
  }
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
    idCardLast6: row.idCardLast6 ?? "",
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
    idCardLast6: optional(values.idCardLast6),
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
  const [appliedName, setAppliedName] = useState("")
  const [page, setPage] = useState(1)

  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [rows, setRows] = useState<WorkerRow[]>([])
  const [total, setTotal] = useState(0)
  const [viewer, setViewer] = useState<WorkersViewer>({ canManage: false })
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)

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
          ...(appliedName.length > 0 ? { name: appliedName } : {}),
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
  }, [api, appliedName, page, reloadKey])

  useEffect(() => {
    if (!canManageByPermission) return
    let cancelled = false
    void listCompanyParties({ type: "contractor", search: "", page: 1, pageSize: 100 })
      .then((result) => {
        if (cancelled) return
        if (!result.ok) {
          setActionError(result.error.message.length > 0 ? result.error.message : "施工单位列表加载失败")
          return
        }
        setContractors(result.data.items.map((item) => ({ id: item.id, name: item.name })))
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setActionError(error instanceof Error ? error.message : "施工单位列表加载失败")
      })
    return () => {
      cancelled = true
    }
  }, [canManageByPermission, reloadKey])

  const applyFilters = () => {
    setAppliedName(nameInput.trim())
    setPage(1)
  }

  const resetFilters = () => {
    setNameInput("")
    setAppliedName("")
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
    const result = editing === null ? await api.create(input) : await api.update(editing.id, input)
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

  const projectOptions = useMemo<readonly { value: string; label: string }[]>(
    () => [{ value: NONE, label: "未选择" }, ...projects.map((item) => ({ value: item.id, label: item.name }))],
    [projects],
  )

  const formFields = useMemo<FormDialogField[]>(
    () => [
      { id: "name", groupId: "basic", label: "员工姓名", required: true },
      { id: "gender", groupId: "basic", label: "性别", type: "select", options: [...GENDER_OPTIONS] },
      { id: "idCardLast6", groupId: "basic", label: "身份证后六位", placeholder: "6 位数字" },
      { id: "hometown", groupId: "basic", label: "籍贯" },
      { id: "entryTime", groupId: "basic", label: "进场时间", type: "date" },
      { id: "screenTime", groupId: "basic", label: "出场时间", type: "date" },
      { id: "tel", groupId: "basic", label: editing === null ? "手机号" : "手机号（留空则不修改）", placeholder: "11 位数字" },
      { id: "partyId", groupId: "work", label: "所属单位", type: "select", options: [...partyOptions] },
      { id: "projectId", groupId: "work", label: "工作项目", type: "select", options: [...projectOptions] },
      { id: "position", groupId: "work", label: "工种" },
      { id: "isMigrantWorker", groupId: "work", label: "是否农民工", type: "select", options: [...YES_NO_OPTIONS] },
      { id: "isUnpaidWages", groupId: "work", label: "是否拖欠工资", type: "select", options: [...YES_NO_OPTIONS] },
      { id: "isSignAContract", groupId: "work", label: "是否签订合同", type: "select", options: [...YES_NO_OPTIONS] },
    ],
    [editing, partyOptions, projectOptions],
  )

  const columns = useMemo<ListColumn<WorkerRow>[]>(() => {
    const base: ListColumn<WorkerRow>[] = [
      { id: "name", header: "人员名字", render: (row) => row.name },
      { id: "tel", header: "联系方式", className: "tnum", render: (row) => row.telMasked ?? "—" },
      { id: "gender", header: "性别", className: "w-16", render: (row) => genderLabel(row.gender) },
      { id: "isMigrantWorker", header: "是否农民工", className: "w-24", render: (row) => yesNoLabel(row.isMigrantWorker) },
      { id: "position", header: "人员岗位", render: (row) => row.position ?? "—" },
      { id: "party", header: "所属单位", render: (row) => row.partyName ?? "—" },
      { id: "project", header: "所在项目", render: (row) => row.projectName ?? "—" },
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
          <Button variant="ghost" size="sm" onClick={() => openEdit(row)}>
            编辑
          </Button>
        ),
      },
    ]
  }, [canManage])

  const filters = (
    <div className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="worker-name-filter">人员名字</Label>
          <Input
            id="worker-name-filter"
            value={nameInput}
            placeholder="搜索人员名字"
            className="w-48"
            onChange={(event) => setNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyFilters()
            }}
          />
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
            <Button onClick={openCreate}>
              <Plus aria-hidden="true" />
              添加账号
            </Button>
            <Button
              variant="destructive"
              disabled={selectedIds.size === 0}
              onClick={() => {
                setDeleteError(undefined)
                setDeleteOpen(true)
              }}
            >
              <Trash2 aria-hidden="true" />
              删除账号
            </Button>
          </div>
        ) : null}
      </div>
      {actionError ? (
        <p role="alert" className="text-xs text-destructive">
          {actionError}
        </p>
      ) : null}
    </div>
  )

  return (
    <div className="mx-auto max-w-[1080px] space-y-4">
      <div>
        <h2 className="font-heading text-lg font-semibold">施工人员管理</h2>
        <p className="text-xs text-muted-foreground">维护本公司施工人员花名册。</p>
      </div>

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
        filters={filters}
        selectable={canManage}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无施工人员"
        emptyDescription="当前筛选条件下没有施工人员，可以调整筛选条件后重试。"
      />

      <FormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        title="员工信息"
        description="施工人员花名册信息；姓名必填，其余可按实际情况填写。"
        groups={[
          { id: "basic", title: "基本信息" },
          { id: "work", title: "任职信息" },
        ]}
        fields={formFields}
        values={values}
        dirty={dirty}
        hideDraftAction
        saveLabel="确认"
        cancelLabel="关闭"
        onFieldChange={(fieldId, value) => {
          setValues((previous) => ({ ...previous, [fieldId]: value }))
          setDirty(true)
          setFormError(undefined)
        }}
        onCancel={() => {
          setEditing(null)
          setValues(EMPTY_VALUES)
          setFormError(undefined)
          setDirty(false)
        }}
        onDraft={() => undefined}
        onSave={submitForm}
      >
        {formError ? (
          <p role="alert" className="text-xs text-destructive">
            {formError}
          </p>
        ) : null}
      </FormDialog>

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteOpen(false)
            setDeleteError(undefined)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除账号</DialogTitle>
            <DialogDescription>确定要删除吗？</DialogDescription>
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
                setDeleteOpen(false)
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
    </div>
  )
}