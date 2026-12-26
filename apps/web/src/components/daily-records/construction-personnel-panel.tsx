import { useCallback, useEffect, useMemo, useState } from "react"
import { Pencil } from "lucide-react"

import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { BatchBar, ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { localDateInUtc8 } from "./catalog"
import { createConstructionPersonnelApi } from "./construction-personnel-api"
import type {
  ConstructionPersonnelApi,
  ConstructionPersonnelItem,
  ConstructionPersonnelWriteInput,
} from "./construction-personnel-types"

const PAGE_SIZE = 10

const EMPTY_VALUES: FormDialogValues = {
  position: "",
  name: "",
  phone: "",
  certName: "",
  certNo: "",
  validUntil: "",
  handlingStatus: "",
  leaveTime: "",
}

function optional(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ""
  return trimmed.length === 0 ? null : trimmed
}

function valuesFromItem(item: ConstructionPersonnelItem): FormDialogValues {
  return {
    position: item.position ?? "",
    name: item.name,
    phone: item.phone ?? "",
    certName: item.certName ?? "",
    certNo: item.certNo ?? "",
    validUntil: item.validUntil ?? "",
    handlingStatus: item.handlingStatus ?? "",
    leaveTime: item.leaveTime ?? "",
  }
}

/** 与后端一致的前端预校验；服务端仍独立校验。 */
export function validatePersonnelForm(values: FormDialogValues): string | null {
  const name = values.name?.trim() ?? ""
  if (name.length === 0) return "姓名不能为空"
  return null
}

export function buildPersonnelInput(values: FormDialogValues): ConstructionPersonnelWriteInput {
  return {
    position: optional(values.position),
    name: values.name?.trim() ?? "",
    phone: optional(values.phone),
    certName: optional(values.certName),
    certNo: optional(values.certNo),
    validUntil: optional(values.validUntil),
    handlingStatus: optional(values.handlingStatus),
    leaveTime: optional(values.leaveTime),
  }
}

export interface ConstructionPersonnelPanelProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: ConstructionPersonnelApi
}

