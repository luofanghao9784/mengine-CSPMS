import { useCallback, useEffect, useMemo, useState } from "react"
import { Plus, RotateCcw } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { ListPage } from "@/components/list"
import type { ListColumn } from "@/components/list"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import {
  PLATFORM_TENANT_PAGE_SIZE,
  createPlatformTenantsApi,
  type PlatformTenantCreateResult,
  type PlatformTenantDetail,
  type PlatformTenantRow,
  type PlatformTenantsApi,
} from "./platform-tenant-accounts-api"

const DIALOG_FIELDS: FormDialogField[] = [
  {
    id: "name",
    groupId: "company",
    label: "公司名称",
    required: true,
    placeholder: "测试-监理公司（测试）",
  },
  { id: "contactName", groupId: "company", label: "联系人姓名", required: true },
  { id: "contactPhone", groupId: "company", label: "联系人电话", required: true },
  { id: "remark", groupId: "company", label: "备注", type: "textarea" },
]

const EMPTY_VALUES: FormDialogValues = {
  name: "",
  contactName: "",
  contactPhone: "",
  remark: "",
}

export type PlatformTenantDialogMode = "create" | "edit"

/** 弹窗字段校验：必填项由 FormDialog 统一提示，这里补长度规则。 */
export function validatePlatformTenantValues(values: FormDialogValues): string | null {
  const name = values.name?.trim() ?? ""
  if (name.length === 0) return "请填写公司名称"
  if (name.length > 100) return "公司名称不得超过 100 字"
  const contactName = values.contactName?.trim() ?? ""
  if (contactName.length === 0) return "请填写联系人姓名"
  if (contactName.length > 50) return "联系人姓名不得超过 50 字"
  const phone = values.contactPhone?.trim() ?? ""
  if (/\s/u.test(phone)) return "联系人电话不能包含空格"
  if (phone.length < 3 || phone.length > 20) return "联系人电话长度需在 3–20 位"
  const remark = values.remark?.trim() ?? ""
  if (remark.length > 200) return "备注不得超过 200 字"
  return null
}

