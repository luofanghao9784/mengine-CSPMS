import { useCallback, useEffect, useMemo, useState } from "react"
import { Plus, Search } from "lucide-react"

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
  CompanyMemberRoleCode,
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
  { id: "name", groupId: "account", label: "姓名", required: true, placeholder: "测试-成员" },
]

const EMPTY_CREATE_VALUES: FormDialogValues = { phone: "", name: "" }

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
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)

  const [createOpen, setCreateOpen] = useState(false)
  const [createValues, setCreateValues] = useState<FormDialogValues>(EMPTY_CREATE_VALUES)
  const [createRole, setCreateRole] = useState<CompanyMemberRoleCode>("company_user")
  const [createActive, setCreateActive] = useState(true)
  const [createError, setCreateError] = useState<string | undefined>(undefined)
  const [createDirty, setCreateDirty] = useState(false)

  const [pendingActive, setPendingActive] = useState<{ row: CompanyMemberRow; active: boolean } | null>(null)
  const [pendingBusy, setPendingBusy] = useState(false)

  const [pendingReset, setPendingReset] = useState<CompanyMemberRow | null>(null)
  const [resetBusy, setResetBusy] = useState(false)
  /** 一次性口令只保存在这个对话框状态里，关闭即丢弃，不写列表、不落任何存储。 */
  const [oneTimeCredential, setOneTimeCredential] = useState<
    { name: string; temporaryPassword: string } | null
  >(null)
  const [actionNotice, setActionNotice] = useState<string | undefined>(undefined)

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

  const assignableRoles = useMemo(() => roleOptionsFor(viewer.isOwner), [viewer.isOwner])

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
    setCreateRole("company_user")
    setCreateActive(true)
    setCreateError(undefined)
    setCreateDirty(false)
    setCreateOpen(true)
  }

  const submitCreate = async (values: FormDialogValues) => {
    setCreateError(undefined)
    setActionNotice(undefined)
    const validation = validateMemberCreate(values)
    if (validation !== null) {
      setCreateError(validation)
      return false
    }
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
    setCreateOpen(false)
    setCreateValues(EMPTY_CREATE_VALUES)
    setCreateError(undefined)
    setCreateDirty(false)
    if (result.data.temporaryPassword !== undefined) {
      setOneTimeCredential({
        name: result.data.name,
        temporaryPassword: result.data.temporaryPassword,
      })
    } else {
      setActionNotice("已加入本公司，沿用该账号原密码。")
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

  const columns = useMemo<ListColumn<CompanyMemberRow>[]>(() => {
    const base: ListColumn<CompanyMemberRow>[] = [
      { id: "employeeCode", header: "员工编号", className: "w-28", render: (row) => <span className="tnum">{row.employeeCode}</span> },
      { id: "name", header: "员工姓名", render: (row) => row.name },
      { id: "role", header: "员工角色", render: (row) => row.roleName },
      { id: "phone", header: "联系方式", className: "tnum", render: (row) => row.phoneMasked },
      { id: "createdAt", header: "添加时间", className: "whitespace-nowrap", render: (row) => formatAddedAt(row.createdAt) },
      { id: "status", header: "状态", className: "w-20", render: (row) => <StatusTag status={statusLabel(row.status)} /> },
    ]
    if (!canManage || !viewer.canManage) {
      return base
    }
    return [
      ...base,
      {
        id: "actions",
        header: "操作",
        className: "w-72",
        render: (row) => {
          const locked = row.isSelf || row.isOwner || (!viewer.isOwner && row.roleCode === "company_admin")
          if (locked) {
            return <span className="text-xs text-muted-foreground">—</span>
          }
          return (
            <div className="flex items-center gap-2">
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
            </div>
          )
        },
      },
    ]
  }, [assignableRoles, canManage, viewer.canManage, viewer.isOwner])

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
              <SelectValue>{optionLabel(ROLE_FILTER_OPTIONS, roleFilter)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ROLE_FILTER_OPTIONS.map((option) => (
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
          <Button className="ml-auto" onClick={openCreate}>
            <Plus aria-hidden="true" />
            添加账号
          </Button>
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
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无公司成员"
        emptyDescription="当前筛选条件下没有成员，可以调整筛选条件后重试。"
      />

      <FormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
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
                <SelectValue>{optionLabel(roleOptionsFor(viewer.isOwner), createRole)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {roleOptionsFor(viewer.isOwner).map((option) => (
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
