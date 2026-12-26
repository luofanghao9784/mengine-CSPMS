import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { SearchField, Toolbar } from "@lanyun/ui"
import { PageHelp } from "@/components/ui/popover"
import { formatLocalDateTime } from "@/lib/local-date-time"
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { KeyRound, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { BatchBar, ListPage, clampListPage } from "@/components/list"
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

import {
  PLATFORM_USER_PAGE_SIZE,
  createPlatformUsersApi,
  type PlatformUserCreateResult,
  type PlatformUserDetail,
  type PlatformUserRow,
  type PlatformUsersApi,
} from "./platform-users-api"
import {
  PlatformUserCreateDialog,
  PlatformUserEditDialog,
} from "./platform-user-form-dialog"
import {
  BatchDeleteUsersDialog,
  DeleteUserDialog,
  OneTimePasswordDialog,
  type BatchDeleteFailureView,
  type BatchDeleteSummary,
} from "./platform-user-action-dialogs"

function formatCreatedAt(value: string): string {
  return formatLocalDateTime(value)
}

function statusLabel(status: PlatformUserRow["status"]): string {
  return status === "active" ? "启用" : "停用"
}

interface OneTimeCredentialState {
  userName: string
  temporaryPassword: string
  affectsOtherCompanies: boolean
}

/** `ListPage` 以 `id` 作为行键；本页稳定行键是成员关系 `memberId`。 */
type PlatformUserTableRow = PlatformUserRow & { id: string }

function toTableRow(row: PlatformUserRow): PlatformUserTableRow {
  return { ...row, id: row.memberId }
}

export interface PlatformUsersPageProps {
  api?: PlatformUsersApi
  pageSize?: number
}

/**
 * F-91-7 平台级「全系统用户管理」。
 *
 * 一行是一个公司内部员工成员关系：姓名/手机号属于全局账号，
 * 角色与启用状态只属于该行公司。管理员/主管理员行只显示「重置密码」，
 * 不可勾选、不可编辑/停用/删除。一次性口令只保存在本组件内存 state，
 * 关闭展示即清空，不写 URL、浏览器存储、通知或日志。
 */
export function PlatformUsersPage({
  api: injectedApi,
  pageSize = PLATFORM_USER_PAGE_SIZE,
}: PlatformUsersPageProps) {
  const api = useMemo(() => injectedApi ?? createPlatformUsersApi(), [injectedApi])

  const [tenantId, setTenantId] = useState(() => new URLSearchParams(window.location.search).get("tenantId") ?? "")
  const [nameInput, setNameInput] = useState("")
  const [appliedName, setAppliedName] = useState("")
  const [page, setPage] = useState(1)
  const [loadState, setLoadState] = useState<"loading" | "refreshing" | "ready" | "empty" | "error">("loading")
  const [rows, setRows] = useState<PlatformUserTableRow[]>([])
  const [total, setTotal] = useState(0)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [actionNotice, setActionNotice] = useState<string | undefined>(undefined)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [selectedRecords, setSelectedRecords] = useState<Map<string, PlatformUserTableRow>>(
    new Map(),
  )

  const [createOpen, setCreateOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editMemberId, setEditMemberId] = useState<string | null>(null)

  const [pendingDelete, setPendingDelete] = useState<PlatformUserTableRow | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined)
  const deleteBusyRef = useRef(false)

  const [pendingReset, setPendingReset] = useState<PlatformUserTableRow | null>(null)
  const [resetBusy, setResetBusy] = useState(false)
  const [resetError, setResetError] = useState<string | undefined>(undefined)
  const resetBusyRef = useRef(false)

  const [batchOpen, setBatchOpen] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchOverallError, setBatchOverallError] = useState<string | undefined>(undefined)
  const [batchResult, setBatchResult] = useState<BatchDeleteSummary | null>(null)
  /** 记住本次提交时的勾选范围，结果出来后仍显示真实的提交数量。 */
  const [batchRequestSummary, setBatchRequestSummary] = useState({
    selectedCount: 0,
    deletableCount: 0,
    skippedCount: 0,
  })
  const batchBusyRef = useRef(false)

  const [credential, setCredential] = useState<OneTimeCredentialState | null>(null)

  // 换页或切换筛选条件时，不显示上一次查询的结果。
  useEffect(() => {
    setLoadState("loading")
  }, [api, page, pageSize, appliedName, tenantId])

  const reload = (keepRows = false) => {
    setLoadState((current) => {
      if (keepRows && (current === "ready" || current === "empty")) return "refreshing"
      return "loading"
    })
    setReloadKey((value) => value + 1)
  }

  useEffect(() => {
    let cancelled = false
    setLoadError(undefined)
    const run = async () => {
      try {
        const result = await api.list({ page, pageSize, name: appliedName, ...(tenantId && { tenantId }) })
        if (cancelled) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(result.error.message)
          return
        }
        const nextRows = result.data.items.map(toTableRow)
        setRows(nextRows)
        setTotal(result.data.total)
        setLoadState(nextRows.length === 0 ? "empty" : "ready")
        // 列表成功返回后，勾选集合只保留当前页仍可见且仍可删除的行。
        // 加载失败时不改动选择，避免用错误状态误导操作者。
        const selectableRows = new Map<string, PlatformUserTableRow>()
        for (const row of nextRows) {
          if (row.capabilities.canDelete) selectableRows.set(row.id, row)
        }
        setSelectedIds((previous) => {
          const next = new Set<string>()
          for (const id of previous) {
            if (selectableRows.has(id)) next.add(id)
          }
          return next
        })
        setSelectedRecords((previous) => {
          const next = new Map<string, PlatformUserTableRow>()
          for (const id of previous.keys()) {
            const latest = selectableRows.get(id)
            if (latest !== undefined) next.set(id, latest)
          }
          return next
        })
      } catch (caught) {
        if (cancelled) return
        setLoadState("error")
        setLoadError(caught instanceof Error ? caught.message : "列表加载失败")
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [api, page, pageSize, appliedName, tenantId, reloadKey])

  const clearSelection = () => {
    setSelectedIds(new Set())
    setSelectedRecords(new Map())
  }

  const applyFilter = (event: FormEvent) => {
    event.preventDefault()
    setAppliedName(nameInput.trim())
    setPage(1)
    clearSelection()
    setActionError(undefined)
    setActionNotice(undefined)
  }

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage)
    clearSelection()
    setActionError(undefined)
    setActionNotice(undefined)
  }

  const rowSelectable = (row: PlatformUserTableRow): boolean => row.capabilities.canDelete

  const handleSelectionChange = (nextIds: Set<string>) => {
    const nextRecords = new Map<string, PlatformUserTableRow>()
    for (const [id, record] of selectedRecords) {
      if (nextIds.has(id)) nextRecords.set(id, record)
    }
    for (const row of rows) {
      if (nextIds.has(row.id)) nextRecords.set(row.id, row)
    }
    setSelectedIds(nextIds)
    setSelectedRecords(nextRecords)
  }

  const selectedRows = [...selectedIds]
    .map((memberId) => selectedRecords.get(memberId))
    .filter((row): row is PlatformUserTableRow => row !== undefined)
  const deletableSelectedIds = selectedRows
    .filter((row) => row.capabilities.canDelete)
    .map((row) => row.memberId)
  const skippedSelectedCount = selectedIds.size - deletableSelectedIds.length

  const openDelete = (row: PlatformUserTableRow) => {
    if (!row.capabilities.canDelete) return
    setActionError(undefined)
    setActionNotice(undefined)
    setDeleteError(undefined)
    setPendingDelete(row)
  }

  const confirmDelete = async () => {
    if (pendingDelete === null || deleteBusyRef.current) return
    deleteBusyRef.current = true
    setDeleteBusy(true)
    setDeleteError(undefined)
    try {
      const result = await api.remove(pendingDelete.memberId)
      if (!result.ok) {
        setDeleteError(result.error.message || "删除失败，请稍后重试")
        return
      }
      const removedId = pendingDelete.memberId
      setPendingDelete(null)
      setSelectedIds((previous) => {
        const next = new Set(previous)
        next.delete(removedId)
        return next
      })
      setSelectedRecords((previous) => {
        const next = new Map(previous)
        next.delete(removedId)
        return next
      })
      setActionNotice(
        `已删除「${pendingDelete.name}」，该账号在所有公司的登录会话均已登出。`,
      )
      const lastPage = clampListPage(page, Math.max(0, total - 1), pageSize)
      setPage(lastPage)
      reload()
    } catch (caught) {
      setDeleteError(caught instanceof Error ? caught.message : "删除失败，请稍后重试")
    } finally {
      deleteBusyRef.current = false
      setDeleteBusy(false)
    }
  }

  const openBatchDelete = () => {
    if (selectedIds.size === 0) return
    setActionError(undefined)
    setActionNotice(undefined)
    setBatchOverallError(undefined)
    setBatchResult(null)
    setBatchRequestSummary({
      selectedCount: selectedIds.size,
      deletableCount: deletableSelectedIds.length,
      skippedCount: skippedSelectedCount,
    })
    setBatchOpen(true)
  }

  const confirmBatchDelete = async (ids: string[]) => {
    // 只提交此刻仍在收敛勾选集合内、且当前页可删除的成员，避免删到已隐藏的行。
    const deletableIds = new Set(deletableSelectedIds)
    const targetIds = ids.filter((memberId) => deletableIds.has(memberId))
    if (batchBusyRef.current || targetIds.length === 0) return
    batchBusyRef.current = true
    setBatchBusy(true)
    setBatchOverallError(undefined)
    setBatchResult(null)
    try {
      const result = await api.batchDelete(targetIds)
      if (!result.ok) {
        // 503/500 等整体失败：不假设任何行成功，刷新列表以真实状态为准。
        setBatchOverallError(
          "批量删除请求失败，未确认任何行被删除，请刷新列表核对真实状态后重试。",
        )
        reload()
        return
      }
      const successes = result.data.results.filter((item) => item.ok)
      const failures: BatchDeleteFailureView[] = result.data.results
        .filter((item) => !item.ok)
        .map((item) => ({
          memberId: item.memberId,
          name: selectedRecords.get(item.memberId)?.name ?? "未找到用户",
          message: item.message ?? "删除失败",
        }))
      setBatchResult({ successCount: successes.length, failures })

      const failureIds = new Set(failures.map((failure) => failure.memberId))
      const nextRecords = new Map<string, PlatformUserTableRow>()
      for (const failure of failures) {
        const row = selectedRecords.get(failure.memberId)
        if (row !== undefined) nextRecords.set(failure.memberId, row)
      }
      setSelectedIds(failureIds)
      setSelectedRecords(nextRecords)

      const lastPage = clampListPage(page, Math.max(0, total - successes.length), pageSize)
      setPage(lastPage)
      reload()
    } catch (caught) {
      setBatchOverallError(
        `批量删除请求失败，未确认任何行被删除，请刷新列表核对真实状态后重试。${
          caught instanceof Error ? `（${caught.message}）` : ""
        }`,
      )
      reload()
    } finally {
      batchBusyRef.current = false
      setBatchBusy(false)
    }
  }

  const closeBatchDelete = () => {
    setBatchOpen(false)
    setBatchOverallError(undefined)
    setBatchResult(null)
  }

  const confirmReset = async () => {
    if (pendingReset === null || resetBusyRef.current) return
    resetBusyRef.current = true
    setResetBusy(true)
    setResetError(undefined)
    try {
      const result = await api.resetPassword(pendingReset.memberId)
      if (!result.ok) {
        setResetError(result.error.message || "重置密码失败，请稍后重试")
        return
      }
      setCredential({
        userName: pendingReset.name,
        temporaryPassword: result.data.temporaryPassword,
        affectsOtherCompanies: result.data.affectsOtherCompanies,
      })
      setPendingReset(null)
      reload()
    } catch (caught) {
      setResetError(caught instanceof Error ? caught.message : "重置密码失败，请稍后重试")
    } finally {
      resetBusyRef.current = false
      setResetBusy(false)
    }
  }

  const handleCreated = (result: PlatformUserCreateResult) => {
    setCreateOpen(false)
    setCredential({
      userName: result.member.name,
      temporaryPassword: result.temporaryPassword,
      affectsOtherCompanies: result.member.companyCount > 1,
    })
    setNameInput("")
    setAppliedName("")
    setPage(1)
    clearSelection()
    reload()
  }

  const handleSaved = (detail: PlatformUserDetail) => {
    setEditOpen(false)
    setEditMemberId(null)
    setActionNotice(`已保存「${detail.name}」的修改。`)
    reload()
  }

  const columns: ListColumn<PlatformUserTableRow>[] = [
      {
        id: "name",
        header: "姓名",
        render: (row) => (
          <span className="flex flex-wrap items-center gap-1">
            <span className="font-semibold">{row.name}</span>
            {row.isOwner ? (
              <span className="rounded bg-muted px-1 py-1 ly-caption text-muted-foreground">
                主管理员
              </span>
            ) : null}
            <StatusTag status={statusLabel(row.status)} />
          </span>
        ),
      },
      {
        id: "phone",
        header: "手机号",
        className: "tnum",
        render: (row) => row.phoneMasked,
      },
      { id: "role", header: "角色", render: (row) => row.roleName },
      { id: "tenant", header: "所属公司", className: "w-40", render: (row) => <span className="line-clamp-2" title={row.tenantName ?? undefined}>{row.tenantName || "—"}</span> },
      {
        id: "createdAt",
        header: "创建时间",
        className: "whitespace-nowrap ly-num ly-r text-right",
        render: (row) => formatCreatedAt(row.createdAt),
      },
      {
        id: "actions",
        header: "操作",
        className: "w-20",
        render: (row) => (
          <ActionMenu>
            {row.capabilities.canResetPassword ? (
              <Button
                size="xs"
                variant="outline"
                aria-label={`重置密码 ${row.name}`}
                onClick={() => {
                  setActionError(undefined)
                  setActionNotice(undefined)
                  setResetError(undefined)
                  setPendingReset(row)
                }}
              >
                <KeyRound className="size-3.5" aria-hidden="true" />
                重置密码
              </Button>
            ) : null}
            {row.capabilities.canEdit ? (
              <Button
                size="xs"
                variant="outline"
                aria-label={`编辑 ${row.name}`}
                onClick={() => {
                  setActionError(undefined)
                  setActionNotice(undefined)
                  setEditMemberId(row.memberId)
                  setEditOpen(true)
                }}
              >
                <Pencil className="size-3.5" aria-hidden="true" />
                编辑
              </Button>
            ) : null}
            {row.capabilities.canDelete ? (
              <Button
                size="xs"
                variant="outline"
                aria-label={`删除 ${row.name}`}
                onClick={() => openDelete(row)}
              >
                <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                删除
              </Button>
            ) : null}
          </ActionMenu>
        ),
      },
    ]

  const openCreate = () => {
    setActionError(undefined)
    setActionNotice(undefined)
    setCreateOpen(true)
  }

  const clearCompany = () => {
    setTenantId("")
    window.history.replaceState(window.history.state, "", window.location.pathname)
    clearSelection()
    setPage(1)
  }

  const resetFilters = () => {
    if (tenantId) clearCompany()
    setNameInput("")
    setAppliedName("")
    clearSelection()
    setPage(1)
  }

  const toolbar = (
    <div className="flex flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <Toolbar className="page-toolbar"
        actions={<>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="刷新列表"
            loading={loadState === "refreshing"}
            onClick={() => {
              clearSelection()
              reload(true)
            }}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
          </Button>
          <PageHelp>跨公司查看与维护内部员工账号；姓名、手机号属于全局资料，角色与启用状态只作用于所属公司。</PageHelp>
          <Button onClick={openCreate}>
            <Plus aria-hidden="true" />
            添加用户
          </Button>
        </>}
      >
        <form className="flex items-center gap-2" onSubmit={applyFilter}>
          <SearchField
            aria-label="姓名"
            placeholder="按姓名筛选"
            value={nameInput}
            onChange={(event) => setNameInput(event.target.value)}
            className="w-48"
          />
          <FilterActions onReset={resetFilters} />
        </form>
      </Toolbar>
      {actionNotice ? (
        <p role="status" className="ly-footnote text-muted-foreground">
          {actionNotice}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}
    </div>
  )

  return (
    <div className="cspms-page w-full space-y-4">
      <h2 className="sr-only">全系统用户管理</h2>
      <ListPage
        primaryColumn="name"
        loadState={loadState === "refreshing" ? "ready" : loadState}
        columns={columns}
        rows={rows}
        pagination={{ total, page, pageSize, onPageChange: handlePageChange }}
        appliedFilters={{
          onClear: resetFilters,
          items: [
            {
              label: "所属公司",
              value: tenantId ? rows[0]?.tenantName || "指定公司" : "",
              remove: clearCompany,
            },
            {
              label: "姓名",
              value: appliedName,
              remove: () => {
                setNameInput("")
                setAppliedName("")
                clearSelection()
                setPage(1)
              },
            },
          ],
        }}
        filters={toolbar}
        errorDescription={loadError}
        onRetry={reload}
        emptyTitle="暂无用户"
        emptyDescription="当前筛选条件下没有用户，可调整姓名后重试。"
        selectable
        isRowSelectable={rowSelectable}
        selectedIds={selectedIds}
        onSelectedIdsChange={handleSelectionChange}
      />
      <BatchBar
        selectedIds={selectedIds}
        onDeselectAll={clearSelection}
        actions={[
          {
            id: "delete",
            label: "删除选中",
            visible: true,
            eligibleCount: deletableSelectedIds.length,
            disabledReason: deletableSelectedIds.length ? undefined : "所选对象不可删除",
            onAction: openBatchDelete,
          },
        ]}
      />

      <PlatformUserCreateDialog
        open={createOpen}
        api={api}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />

      <PlatformUserEditDialog
        open={editOpen}
        memberId={editMemberId}
        api={api}
        onClose={() => {
          setEditOpen(false)
          setEditMemberId(null)
        }}
        onSaved={handleSaved}
      />

      <DeleteUserDialog
        open={pendingDelete !== null}
        userName={pendingDelete?.name ?? ""}
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => {
          if (deleteBusy) return
          setPendingDelete(null)
          setDeleteError(undefined)
        }}
        onConfirm={() => void confirmDelete()}
      />

      <BatchDeleteUsersDialog
        open={batchOpen}
        selectedCount={
          batchResult === null ? selectedIds.size : batchRequestSummary.selectedCount
        }
        deletableCount={
          batchResult === null ? deletableSelectedIds.length : batchRequestSummary.deletableCount
        }
        skippedCount={
          batchResult === null ? skippedSelectedCount : batchRequestSummary.skippedCount
        }
        busy={batchBusy}
        overallError={batchOverallError}
        result={batchResult}
        onCancel={closeBatchDelete}
        onConfirm={() => void confirmBatchDelete(deletableSelectedIds)}
        onRetryFailures={() => {
          const failureIds = batchResult?.failures.map((failure) => failure.memberId) ?? []
          const deletableIds = new Set(deletableSelectedIds)
          const retryIds = failureIds.filter((memberId) => deletableIds.has(memberId))
          if (retryIds.length === 0) return
          setBatchRequestSummary({
            selectedCount: retryIds.length,
            deletableCount: retryIds.length,
            skippedCount: 0,
          })
          void confirmBatchDelete(retryIds)
        }}
      />

      <Dialog
        open={pendingReset !== null}
        onOpenChange={(next) => {
          if (!next && !resetBusy) {
            setPendingReset(null)
            setResetError(undefined)
          }
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>重置密码</DialogTitle>
            <DialogDescription>
              {`确认重置「${pendingReset?.name ?? ""}」的密码？重置后该账号在其所有公司的现有登录都会失效。`}
            </DialogDescription>
          </DialogHeader>
          {resetError ? (
            <p role="alert" className="ly-footnote text-destructive">
              {resetError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={resetBusy}
              onClick={() => {
                setPendingReset(null)
                setResetError(undefined)
              }}
            >
              取消
            </Button>
            <Button loading={resetBusy} onClick={() => void confirmReset()}>
              确认重置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OneTimePasswordDialog
        open={credential !== null}
        userName={credential?.userName ?? ""}
        temporaryPassword={credential?.temporaryPassword ?? null}
        affectsOtherCompanies={credential?.affectsOtherCompanies === true}
        onClose={() => setCredential(null)}
      />
    </div>
  )
}