function formatFee(value: number | null): string {
  if (value === null) return "待接入"
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export interface PlatformTenantAccountsPageProps {
  api?: PlatformTenantsApi
  pageSize?: number
}

/**
 * F-88 平台级「监理公司账户设置」（对应立达平台级规格 §6.3）。
 *
 * 列顺序按规格：公司名称、联系人、联系方式、项目数、总计收费、操作；
 * 勾选列由 ListPage 提供。开通时联系人电话即首任主管理员登录手机号，
 * 初始口令只在开通后的弹窗里显示一次，不在列表、详情或日志中出现。
 */
export function PlatformTenantAccountsPage({
  api: injectedApi,
  pageSize = PLATFORM_TENANT_PAGE_SIZE,
}: PlatformTenantAccountsPageProps) {
  const api = useMemo(() => injectedApi ?? createPlatformTenantsApi(), [injectedApi])

  const [page, setPage] = useState(1)
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading")
  const [rows, setRows] = useState<PlatformTenantRow[]>([])
  const [total, setTotal] = useState(0)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  const [dialogMode, setDialogMode] = useState<PlatformTenantDialogMode | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [dialogValues, setDialogValues] = useState<FormDialogValues>(EMPTY_VALUES)
  const [dialogActive, setDialogActive] = useState(true)
  const [dialogDirty, setDialogDirty] = useState(false)
  const [dialogError, setDialogError] = useState<string | undefined>(undefined)
  const [openingDetail, setOpeningDetail] = useState(false)

  const [created, setCreated] = useState<PlatformTenantCreateResult | null>(null)

  const [pendingActive, setPendingActive] = useState<{ row: PlatformTenantRow; active: boolean } | null>(
    null,
  )
  const [pendingBusy, setPendingBusy] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoadState("loading")
    setLoadError(undefined)
    const run = async () => {
      try {
        const result = await api.list({ page, pageSize })
        if (cancelled) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(result.error.message)
          return
        }
        setRows([...result.data.items])
        setTotal(result.data.total)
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
  }, [api, page, pageSize, reloadKey])

  const clearDialog = () => {
    setDialogMode(null)
    setEditingId(null)
    setDialogValues(EMPTY_VALUES)
    setDialogActive(true)
    setDialogDirty(false)
    setDialogError(undefined)
  }

  const openCreate = () => {
    setEditingId(null)
    setDialogValues(EMPTY_VALUES)
    setDialogActive(true)
    setDialogDirty(false)
    setDialogError(undefined)
    setDialogMode("create")
  }

  const openEdit = async (row: PlatformTenantRow) => {
    if (openingDetail) return
    setActionError(undefined)
    setOpeningDetail(true)
    try {
      const result = await api.detail(row.id)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      const detail: PlatformTenantDetail = result.data
      setEditingId(detail.id)
      setDialogValues({
        name: detail.name,
        contactName: detail.contactName,
        contactPhone: detail.contactPhone,
        remark: detail.remark ?? "",
      })
      setDialogActive(detail.isActive)
      setDialogDirty(false)
      setDialogError(undefined)
      setDialogMode("edit")
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "公司详情加载失败")
    } finally {
      setOpeningDetail(false)
    }
  }

  const submitDialog = async (values: FormDialogValues) => {
    setDialogError(undefined)
    const validation = validatePlatformTenantValues(values)
    if (validation !== null) {
      setDialogError(validation)
      return false
    }
    const input = {
      name: values.name?.trim() ?? "",
      contactName: values.contactName?.trim() ?? "",
      contactPhone: values.contactPhone?.trim() ?? "",
      remark: values.remark?.trim() ?? "",
      isActive: dialogActive,
    }

    if (dialogMode === "create") {
      const result = await api.create(input)
      if (!result.ok) {
        setDialogError(result.error.message)
        return false
      }
      clearDialog()
      setCreated(result.data)
      setPage(1)
      reload()
      return true
    }

    if (editingId === null) {
      setDialogError("公司不存在")
      return false
    }
    const result = await api.update(editingId, input)
    if (!result.ok) {
      setDialogError(result.error.message)
      return false
    }
    clearDialog()
    reload()
    return true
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

  const confirmDelete = async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setDeleteBusy(true)
    setActionError(undefined)
    const failed: string[] = []
    let firstError: string | undefined
    for (const id of ids) {
      const result = await api.remove(id)
      if (!result.ok) {
        failed.push(id)
        firstError ??= result.error.message
      }
    }
    setDeleteBusy(false)
    setDeleteOpen(false)
    setSelectedIds(new Set(failed))
    if (firstError !== undefined) {
      setActionError(firstError)
    }
    const remaining = Math.max(0, total - (ids.length - failed.length))
    const lastPage = Math.max(1, Math.ceil(remaining / pageSize))
    setPage((current) => Math.min(current, lastPage))
    reload()
  }

  const columns = useMemo<ListColumn<PlatformTenantRow>[]>(
    () => [
      {
        id: "name",
        header: "公司名称",
        render: (row) => (
          <span className="flex items-center gap-2">
            <span>{row.name}</span>
            {row.isActive ? null : <StatusTag status="停用" />}
          </span>
        ),
      },
      { id: "contactName", header: "联系人", render: (row) => row.contactName },
      {
        id: "contactPhone",
        header: "联系方式",
        className: "tnum",
        render: (row) => row.contactPhoneMasked,
      },
      {
        id: "projectCount",
        header: "项目数",
        className: "tnum w-20",
        render: (row) => row.projectCount,
      },
      {
        id: "totalFee",
        header: "总计收费",
        className: "tnum w-28",
        render: (row) => formatFee(row.totalFee),
      },
      {
        id: "actions",
        header: "操作",
        className: "w-40",
        render: (row) => (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={openingDetail} onClick={() => void openEdit(row)}>
              编辑
            </Button>
            <Button
              size="sm"
              variant={row.isActive ? "destructive" : "outline"}
              onClick={() => setPendingActive({ row, active: !row.isActive })}
            >
              {row.isActive ? "停用" : "启用"}
            </Button>
          </div>
        ),
      },
    ],
    [openingDetail],
  )

  const toolbar = (
    <div className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={openCreate}>
          <Plus aria-hidden="true" />
          添加账号
        </Button>
        <Button
          variant="destructive"
          disabled={selectedIds.size === 0}
          onClick={() => {
            setActionError(undefined)
            setDeleteOpen(true)
          }}
        >
          删除账号
        </Button>
        <span className="ml-auto text-xs text-muted-foreground">
          {selectedIds.size > 0 ? `已选择 ${selectedIds.size} 家` : "勾选公司后可批量删除"}
        </span>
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
        <div className="flex items-center gap-2">
          <h2 className="font-heading text-lg font-semibold">监理公司账号</h2>
          <Button size="icon-sm" variant="ghost" aria-label="刷新列表" onClick={reload}>
            <RotateCcw aria-hidden="true" />
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          开通与管理监理公司账号；联系人电话即首任主管理员的登录手机号，全平台唯一。
        </p>
      </div>

      <ListPage
        loadState={loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize, onPageChange: setPage }}
        filters={toolbar}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无监理公司"
        emptyDescription="尚未开通监理公司，或当前数据已被清理。"
        selectable
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
      />

      <FormDialog
        open={dialogMode !== null}
        onOpenChange={(open) => {
          if (!open) clearDialog()
        }}
        title="公司查看"
        description={
          dialogMode === "edit"
            ? "联系人电话只更新公司联系方式，不修改首任主管理员的登录手机号。"
            : "联系人电话将作为首任主管理员的登录手机号；开通后初始口令只显示一次。"
        }
        groups={[{ id: "company", title: "公司信息" }]}
        fields={DIALOG_FIELDS}
        values={dialogValues}
        dirty={dialogDirty}
        onFieldChange={(fieldId, value) => {
          setDialogValues((previous) => ({ ...previous, [fieldId]: value }))
          setDialogDirty(true)
        }}
        onCancel={clearDialog}
        onDraft={() => undefined}
        onSave={submitDialog}
        hideDraftAction
        saveLabel="确认"
        cancelLabel="关闭"
      >
        <div className="space-y-2 border-t pt-3">
          <Label id="platform-tenant-active-label">是否停用</Label>
          <RadioGroup
            aria-labelledby="platform-tenant-active-label"
            className="flex flex-wrap gap-4"
            value={dialogActive ? "active" : "inactive"}
            onValueChange={(next) => {
              if (next === null) return
              setDialogActive(next === "active")
              setDialogDirty(true)
            }}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem id="platform-tenant-active" value="active" />
              <Label htmlFor="platform-tenant-active" className="font-normal">
                启用
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="platform-tenant-inactive" value="inactive" />
              <Label htmlFor="platform-tenant-inactive" className="font-normal">
                停用
              </Label>
            </div>
          </RadioGroup>
          {dialogError ? (
            <p role="alert" className="text-xs text-destructive">
              {dialogError}
            </p>
          ) : null}
        </div>
      </FormDialog>

      <Dialog
        open={pendingActive !== null}
        onOpenChange={(open) => {
          if (!open) setPendingActive(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{pendingActive?.active === false ? "停用公司" : "启用公司"}</DialogTitle>
            <DialogDescription>
              {pendingActive?.active === false
                ? `确认停用「${pendingActive.row.name}」？该公司全部成员已登录的会话会立即失效，且停用期间无法登录。`
                : `确认启用「${pendingActive?.row.name ?? ""}」？启用后成员需重新登录。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={pendingBusy} onClick={() => setPendingActive(null)}>
              关闭
            </Button>
            <Button
              variant={pendingActive?.active === false ? "destructive" : "default"}
              disabled={pendingBusy}
              onClick={() => void confirmSetActive()}
            >
              {pendingActive?.active === false ? "确认停用" : "确认启用"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除公司</DialogTitle>
            <DialogDescription>
              已选择 {selectedIds.size} 家公司。仅公司下没有未结束项目时可以删除；删除后公司数据不可恢复，成员会话立即失效。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleteBusy} onClick={() => setDeleteOpen(false)}>
              关闭
            </Button>
            <Button variant="destructive" disabled={deleteBusy} onClick={() => void confirmDelete()}>
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={created !== null}
        onOpenChange={(open) => {
          if (!open) setCreated(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>公司已开通</DialogTitle>
            <DialogDescription>
              初始口令仅显示一次，请立即交给该公司首任主管理员；关闭后无法再次查看。当前版本首次登录暂不强制改密，F-94 合并后改为首次登录强制改密。
            </DialogDescription>
          </DialogHeader>
          {created !== null ? (
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">公司名称</dt>
                <dd className="text-right font-medium">{created.tenant.name}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">登录手机号</dt>
                <dd className="tnum text-right">{created.tenant.contactPhoneMasked}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">初始口令</dt>
                <dd>
                  <code
                    data-testid="initial-password"
                    className="rounded-md bg-muted px-2 py-1 font-mono text-sm"
                  >
                    {created.initialPassword}
                  </code>
                </dd>
              </div>
            </dl>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setCreated(null)}>我已记录</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}