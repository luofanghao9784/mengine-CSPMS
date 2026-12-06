import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { Plus } from "lucide-react"

import { StatusTag } from "@/components/business/status-tag"
import { AuthorityRegionField } from "@/components/company/authority-region-field"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { COMPANY_PARTY_MANAGE_PERMISSION } from "@/app/permission-codes"
import type { ApiError } from "@/lib/api/errors"
import {
  createCompanyParty,
  deleteCompanyParty,
  getCompanyPartyDetail,
  listCompanyParties,
  updateCompanyParty,
  type PartyListItem,
  type PartyType,
  type PartyWritePayload,
} from "@/lib/api/parties"

const PAGE_SIZE = 10

const TABS: ReadonlyArray<{ readonly value: PartyType; readonly label: string }> = [
  { value: "authority", label: "主管部门" },
  { value: "owner", label: "建设单位" },
  { value: "contractor", label: "施工单位" },
]

interface ProjectOption {
  readonly id: string
  readonly name: string
}

interface PartiesPageProps {
  /** 当前公司有效权限点；写操作按钮按 `company.party.manage` 显隐。 */
  readonly permissions: ReadonlySet<string>
  /** 可关联项目（当前公司可见项目）。 */
  readonly projects: readonly ProjectOption[]
}

function isPartyType(value: string): value is PartyType {
  return value === "authority" || value === "owner" || value === "contractor"
}

function errorMessage(error: ApiError | { readonly message: string }): string {
  return error.message.length > 0 ? error.message : "操作失败，请稍后再试"
}

function textOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ""
  return trimmed.length === 0 ? null : trimmed
}

function buildFields(tab: PartyType, editing: boolean): FormDialogField[] {
  const fields: FormDialogField[] = [
    { id: "name", groupId: "basic", label: "单位名称", required: true },
  ]
  if (tab === "authority") {
    fields.push({
      id: "region",
      groupId: "basic",
      label: "地区",
      type: "custom",
    })
  }
  if (tab === "owner") {
    fields.push({
      id: "creditCode",
      groupId: "basic",
      label: "统一社会信用代码",
      required: true,
      placeholder: "18 位字母数字",
    })
  }
  fields.push(
    { id: "contactName", groupId: "contact", label: "联系人" },
    {
      id: "contactPhone",
      groupId: "contact",
      label: editing ? "联系电话（留空则不修改）" : "联系电话",
      placeholder: "如：19900001234",
    },
    { id: "remark", groupId: "basic", label: "备注", type: "textarea" },
  )
  return fields
}

function emptyValues(): FormDialogValues {
  return {
    name: "",
    region: "",
    creditCode: "",
    contactName: "",
    contactPhone: "",
    remark: "",
  }
}

function valuesFromRow(row: PartyListItem): FormDialogValues {
  return {
    name: row.name,
    region: row.region ?? "",
    creditCode: row.creditCode ?? "",
    contactName: row.contactName ?? "",
    // 列表返回的电话是脱敏后的值，编辑时留空表示不修改。
    contactPhone: "",
    remark: row.remark ?? "",
  }
}

function buildWritePayload(
  tab: PartyType,
  values: FormDialogValues,
  projectIds: readonly string[],
  isActive: boolean,
  editing: boolean,
  authorityRegionCodes: readonly string[] | null | undefined,
): Omit<PartyWritePayload, "type"> {
  const payload: Omit<PartyWritePayload, "type"> = {
    name: values.name?.trim() ?? "",
    contactName: textOrNull(values.contactName),
    remark: textOrNull(values.remark),
    isActive,
  }
  const phone = textOrNull(values.contactPhone)
  const withPhone = editing && phone === null ? payload : { ...payload, contactPhone: phone }
  if (tab === "authority") {
    // 行业主管部门：旧 region 文本只读保留，只有用户动过级联才携带 regionCodes。
    return authorityRegionCodes === undefined
      ? withPhone
      : { ...withPhone, regionCodes: authorityRegionCodes }
  }
  const withRegion = { ...withPhone, region: textOrNull(values.region) }
  if (tab === "owner") {
    return { ...withRegion, creditCode: textOrNull(values.creditCode), projectIds }
  }
  return { ...withRegion, projectIds }
}

function regionText(row: PartyListItem): string {
  if (row.regionPath !== null && row.regionPath.length > 0) {
    return row.regionPath.map((entry) => entry.name).join(" / ")
  }
  return row.region ?? "—"
}

