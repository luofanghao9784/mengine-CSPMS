import { PlatformCustomerPage } from "./platform-customer-page"
import { navigateTo } from "@/components/shell/shell-state"
import { PlatformOwnerDialog } from "./platform-owner-dialog"
import { SuccessFeedback } from "@/components/business/success-feedback"
import { FilterSelect } from "@/components/list/filter-select"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { confirm, Page, SearchField, Tag, Toolbar } from "@lanyun/ui"
import { useCallback, useEffect, useMemo, useState } from "react"
import { ChevronRight, Pencil, Plus, RotateCcw } from "lucide-react"

import { feeText } from "@/components/company/project-fee-dialog"
import { StatusTag } from "@/components/business/status-tag"
import { DetailGrid } from "@/components/business/detail-grid"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { BatchBar, clampListPage, ListPage } from "@/components/list"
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
  CUSTOMER_STAGES,
  type CustomerStage,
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
    fullWidth: true,
    required: true,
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

export interface PlatformTenantAccountsPageProps {
  customerId?: string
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
  customerId,
  api: injectedApi,
  pageSize = PLATFORM_TENANT_PAGE_SIZE,
}: PlatformTenantAccountsPageProps) {
  const api = useMemo(() => injectedApi ?? createPlatformTenantsApi(), [injectedApi])

  const [query, setQuery] = useState<string>(() => window.history.state?.customerQuery ?? "")
  const [keyword, setKeyword] = useState(query)
  const [state, setState] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    const stage = params.get("stage")
    if (stage && Object.hasOwn(CUSTOMER_STAGES, stage)) return stage
    const value = params.get("state")
    return value === "active" || value === "inactive" ? value : ""
  })
  const [page, setPage] = useState<number>(() => window.history.state?.customerListPage ?? 1)
  const [loadState, setLoadState] = useState<"loading" | "refreshing" | "ready" | "empty" | "error">("loading")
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

  const [ownerTenant, setOwnerTenant] = useState<PlatformTenantRow | null>(null)
  const [transferNotice, setTransferNotice] = useState("")
  const [pendingActive, setPendingActive] = useState<{ row: PlatformTenantRow; active: boolean } | null>(
    null,
  )
  const [pendingBusy, setPendingBusy] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)

  // 换页或切换筛选条件时，不显示上一次查询的结果。
  useEffect(() => {
    setLoadState("loading")
  }, [api, customerId, page, pageSize, query, state])

  const reload = useCallback((keepRows = false) => {
    setLoadState((current) => {
      if (keepRows && (current === "ready" || current === "empty")) return "refreshing"
      return "loading"
    })
    setReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    if (customerId) return
    let cancelled = false
    setLoadError(undefined)
    const run = async () => {
      try {
        const result = await api.list({
          page, pageSize, lifecycle: true,
          ...(state === "active" || state === "inactive" ? { state } : state && { stage: state as CustomerStage }),
          ...(query && { q: query }),
        })
        if (cancelled) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(result.error.message)
          return
        }
        const currentPage = clampListPage(page, result.data.total, pageSize)
        if (page !== currentPage) {
          setPage(currentPage)
          return
        }
        const currentIds = new Set(result.data.items.filter((row) => row.canDelete).map((row) => row.id))
        setSelectedIds((previous) => new Set([...previous].filter((id) => currentIds.has(id))))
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
  }, [api, customerId, page, pageSize, reloadKey, query, state])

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
      resetFilters()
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

  const confirmDelete = async () => {
    const targets = rows.filter((row) => row.canDelete && selectedIds.has(row.id))
    if (!targets.length || deleteBusy) return
    const ids = targets.map((row) => row.id)
    const title = targets.length === 1 ? `删除「${targets[0]!.name}」？` : `删除这 ${targets.length} 家公司？`
    if (!await confirm({
      title, message: "仅限未使用的误开户。删除后公司数据不可恢复，成员会话立即失效。",
      requireText: "删除", confirmLabel: "确认删除", danger: true,
    })) return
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
    setSelectedIds(new Set(failed))
    if (firstError !== undefined) {
      setActionError(firstError)
    }
    const remaining = Math.max(0, total - (ids.length - failed.length))
    const lastPage = Math.max(1, Math.ceil(remaining / pageSize))
    setPage((current) => Math.min(current, lastPage))
    reload()
  }

  const openCustomer = useCallback((row: PlatformTenantRow) => {
    window.history.replaceState({ ...window.history.state, customerQuery: query, customerListPage: page }, "")
    navigateTo(`/platform/company/accounts/${row.id}`)
    window.history.replaceState({ ...window.history.state, fromCompanies: true }, "")
  }, [page, query])

  const columns = useMemo<ListColumn<PlatformTenantRow>[]>(
    () => [
      {
        id: "name",
        header: "公司名称",
        render: (row) => (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="line-clamp-2 min-w-0 font-medium" title={row.name}>{row.name}</span>
            {row.stage ? <Tag tone={row.stage === "using" ? "green" : row.isActive ? "amber" : "neutral"}>
              {CUSTOMER_STAGES[row.stage]}
            </Tag> : !row.isActive && <StatusTag status="停用" />}
          </span>
        ),
      },
      {
        id: "projectCount",
        header: "项目数",
        className: "tnum w-20",
        render: (row) => (
          <a className="inline-flex items-center gap-1 hover:text-primary" data-hint="查看该公司项目收费"
            href={`/platform/projects?tenantId=${row.id}`}>
            {row.projectCount}
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </a>
        ),
      },
      {
        id: "totalFee",
        header: "总计收费",
        className: "ly-num ly-r text-right w-36",
        render: (row) => (
          <a className="inline-flex items-center gap-1 hover:text-primary" data-hint="查看收费明细"
            href={`/platform/home/prices?tenantId=${row.id}`}>
            {feeText(row.totalFee)}
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </a>
        ),
      },
      { id: "contactName", header: "联系人", render: (row) => row.contactName || "—" },
      {
        id: "contactPhone",
        header: "联系方式",
        className: "tnum",
        render: (row) => row.contactPhoneMasked || "—",
      },
      {
        id: "actions",
        header: "操作",
        className: "w-20",
        render: (row) => row.stage === "ended" ? (
          <Button size="xs" variant="outline" onClick={() => openCustomer(row)}>查看详情</Button>
        ) : (
          <ActionMenu>
            <Button size="xs" variant="outline" disabled={openingDetail} onClick={() => void openEdit(row)}>
              <Pencil className="size-3.5" aria-hidden="true" />
              编辑
            </Button>
            {row.isActive && (
              <Button size="xs" variant="outline" onClick={() => {
                setTransferNotice("")
                setOwnerTenant(row)
              }}>交接主管理员</Button>
            )}
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setActionError(undefined)
                setPendingActive({ row, active: !row.isActive })
              }}
            >
              {row.isActive ? <span className="text-destructive">停用</span> : "启用"}
            </Button>
          </ActionMenu>
        ),
      },
    ],
    [openingDetail, openCustomer],
  )

  const resetFilters = () => {
    setState("")
    window.history.replaceState(window.history.state, "", window.location.pathname)
    setKeyword("")
    setQuery("")
    setSelectedIds(new Set())
    setPage(1)
  }

  const toolbar = (
    <>
      <Toolbar className="page-toolbar"
        actions={<>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="刷新列表"
            loading={loadState === "refreshing"}
            onClick={() => reload(true)}
          >
            <RotateCcw aria-hidden="true" />
          </Button>
          <Button onClick={openCreate}>
            <Plus aria-hidden="true" />
            开通公司
          </Button>
        </>}
      >
        <FilterSelect aria-label="公司状态" value={state}
          options={[
            { value: "", label: "全部状态" }, { value: "active", label: "已启用" }, { value: "inactive", label: "已停用" },
            ...Object.entries(CUSTOMER_STAGES).map(([value, label]) => ({ value, label })),
          ]}
          onValueChange={(next) => {
            const key = next === "active" || next === "inactive" ? "state" : "stage"
            window.history.replaceState(window.history.state, "", window.location.pathname + (next ? `?${key}=${next}` : ""))
            setState(next)
            setSelectedIds(new Set())
            setPage(1)
          }} />
        <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
          event.preventDefault()
          setPage(1)
          setSelectedIds(new Set())
          setQuery(keyword.trim())
          reload()
        }}>
          <SearchField className="w-52 min-w-32 flex-1" placeholder="公司名称或联系人" aria-label="筛选公司或联系人" maxLength={120}
            value={keyword} onChange={(event) => setKeyword(event.target.value)} />
          <FilterActions onReset={resetFilters} />
        </form>
      </Toolbar>
      {actionError && pendingActive === null ? (
        <p role="alert" className="ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}
    </>
  )

  return (
    <>
      {customerId ? (
        <PlatformCustomerPage key={customerId} id={customerId} reloadKey={reloadKey}
          onReload={reload}
          onEdit={(row) => void openEdit(row)}
          onOwner={(row) => { setTransferNotice(""); setOwnerTenant(row) }}
          onToggle={(row) => { setActionError(undefined); setPendingActive({ row, active: !row.isActive }) }}
          error={pendingActive ? undefined : actionError} />
      ) : (
        <Page className="cspms-page" layout="fill" footer={selectedIds.size > 0 && (
          <BatchBar
            selectedIds={selectedIds}
            onDeselectAll={() => setSelectedIds(new Set())}
            actions={[
              {
                id: "delete",
                label: "删除公司",
                visible: true,
                onAction: () => void confirmDelete(),
              },
            ]}
          />
        )}>
          <h2 className="sr-only">监理公司账号</h2>
          <ListPage
            filters={toolbar}
            primaryColumn="name"
            loadState={loadState === "refreshing" ? "ready" : loadState}
            columns={columns}
            rows={rows}
            pagination={{ total, page, pageSize, onPageChange: setPage }}
            appliedFilters={{
              onClear: resetFilters,
              items: [
                {
                  label: "公司或联系人",
                  value: query,
                  remove: () => {
                    setKeyword("")
                    setQuery("")
                    setSelectedIds(new Set())
                    setPage(1)
                  },
                },
              ],
            }}
            isRowSelectable={(row) => row.canDelete === true && !deleteBusy}
            onRowOpen={openCustomer}
            errorDescription={loadError}
            onRetry={reload}
            emptyTitle="暂无数据"
            emptyDescription={state || query ? "没有符合条件的公司。" : "尚未开通监理公司，或当前数据已被清理。"}
            selectable
            selectedIds={selectedIds}
            onSelectedIdsChange={setSelectedIds}
          />
        </Page>
      )}
      {transferNotice && <SuccessFeedback message={transferNotice} />}
      {ownerTenant && (
        <PlatformOwnerDialog tenant={ownerTenant} onClose={() => setOwnerTenant(null)}
          onSaved={(name) => {
            setTransferNotice(`${ownerTenant.name}的主管理员已交接给${name}`)
            setOwnerTenant(null)
            reload()
          }} />
      )}
      <FormDialog
        open={dialogMode !== null}
        onOpenChange={(open) => {
          if (!open) clearDialog()
        }}
        title={dialogMode === "edit" ? "编辑监理公司" : "添加监理公司"}
        description={
          dialogMode === "edit"
            ? "联系人电话只更新公司联系方式，不修改首任主管理员的登录手机号。"
            : "联系人电话将作为首任主管理员的登录手机号；开通后初始口令只显示一次，首次登录须修改密码。"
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
        submitError={dialogError}
        onSave={submitDialog}
        hideDraftAction
        saveLabel={dialogMode === "edit" ? "保存修改" : "确认开通"}
      >
        {dialogMode === "create" && <div className="cspms-form-section flex flex-wrap items-center justify-between gap-2">
          <Label id="platform-tenant-active-label">是否停用</Label>
          <RadioGroup
            aria-labelledby="platform-tenant-active-label"
            className="ly-seg choice-segments"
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
        </div>}
      </FormDialog>

      <Dialog
        open={pendingActive !== null}
        onOpenChange={(open) => {
          if (!open && !pendingBusy) setPendingActive(null)
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>{pendingActive?.active === false ? "停用公司" : "启用公司"}</DialogTitle>
            <DialogDescription>
              {pendingActive?.active === false
                ? `确认停用「${pendingActive.row.name}」？该公司全部成员已登录的会话会立即失效，且停用期间无法登录。`
                : `确认启用「${pendingActive?.row.name ?? ""}」？启用后成员需重新登录。`}
            </DialogDescription>
          </DialogHeader>
          {actionError && <p role="alert" className="ly-footnote text-destructive">{actionError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={pendingBusy} onClick={() => setPendingActive(null)}>
              关闭
            </Button>
            <Button
              variant={pendingActive?.active === false ? "destructive" : "default"}
              loading={pendingBusy}
              onClick={() => void confirmSetActive()}
            >
              {pendingActive?.active === false ? "确认停用" : "确认启用"}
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
        <DialogContent kind="message">
          <DialogHeader>
            <DialogTitle>公司已开通</DialogTitle>
            <DialogDescription>
              初始口令仅显示一次，请立即交给该公司首任主管理员；关闭后无法再次查看。首位主管理员首次登录须先修改密码。
            </DialogDescription>
          </DialogHeader>
          {created !== null ? (
            <DetailGrid items={[
              { label: "公司名称", value: created.tenant.name, wide: true },
              { label: "登录手机号", value: created.tenant.contactPhoneMasked },
              {
                label: "初始口令",
                value: (
                  <code
                    data-testid="initial-password"
                    className="rounded-md bg-muted px-2 py-1 font-mono ly-body"
                  >
                    {created.initialPassword}
                  </code>
                ),
              },
            ]} />
          ) : null}
          <DialogFooter>
            <Button onClick={() => setCreated(null)}>我已记录</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}