/** 审查审核「施工人员管理」页签：只读列表、修改与批量删除，没有「添加记录」。 */
export function ConstructionPersonnelPanel({
  projectId,
  permissions,
  api: injectedApi,
}: ConstructionPersonnelPanelProps) {
  const api = useMemo(() => injectedApi ?? createConstructionPersonnelApi(), [injectedApi])
  const canManage = permissions.has("project.record.update_own") || permissions.has("project.record.update_any")

  const [page, setPage] = useState(1)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [rows, setRows] = useState<ConstructionPersonnelItem[]>([])
  const [total, setTotal] = useState(0)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  const [editing, setEditing] = useState<ConstructionPersonnelItem | null>(null)
  const [formValues, setFormValues] = useState<FormDialogValues>(EMPTY_VALUES)
  const [formError, setFormError] = useState<string | undefined>(undefined)
  const [dirty, setDirty] = useState(false)

  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoadState("loading")
    setLoadError(undefined)
    const run = async () => {
      try {
        const result = await api.list(projectId, { page, pageSize: PAGE_SIZE })
        if (cancelled) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(result.error.message)
          return
        }
        setRows([...result.data.items])
        setTotal(result.data.total)
        setSelectedIds(new Set())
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
  }, [api, page, projectId, reloadKey])

  const openEdit = (row: ConstructionPersonnelItem) => {
    setEditing(row)
    setFormValues(valuesFromItem(row))
    setFormError(undefined)
    setDirty(false)
  }

  const submitForm = async (values: FormDialogValues): Promise<boolean> => {
    if (editing === null) return false
    const validation = validatePersonnelForm(values)
    if (validation !== null) {
      setFormError(validation)
      return false
    }
    setActionError(undefined)
    const result = await api.update(projectId, editing.id, buildPersonnelInput(values))
    if (!result.ok) {
      setFormError(result.error.message.length > 0 ? result.error.message : "保存失败，请稍后再试")
      return false
    }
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
    const result = await api.batchDelete(projectId, ids)
    setDeleting(false)
    if (!result.ok) {
      setActionError(result.error.message.length > 0 ? result.error.message : "删除失败，请稍后再试")
      return
    }
    setDeleteOpen(false)
    setSelectedIds(new Set())
    reload()
  }

  const formFields = useMemo<FormDialogField[]>(
    () => [
      { id: "position", groupId: "basic", label: "岗位名称" },
      { id: "name", groupId: "basic", label: "姓名", required: true },
      { id: "phone", groupId: "basic", label: "电话号码" },
      { id: "certName", groupId: "basic", label: "证书名称" },
      { id: "certNo", groupId: "basic", label: "证书编号" },
      { id: "validUntil", groupId: "basic", label: "有效期至", type: "date" },
      { id: "handlingStatus", groupId: "basic", label: "处理情况" },
      { id: "leaveTime", groupId: "basic", label: "离场时间", type: "date" },
    ],
    [],
  )

  const columns = useMemo<ListColumn<ConstructionPersonnelItem>[]>(() => {
    const base: ListColumn<ConstructionPersonnelItem>[] = [
      { id: "name", header: "姓名", render: (row) => row.name },
      { id: "position", header: "岗位名称", render: (row) => row.position ?? "—" },
      {
        id: "validUntil",
        header: "有效期",
        className: "ly-num ly-r text-right",
        render: (row) => {
          if (!row.validUntil) return "—"
          return (
            <div>
              <span>{row.validUntil}</span>
              {row.validUntil < localDateInUtc8() && <p className="ly-footnote text-destructive">已过期</p>}
            </div>
          )
        },
      },
      { id: "certName", header: "证书名称", render: (row) => row.certName ?? "—" },
      {
        id: "handlingStatus",
        header: "处理情况",
        render: (row) => (
          <span className="line-clamp-2" title={row.handlingStatus ?? undefined}>{row.handlingStatus ?? "—"}</span>
        ),
      },
      { id: "phone", header: "电话号码", className: "tnum", render: (row) => row.phone ?? "—" },
      { id: "certNo", header: "证书编号", className: "ly-code", render: (row) => row.certNo ?? "—" },
      {
        id: "index",
        header: "序号",
        className: "tnum w-12 text-right",
        render: (row) => {
          const index = rows.findIndex((item) => item.id === row.id)
          return index < 0 ? "—" : (page - 1) * PAGE_SIZE + index + 1
        },
      },
    ]
    if (!canManage) return base
    return [
      ...base,
      {
        id: "actions",
        header: "操作",
        className: "w-20",
        render: (row) =>
          row.canEdit ? (
            <Button variant="outline" size="xs" onClick={() => openEdit(row)}>
              <Pencil className="size-3.5" aria-hidden="true" />
              修改
            </Button>
          ) : (
            "—"
          ),
      },
    ]
  }, [canManage, page, rows])

  return (
    <div className="space-y-4">
      {actionError !== undefined ? (
        <p role="alert" className="ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}

      <ListPage
        primaryColumn="name"
        loadState={loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize: PAGE_SIZE, onPageChange: setPage }}
        selectable={canManage}
        isRowSelectable={(row) => row.canEdit}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无施工人员，人员来自人员资格审查的进场人员信息"
      />

      <BatchBar
        selectedIds={selectedIds}
        onDeselectAll={() => setSelectedIds(new Set())}
        actions={[{
          id: "delete",
          label: "批量删除",
          visible: canManage,
          onAction: () => {
            setActionError(undefined)
            setDeleteOpen(true)
          },
        }]}
      />

      <FormDialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null)
        }}
        title="修改记录"
        groups={[{ id: "basic", title: "人员信息", columns: 3 }]}
        fields={formFields}
        values={formValues}
        dirty={dirty}
        hideDraftAction
        onFieldChange={(fieldId, value) => {
          setFormValues((previous) => ({ ...previous, [fieldId]: value }))
          setDirty(true)
          setFormError(undefined)
        }}
        onCancel={() => {
          setEditing(null)
          setFormError(undefined)
          setDirty(false)
        }}
        onDraft={() => undefined}
        submitError={formError}
        onSave={submitForm}
      />

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>批量删除</DialogTitle>
            <DialogDescription>确认删除所选施工人员？此操作不可恢复。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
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