function levelText(level: PartyListItem["level"]): string {
  if (level === 1) return "省级"
  if (level === 2) return "市级"
  if (level === 3) return "区级"
  return "—"
}

export function PartiesPage({ permissions, projects }: PartiesPageProps) {
  const canManage = permissions.has(COMPANY_PARTY_MANAGE_PERMISSION)
  const [tab, setTab] = useState<PartyType>("authority")
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [reloadKey, setReloadKey] = useState(0)
  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [items, setItems] = useState<PartyListItem[]>([])
  const [total, setTotal] = useState(0)
  const [actionError, setActionError] = useState<string | undefined>()

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<PartyListItem | null>(null)
  const [values, setValues] = useState<FormDialogValues>(() => emptyValues())
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([])
  const [formActive, setFormActive] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()
  /** 主管部门结构化地区路径：只在用户动过选择时提交。 */
  const [regionCodes, setRegionCodes] = useState<string[]>([])
  const [regionTouched, setRegionTouched] = useState(false)

  // 详情请求序号；新增、改点另一行、切 tab、关闭表单都会推进序号，使在途详情响应失效。
  const detailRequestRef = useRef(0)
  const invalidateDetailRequest = () => {
    detailRequestRef.current += 1
  }

  const [deleteTarget, setDeleteTarget] = useState<PartyListItem | null>(null)
  const [deleteError, setDeleteError] = useState<string | undefined>()
  const [deleting, setDeleting] = useState(false)

  const [deactivateTarget, setDeactivateTarget] = useState<PartyListItem | null>(null)
  const [deactivateError, setDeactivateError] = useState<string | undefined>()
  const [deactivating, setDeactivating] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoadState("loading")
    void listCompanyParties({
      type: tab,
      search,
      page,
      pageSize: PAGE_SIZE,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return
      if (!result.ok) {
        setActionError(undefined)
        setLoadState("error")
        return
      }
      const nextItems = [...result.data.items]
      setItems(nextItems)
      setTotal(result.data.total)
      setLoadState(nextItems.length === 0 ? "empty" : "ready")
    })
    return () => {
      controller.abort()
    }
  }, [page, reloadKey, search, tab])

  const refresh = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  const handleTabChange = (value: string) => {
    if (!isPartyType(value)) return
    invalidateDetailRequest()
    setTab(value)
    setPage(1)
    setActionError(undefined)
  }

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSearch(searchInput.trim())
    setPage(1)
  }

  const openCreate = () => {
    invalidateDetailRequest()
    setEditing(null)
    setValues(emptyValues())
    setSelectedProjectIds([])
    setFormActive(true)
    setFormError(undefined)
    setDirty(false)
    setRegionCodes([])
    setRegionTouched(false)
    setFormOpen(true)
  }

  const openEdit = async (row: PartyListItem) => {
    const requestId = detailRequestRef.current + 1
    detailRequestRef.current = requestId
    setActionError(undefined)
    // 编辑必须用详情回填真实资料；详情失败（含 404）不开空表单。
    const result = await getCompanyPartyDetail(row.id, row.type)
    // 等待期间用户已新增、改点另一行、切 tab 或关闭表单时，过期响应一律丢弃。
    if (detailRequestRef.current !== requestId) return
    if (!result.ok) {
      setActionError(errorMessage(result.error))
      return
    }
    const party = result.data.party
    setEditing(party)
    setValues(valuesFromRow(party))
    setSelectedProjectIds([...party.projectIds])
    setFormActive(party.isActive)
    setFormError(undefined)
    setDirty(false)
    setRegionCodes(party.regionCodes === null ? [] : [...party.regionCodes])
    setRegionTouched(false)
    setFormOpen(true)
  }

  const closeForm = () => {
    invalidateDetailRequest()
    setDirty(false)
    setFormError(undefined)
    setEditing(null)
  }

  const handleFormOpenChange = (open: boolean) => {
    if (!open) invalidateDetailRequest()
    setFormOpen(open)
  }

  const handleFieldChange = (fieldId: string, value: string) => {
    setValues((previous) => ({ ...previous, [fieldId]: value }))
    setDirty(true)
    setFormError(undefined)
  }

  const handleRegionChange = (codes: string[]) => {
    setRegionCodes(codes)
    setRegionTouched(true)
    setDirty(true)
    setFormError(undefined)
  }

  const toggleProject = (projectId: string, checked: boolean) => {
    setSelectedProjectIds((previous) =>
      checked ? [...previous.filter((id) => id !== projectId), projectId] : previous.filter((id) => id !== projectId),
    )
    setDirty(true)
  }

  const handleSave = async (formValues: FormDialogValues): Promise<boolean | undefined> => {
    const formType = editing?.type ?? tab
    const authorityRegionCodes =
      formType !== "authority" || !regionTouched
        ? undefined
        : regionCodes.length === 0
          ? null
          : regionCodes
    const payload = buildWritePayload(
      formType,
      formValues,
      selectedProjectIds,
      formActive,
      editing !== null,
      authorityRegionCodes,
    )
    if (editing === null) {
      const result = await createCompanyParty({ type: formType, ...payload })
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return false
      }
    } else {
      const result = await updateCompanyParty(editing.id, editing.type, payload)
      if (!result.ok) {
        setFormError(errorMessage(result.error))
        return false
      }
    }
    setFormError(undefined)
    refresh()
    return undefined
  }

  const applyToggleActive = async (row: PartyListItem, checked: boolean) => {
    const result = await updateCompanyParty(row.id, row.type, { isActive: checked })
    if (!result.ok) {
      setActionError(errorMessage(result.error))
      return
    }
    setActionError(undefined)
    refresh()
  }

  const handleToggleActive = (row: PartyListItem, checked: boolean) => {
    if (!checked) {
      setDeactivateError(undefined)
      setDeactivateTarget(row)
      return
    }
    void applyToggleActive(row, true)
  }

  const confirmDeactivate = async () => {
    if (deactivateTarget === null) return
    setDeactivating(true)
    const result = await updateCompanyParty(deactivateTarget.id, deactivateTarget.type, { isActive: false })
    setDeactivating(false)
    if (!result.ok) {
      setDeactivateError(errorMessage(result.error))
      return
    }
    setDeactivateTarget(null)
    setDeactivateError(undefined)
    setActionError(undefined)
    refresh()
  }

  const confirmDelete = async () => {
    if (deleteTarget === null) return
    setDeleting(true)
    const result = await deleteCompanyParty(deleteTarget.id, deleteTarget.type)
    setDeleting(false)
    if (!result.ok) {
      setDeleteError(errorMessage(result.error))
      return
    }
    setDeleteTarget(null)
    setDeleteError(undefined)
    refresh()
  }

  const columns = useMemo<ListColumn<PartyListItem>[]>(() => {
    const base: ListColumn<PartyListItem>[] = [
      {
        id: "name",
        header: "单位名称",
        render: (row) => (
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">{row.name}</span>
            {row.isActive ? null : <StatusTag status="停用" />}
          </div>
        ),
      },
    ]
    if (tab === "authority") {
      base.push(
        { id: "region", header: "地区", render: (row) => regionText(row) },
        { id: "level", header: "级别", render: (row) => levelText(row.level) },
      )
    }
    if (tab === "owner") {
      base.push({ id: "creditCode", header: "信用代码", render: (row) => row.creditCode ?? "—" })
    }
    if (tab === "contractor") {
      // 施工人数来自后端按本租户花名册行数的统计；零人时展示 0。
      base.push({ id: "workerCount", header: "施工人数", render: (row) => String(row.workerCount) })
    }
    base.push(
      { id: "contactName", header: "联系人", render: (row) => row.contactName ?? "—" },
      { id: "contactPhone", header: "联系方式", render: (row) => row.contactPhone ?? "—" },
    )
    if (tab === "owner") {
      base.push({ id: "projectCount", header: "关联项目数", render: (row) => String(row.projectCount) })
    }
    base.push({
      id: "actions",
      header: "操作",
      render: (row) => (
        <div className="flex items-center gap-2">
          {canManage ? (
            <Switch
              size="sm"
              checked={row.isActive}
              aria-label={`${row.name} 启用状态`}
              onCheckedChange={(checked) => {
                void handleToggleActive(row, checked)
              }}
            />
          ) : (
            <StatusTag status={row.isActive ? "启用" : "停用"} />
          )}
          {canManage ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => void openEdit(row)}>
                编辑
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => {
                  setDeleteTarget(row)
                  setDeleteError(undefined)
                }}
              >
                删除
              </Button>
            </>
          ) : null}
        </div>
      ),
    })
    return base
  }, [canManage, tab])

  const formFields = useMemo(() => buildFields(editing?.type ?? tab, editing !== null), [editing, tab])
  const formGroups = [
    { id: "basic", title: "基本信息" },
    { id: "contact", title: "联系人" },
  ]
  const projectSelectable = (editing?.type ?? tab) !== "authority"

  return (
    <div className="mx-auto flex max-w-[1080px] flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold text-foreground">参建单位</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          按主管部门、建设单位、施工单位分类维护单位资料与项目关联。
        </p>
      </div>

      <Tabs value={tab} onValueChange={handleTabChange}>
        <TabsList variant="line" aria-label="参建单位分类">
          {TABS.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab} className="mt-4">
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
            filters={
              <div className="flex flex-wrap items-center justify-between gap-2">
                <form className="flex items-center gap-2" onSubmit={handleSearch}>
                  <Input
                    aria-label="按单位名称筛选"
                    placeholder="输入单位名称"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    className="w-56"
                  />
                  <Button type="submit" variant="outline" size="sm">
                    筛选
                  </Button>
                </form>
                {canManage ? (
                  <Button size="sm" onClick={openCreate}>
                    <Plus className="size-3.5" aria-hidden="true" />
                    新增参建单位
                  </Button>
                ) : null}
              </div>
            }
            onRetry={refresh}
            emptyTitle="暂无数据"
            emptyDescription="当前分类或筛选条件下没有单位，可以调整条件后重试。"
            errorDescription="参建单位列表暂时无法显示，请稍后重试。"
          />
          {actionError ? (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {actionError}
            </p>
          ) : null}
        </TabsContent>
      </Tabs>

      <FormDialog
        open={formOpen}
        onOpenChange={handleFormOpenChange}
        title={editing === null ? `新增${TABS.find((item) => item.value === tab)?.label ?? ""}` : "编辑参建单位"}
        description="单位资料与项目关联。"
        groups={formGroups}
        fields={formFields}
        values={values}
        onFieldChange={handleFieldChange}
        dirty={dirty}
        onCancel={closeForm}
        onDraft={() => undefined}
        onSave={handleSave}
        renderField={(field, context) =>
          field.id === "region" && (editing?.type ?? tab) === "authority" ? (
            <AuthorityRegionField
              id={context.fieldId}
              value={regionCodes}
              legacyText={editing?.region ?? null}
              onChange={handleRegionChange}
            />
          ) : undefined
        }
      >
        <div className="space-y-3">
          {formError ? (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          ) : null}
          {projectSelectable ? (
            <div className="space-y-2">
              <Label>关联项目</Label>
              <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-input p-2">
                {projects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">当前公司暂无可关联项目。</p>
                ) : (
                  projects.map((project) => (
                    <label key={project.id} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={selectedProjectIds.includes(project.id)}
                        aria-label={`关联项目 ${project.name}`}
                        onCheckedChange={(checked) => toggleProject(project.id, checked === true)}
                      />
                      <span>{project.name}</span>
                    </label>
                  ))
                )}
              </div>
            </div>
          ) : null}
          <div className="flex items-center justify-between rounded-lg border border-input px-3 py-2">
            <span className="text-sm">启用该单位</span>
            <Switch
              aria-label="启用该单位"
              checked={formActive}
              onCheckedChange={(checked) => {
                setFormActive(checked)
                setDirty(true)
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            停用后该单位所有联系人账号会立即退出登录；重新启用不会自动恢复联系人账号与项目岗位。
          </p>
        </div>
      </FormDialog>

      <Dialog
        open={deactivateTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeactivateTarget(null)
            setDeactivateError(undefined)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>停用参建单位？</DialogTitle>
            <DialogDescription>
              停用「{deactivateTarget?.name ?? ""}」后该单位所有联系人账号会立即退出登录；重新启用不会自动恢复联系人账号与项目岗位。
            </DialogDescription>
          </DialogHeader>
          {deactivateError ? (
            <p role="alert" className="text-xs text-destructive">
              {deactivateError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setDeactivateTarget(null)
                setDeactivateError(undefined)
              }}
            >
              取消
            </Button>
            <Button variant="destructive" disabled={deactivating} onClick={() => void confirmDeactivate()}>
              {deactivating ? "停用中…" : "确认停用"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null)
            setDeleteError(undefined)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除参建单位？</DialogTitle>
            <DialogDescription>
              仅在没有联系人账号、项目成员和施工人员引用时可删除；删除后「{deleteTarget?.name ?? ""}」不再出现在列表与选项中。
            </DialogDescription>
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
                setDeleteTarget(null)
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