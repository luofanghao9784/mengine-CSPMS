import { parseChecklistValue } from "./fields/checklist-field"
import { SuccessFeedback } from "@/components/business/success-feedback"
import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { FilterSelect } from "@/components/list/filter-select"
import { Button as LanyunButton, SearchField, Segmented, Stack, Toolbar } from "@lanyun/ui"
import { SiteCamera } from "./site-photos/camera"
import { fillFromScene, initialScene, photoDefinition } from "./site-photos/scenes"
import type { RecordPhotos } from "./site-photos/photos"
import { ChangeReason, PaymentChanges, VoidPayment, requestChange } from "./payment-changes"
import { ContractFileSelect } from "./contract-file-select"
import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "@/components/ui/popover"
import { ChevronDown } from "lucide-react"
import { DateRangeFilter, dateRangeLabel } from "@/components/list/date-range-filter"
import { RichField, formatPayload, type Formatting } from "@/components/daily-records/rich-field"
import { navigateTo } from "@/components/shell/shell-state"
import { useProjectTaskRefresh } from "@/components/project-home/project-tasks"
import "./record-layout.css"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Camera,
  Eye,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react"

import { BatchBar, ListPage } from "@/components/list"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import type { ListColumn, ListLoadState } from "@/components/list"
import { StatusTag } from "@/components/business/status-tag"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { RecordSummary } from "./record-content-view"
import { RecordVoiceFill } from "./record-voice"
import { ReportNavigation } from "./report-navigation"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { Tone } from "@/lib/status-tones"

import {
  DAILY_RECORD_GROUPS,
  DEFAULT_GROUP_CODE,
  DEFAULT_SUB_TYPE,
  RECORD_STATUS_META,
  findRecordGroup,
  findRecordSubType,
  localDateInUtc8,
  recordGroupLabel,
  recordStatusLabel,
  submissionLabel,
  recordTailCapability,
  recordUploadFields,
  type DailyRecordStatus,
  type RecordDateFieldDef,
  type RecordFieldDef,
  type RecordGroupDef,
  type RecordSpecialTabDef,
  type RecordSubTypeDef,
} from "./catalog"
import { initialReportView, type ReportView } from "./report-view-filter"
import { createDailyRecordsApi } from "./daily-records-api"
import { ConstructionPersonnelPanel } from "./construction-personnel-panel"
import type { ConstructionPersonnelApi } from "./construction-personnel-types"
import {
  NoticeContactFormSection,
  createEmptyNoticeContactFormDrafts,
  draftToWriteInput,
  isNoticeContactFormDecided,
  noticeContactFormDraftsFromRecord,
  validateNoticeContactFormDrafts,
  type NoticeContactFormDrafts,
  type NoticeContactFormImageApi,
  type NoticeContactFormStatuses,
  type NoticeFieldError,
} from "./notice-contact-forms"
import { RecordDetail } from "./record-detail"
import {
  RecordFormUploadsSection,
  createEmptyRecordFormUploadsDraft,
  recordFormUploadsDraftFromRecord,
  recordFormUploadsWriteInput,
  validateRecordFormUploadsDraft,
  type RecordFormUploadApi,
  type RecordFormUploadsDraft,
} from "./record-form-uploads"
import {
  RecordTailUploadsSection,
  createEmptyRecordTailDraft,
  recordTailDraftFromRecord,
  recordTailWriteInput,
  validateRecordTailDraft,
  recordAttachmentApi,
  type RecordTailAttachmentsDraft,
  type RecordTailAttachmentDraft,
  RECORD_TAIL_FILE_MAX_COUNT,
} from "./record-tail-uploads"
import {
  collectRecordContent,
  createEmptyTableRows,
  createEmptyValues,
  isValidRecordDate,
  validateRecordContent,
  valuesFromContent,
  type RecordTableRow,
} from "./record-content"
import { RecordFieldControl } from "./fields"
import type { DailyRecordItem, DailyRecordsApi, HazardOption, NoticeContactFormKind } from "./types"

const CONTRACTOR_FIELD_IDS: ReadonlySet<string> = new Set([
  "constructionUnit",
  "siteContractor",
  "inspectionUnit",
])

const STATUS_FILTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "reported", label: "已填报（不含暂存）" },
  { value: "mineReturned", label: "退回给我的" },
  { value: "draft", label: RECORD_STATUS_META.draft.label },
  { value: "submitted", label: RECORD_STATUS_META.submitted.label },
  { value: "approved", label: RECORD_STATUS_META.approved.label },
  { value: "returned", label: RECORD_STATUS_META.returned.label },
  { value: "voided", label: RECORD_STATUS_META.voided.label },
]

interface AppliedFilters {
  readonly from: string
  readonly to: string
  readonly status: ReportView | DailyRecordStatus
}

const EMPTY_FILTERS: AppliedFilters = { from: "", to: "", status: "all" }

export function formatDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? ""
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`
}

function optionLabel(options: readonly { value: string; label: string }[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value
}

function canEditRecord(
  row: DailyRecordItem,
  canUpdateOwn: boolean,
  canUpdateAny: boolean,
): boolean {
  if (row.status === "approved" || row.status === "voided") return false
  const ownSimple = row.createdByMe && (row.status === "draft" || row.status === "returned")
  return ownSimple ? canUpdateOwn : canUpdateAny
}

function canDeleteRecord(
  row: DailyRecordItem,
  canUpdateOwn: boolean,
  canUpdateAny: boolean,
): boolean {
  if (row.hasApprovedForm || !["draft", "submitted", "returned"].includes(row.status)) return false
  return canUpdateOwn && (row.createdByMe || canUpdateAny)
}

const RECORD_DATE_DEF: RecordDateFieldDef = {
  id: "recordDate",
  label: "填写日期",
  type: "date",
  required: true,
}

const RECORD_DATE_FIELD: FormDialogField = {
  id: "recordDate",
  groupId: "content",
  label: "填写日期",
  required: true,
  type: "date",
}

function toFormField(field: RecordFieldDef): FormDialogField {
  const base = {
    id: field.id,
    groupId: "content",
    label: field.label,
    required: field.required,
  }
  switch (field.type) {
    case "textarea":
      return { ...base, type: "textarea", placeholder: field.placeholder }
    case "boolean":
      return {
        ...base,
        type: "select",
        options: [
          { value: "true", label: "是" },
          { value: "false", label: "否" },
        ],
      }
    case "select":
      return { ...base, type: "select", options: [...field.options] }
    case "date":
      return { ...base, type: "date" }
    case "table":
      // 表格由 `renderField` 渲染，必填校验在 `validateRecordContent` 中完成。
      return { ...base, type: "custom" }
    default:
      return { ...base, type: "text", placeholder: field.placeholder }
  }
}

function fieldsFor(subType: RecordSubTypeDef, values: FormDialogValues): FormDialogField[] {
  const fields = subType.fields.map(toFormField)
  if (values.weatherOk === "false") {
    const reason = fields.find((field) => field.id === "impactReason")
    if (reason) {
      reason.required = true
      reason.requiredMessage = "天气影响施工时必须填写影响原因"
    }
  }
  return [RECORD_DATE_FIELD, ...fields]
}

function GroupTabs({
  activeCode,
  onChange,
}: {
  readonly activeCode: string
  readonly onChange: (group: RecordGroupDef, entry?: RecordTabEntry) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const term = query.trim()
  const groups = DAILY_RECORD_GROUPS.filter((group) => group.label.includes(term))
  const matches = term ? DAILY_RECORD_GROUPS.filter((group) => group.enabled).flatMap((group) =>
    buildTabEntries(group).filter((entry) => entry.label.includes(term) && entry.label !== group.label)
      .map((entry) => ({ group, entry })),
  ) : []
  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next)
      setQuery("")
    }}>
      <PopoverTrigger render={<Button variant="outline" size="sm" />} aria-label="选择记录分组">
        <span className="truncate">{recordGroupLabel(activeCode)}</span>
        <ChevronDown aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverPositioner align="start">
          <PopoverContent aria-label="选择记录分组" className="grid max-h-[min(70dvh,var(--available-height))] grid-rows-[auto_minmax(0,1fr)] gap-1 p-3">
            <SearchField className="w-full" aria-label="搜索记录分组" placeholder="搜索分组或表单" value={query} onChange={(event) => setQuery(event.target.value)} />
            <div className="overflow-y-auto overscroll-contain">
              <div
                role="tablist"
                aria-orientation="vertical"
                aria-label="每日记录分组"
                className="record-categories grid gap-1"
              >
                {groups.map((group) => {
                  const active = group.enabled && group.code === activeCode
                  return (
                    <Button
                      key={group.code}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      variant="ghost"
                      size="sm"
                      disabled={!group.enabled}
                      className="justify-start gap-1"
                      onClick={() => {
                        onChange(group)
                        setOpen(false)
                      }}
                    >
                      {group.label}
                      {!group.enabled ? <span className="ly-caption font-normal">待接入</span> : null}
                    </Button>
                  )
                })}
              </div>
              {matches.length > 0 && (
                <Stack gap="xs" aria-label="匹配的表单" role="group">
                  {matches.map(({ group, entry }) => (
                    <LanyunButton key={`${group.code}-${entry.code}`} variant="secondary"
                      onClick={() => {
                        onChange(group, entry)
                        setOpen(false)
                      }}>
                      {group.label} · {entry.label}
                    </LanyunButton>
                  ))}
                </Stack>
              )}
              {!groups.length && !matches.length && <p role="status">没有匹配的分组或表单</p>}
            </div>
          </PopoverContent>
        </PopoverPositioner>
      </PopoverPortal>
    </Popover>
  )
}

function statusTone(status: DailyRecordStatus): Tone {
  return RECORD_STATUS_META[status].tone
}

export interface DailyRecordsPageProps {
  readonly ledgerCorrection?: { row: DailyRecordItem; close: (submitted: boolean) => void }
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: DailyRecordsApi
  readonly pageSize?: number
  /** 审查审核「施工人员管理」数据源；不传走默认接口。 */
  readonly personnelApi?: ConstructionPersonnelApi
  /** F-56 联系单/通知单预览用工程名称；不传时从记录行回退。 */
  readonly projectName?: string
}

type RecordTabEntry =
  | { readonly kind: "record"; readonly code: string; readonly label: string }
  | { readonly kind: "special"; readonly code: string; readonly label: string }

/** 把独立页签按 `afterSubType` 插入记录子类型页签之间；未指定位置的排在最后。 */
function buildTabEntries(group: RecordGroupDef): RecordTabEntry[] {
  const special = group.specialTabs ?? []
  const placed = new Set<string>()
  const entries: RecordTabEntry[] = []
  const pushSpecial = (tab: RecordSpecialTabDef) => {
    if (tab === undefined || placed.has(tab.code)) return
    placed.add(tab.code)
    entries.push({ kind: "special", code: tab.code, label: tab.label })
  }
  for (const subType of group.subTypes) {
    entries.push({ kind: "record", code: subType.code, label: subType.label })
    for (const tab of special) {
      if (tab.afterSubType === subType.code) pushSpecial(tab)
    }
  }
  for (const tab of special) pushSpecial(tab)
  return entries
}

export function DailyRecordsPage({
  projectId,
  permissions,
  ledgerCorrection,
  api: injectedApi,
  pageSize = 10,
  personnelApi,
  projectName,
}: DailyRecordsPageProps) {
  const api = useMemo(() => injectedApi ?? createDailyRecordsApi(), [injectedApi])

  /** F-64 单据图片：上传/删除/预览都用 adapter 的可选方法；旧调用方没有时只读显示。 */
  const noticeImageApi = useMemo<NoticeContactFormImageApi>(() => {
    const uploadRecordAttachment = api.uploadRecordAttachment
    const deleteRecordAttachment = api.deleteRecordAttachment
    const previewRecordAttachment = api.previewRecordAttachment
    return {
      ...(uploadRecordAttachment === undefined
        ? {}
        : {
          upload: (kind: NoticeContactFormKind, file: File) =>
            uploadRecordAttachment(projectId, kind, file),
        }),
      ...(deleteRecordAttachment === undefined
        ? {}
        : {
          remove: (imageId: string) => deleteRecordAttachment(projectId, imageId),
        }),
      ...(previewRecordAttachment === undefined
        ? {}
        : {
          preview: (imageId: string) => previewRecordAttachment(projectId, imageId),
        }),
    }
  }, [api, projectId])

  const tailAttachmentApi = useMemo(() => recordAttachmentApi(api, projectId), [api, projectId])

  /** F-71 表单专用上传：上传接口按字段类型选 form_file / form_image，其余复用。 */
  const formUploadApi = useMemo<RecordFormUploadApi>(() => {
    const upload = api.uploadRecordFormUploadAttachment
    const remove = api.deleteRecordAttachment
    const preview = api.previewRecordAttachment
    const download = api.downloadRecordAttachment
    return {
      projectId,
      ...(upload === undefined
        ? {}
        : {
          upload: (field: { readonly kind: "file" | "image" }, file: File) =>
            upload(projectId, field.kind === "file" ? "form_file" : "form_image", file),
        }),
      ...(remove === undefined ? {} : { remove: (id: string) => remove(projectId, id) }),
      ...(preview === undefined ? {} : { preview: (id: string) => preview(projectId, id) }),
      ...(download === undefined
        ? {}
        : { download: (id: string) => download(projectId, id) }),
    }
  }, [api, projectId])
  const canCreate = permissions.has("project.record.create")
  const canCapture = canCreate && permissions.has("project.record.view")
  const [cameraEntry] = useState(() =>
    canCapture && !ledgerCorrection && new URLSearchParams(window.location.search).get("camera") === "1"
  )
  const [cameraField, setCameraField] = useState<string>()
  const [camera, setCamera] = useState<"new" | "form" | null>(cameraEntry ? "new" : null)
  useEffect(() => {
    if (!cameraEntry) return
    const url = new URL(window.location.href)
    url.searchParams.delete("camera")
    window.history.replaceState(window.history.state, "", url)
  }, [cameraEntry])
  const [hazardOptions, setHazardOptions] = useState<readonly HazardOption[]>()
  const [hazardLoadError, setHazardLoadError] = useState(false)
  const [contractorNames, setContractorNames] = useState<readonly string[]>([])
  const [unitOptions, setUnitOptions] = useState<readonly string[]>([])

  useEffect(() => {
    if (!canCreate) return
    const loadHazardOptions = api.hazardOptions
    if (loadHazardOptions === undefined) {
      setHazardLoadError(true)
      return
    }
    let cancelled = false
    const run = async () => {
      try {
        const result = await loadHazardOptions(projectId)
        if (cancelled) return
        setHazardLoadError(!result.ok)
        setHazardOptions(result.ok ? result.data : undefined)
      } catch {
        if (!cancelled) setHazardLoadError(true)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [api, canCreate, projectId])

  useEffect(() => {
    if (!canCreate) return
    const loadContractors = api.contractorOptions
    if (loadContractors === undefined) return
    let cancelled = false
    const run = async () => {
      try {
        const result = await loadContractors(projectId)
        if (cancelled) return
        setContractorNames(result.ok ? result.data : [])
      } catch {
        if (!cancelled) setContractorNames([])
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [api, canCreate, projectId])

  useEffect(() => {
    if (!canCreate) return
    const loadUnits = api.unitOptions
    if (loadUnits === undefined) {
      setUnitOptions(contractorNames)
      return
    }
    let cancelled = false
    const run = async () => {
      try {
        const result = await loadUnits(projectId)
        if (cancelled) return
        setUnitOptions(result.ok ? result.data : contractorNames)
      } catch {
        if (!cancelled) setUnitOptions(contractorNames)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [api, canCreate, projectId, contractorNames])

  const canUpdateOwn = permissions.has("project.record.update_own")
  const canUpdateAny = permissions.has("project.record.update_any")
  const [voidTarget, setVoidTarget] = useState<DailyRecordItem | null>(null)
  const [changeReason, setChangeReason] = useState("")

  const [hazardEntry] = useState(() => {
    const query = new URLSearchParams(window.location.search)
    const id = query.get("hazard")
    const group = query.get("group")
    if (!canCreate || !id || !group) return null
    const definition = findRecordSubType(group, "hazard")
    return definition ? { id, group, definition } : null
  })
  const [entry] = useState(() => {
    if (ledgerCorrection) {
      const { groupCode: group, subType } = ledgerCorrection.row
      const definition = findRecordSubType(group, subType)
      return definition ? { group, definition } : null
    }
    if (hazardEntry) return hazardEntry
    const query = new URLSearchParams(window.location.search)
    const group = query.get("group") ?? ""
    const definition = findRecordSubType(group, query.get("subType") ?? "")
    return definition && findRecordGroup(group)?.enabled ? { group, definition } : null
  })
  const [groupCode, setGroupCode] = useState(entry?.group ?? DEFAULT_GROUP_CODE)
  const [subType, setSubType] = useState(entry?.definition.code ?? DEFAULT_SUB_TYPE)
  const [specialTabCode, setSpecialTabCode] = useState<string | null>(null)
  const activeGroup = findRecordGroup(groupCode)
  const activeSubTypes = activeGroup?.subTypes ?? []
  const activeSubType = activeSubTypes.find((item) => item.code === subType) ?? activeSubTypes[0]
  const activeSpecialTab = (activeGroup?.specialTabs ?? []).find(
    (tab) => tab.code === specialTabCode,
  )

  const compact = useCompactDetail(true)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [fromInput, setFromInput] = useState("")
  const [toInput, setToInput] = useState("")
  const [entryView] = useState(initialReportView)
  const [statusInput, setStatusInput] = useState<ReportView | DailyRecordStatus>(entryView)
  const [applied, setApplied] = useState<AppliedFilters>({ ...EMPTY_FILTERS, status: statusInput })
  const [filterError, setFilterError] = useState<string | undefined>(undefined)
  const [page, setPage] = useState(1)

  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [rows, setRows] = useState<DailyRecordItem[]>([])
  const [total, setTotal] = useState(0)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [writeNotice, setWriteNotice] = useState("")
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  // 从危大工程跳转时，等可填报清单返回后再打开表单。手动打开和关闭优先。
  const [manualFormOpen, setFormOpen] = useState<boolean>()
  const checkHazardEntry = hazardEntry !== null && manualFormOpen === undefined
  const formOpen = manualFormOpen ?? (
    checkHazardEntry && !hazardLoadError && !!hazardOptions?.some((item) => item.id === hazardEntry.id)
  )
  const [formSubType, setFormSubType] = useState<RecordSubTypeDef | null>(hazardEntry?.definition ?? null)
  const [editing, setEditing] = useState<DailyRecordItem | null>(null)
  const directSubmit = permissions.has("project.approval.decide") && (!editing || editing.createdByMe)
  const [formatting, setFormatting] = useState<Formatting>({})
  const [formValues, setFormValues] = useState<FormDialogValues>(() => hazardEntry
    ? { ...createEmptyValues(hazardEntry.definition, localDateInUtc8()), hazardId: hazardEntry.id }
    : {})
  const [arrayRows, setArrayRows] = useState<Record<string, RecordTableRow[]>>({})
  const [formDirty, setFormDirty] = useState(false)
  const [formError, setFormError] = useState<string | NoticeFieldError>()
  const [formBusy, setFormBusy] = useState(false)
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set())
  const [contactFormDrafts, setContactFormDrafts] = useState<NoticeContactFormDrafts>(
    createEmptyNoticeContactFormDrafts,
  )
  const [tailDraft, setTailDraft] = useState<RecordTailAttachmentsDraft>(
    createEmptyRecordTailDraft,
  )
  const [formUploadDraft, setFormUploadDraft] = useState<RecordFormUploadsDraft>({})

  const [detail, setDetail] = useState<DailyRecordItem | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DailyRecordItem | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)

  const refreshTasks = useProjectTaskRefresh()
  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
    refreshTasks?.()
  }, [refreshTasks])

  useEffect(() => {
    const refresh = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === projectId) reload()
    }
    window.addEventListener("daily-records-changed", refresh)
    return () => window.removeEventListener("daily-records-changed", refresh)
  }, [projectId, reload])

  useEffect(() => {
    if (ledgerCorrection || activeSubType === undefined || activeSpecialTab !== undefined) return
    let cancelled = false
    setLoadState("loading")
    setLoadError(undefined)
    const run = async () => {
      try {
        const result = await api.list({
          projectId,
          groupCode,
          subType: activeSubType.code,
          ...(applied.from.length > 0 ? { from: applied.from } : {}),
          ...(applied.to.length > 0 ? { to: applied.to } : {}),
          ...(applied.status === "reported" || applied.status === "mineReturned"
            ? { view: applied.status }
            : applied.status === "all" ? {} : { status: applied.status }),
          page,
          pageSize,
        })
        if (cancelled) return
        if (!result.ok) {
          setLoadState("error")
          setLoadError(result.error.message)
          return
        }
        if (page > 1 && result.data.items.length === 0) {
          setPage(Math.max(1, Math.ceil(result.data.total / pageSize)))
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
  }, [api, projectId, ledgerCorrection, groupCode, activeSubType, activeSpecialTab, applied, page, pageSize, reloadKey])

  useEffect(() => {
    setWriteNotice("")
  }, [projectId, groupCode, subType, applied, page])

  const changeGroup = (group: RecordGroupDef, entry?: RecordTabEntry) => {
    if (!group.enabled || group.subTypes.length === 0) return
    setGroupCode(group.code)
    setSubType(entry?.kind === "record" ? entry.code : group.subTypes[0]?.code ?? DEFAULT_SUB_TYPE)
    setSpecialTabCode(entry?.kind === "special" ? entry.code : null)
    setPage(1)
    setSelectedIds(new Set())
  }

  const changeSubType = (next: string) => {
    setSubType(next)
    setSpecialTabCode(null)
    setPage(1)
    setSelectedIds(new Set())
  }

  const changeTab = (next: string) => {
    const special = (activeGroup?.specialTabs ?? []).find((tab) => tab.code === next)
    if (special === undefined) {
      changeSubType(next)
      return
    }
    setSpecialTabCode(special.code)
    setSelectedIds(new Set())
  }

  const applyFilters = () => {
    const from = fromInput.trim()
    const to = toInput.trim()
    if (from.length > 0 && !isValidRecordDate(from)) {
      setFilterError("开始日期不合法")
      return
    }
    if (to.length > 0 && !isValidRecordDate(to)) {
      setFilterError("结束日期不合法")
      return
    }
    if (from.length > 0 && to.length > 0 && from > to) {
      setFilterError("开始日期不能晚于结束日期")
      return
    }
    setFilterError(undefined)
    setFiltersOpen(false)
    setApplied({ from, to, status: statusInput })
    setPage(1)
    setSelectedIds(new Set())
  }

  const resetFilters = () => {
    setFiltersOpen(false)
    setFromInput("")
    setToInput("")
    setStatusInput("all")
    setApplied(EMPTY_FILTERS)
    setPage(1)
    setFilterError(undefined)
    setSelectedIds(new Set())
  }

  const openCreate = (definition = activeSubType) => {
    if (definition === undefined) return
    setAnswered(new Set())
    setEditing(null)
    setFormSubType(definition)
    setFormatting({})
    const values = createEmptyValues(definition, localDateInUtc8())
    if (groupCode === "other" && definition.code === "summary" && projectName) {
      setFormValues({ ...values, projectName })
    } else {
      setFormValues(values)
    }
    setArrayRows(createEmptyTableRows(definition))
    setContactFormDrafts(createEmptyNoticeContactFormDrafts())
    setTailDraft(createEmptyRecordTailDraft())
    setFormUploadDraft(
      createEmptyRecordFormUploadsDraft(recordUploadFields(definition)),
    )
    setFormDirty(false)
    setFormError(undefined)
    setWriteNotice("")
    setFormOpen(true)
  }

  const photoGroup = editing?.groupCode ?? groupCode
  const chooseMaterial = photoGroup === "material_inspection" && !formValues.category
  const photoType = photoGroup === "material_inspection" ? formValues.category || "material" : formSubType?.code
  const formPurpose = photoGroup + "." + photoType
  const cameraDefinition = photoDefinition(formPurpose)
  const cameraScene = camera === "form"
    ? initialScene(formPurpose, formValues, cameraField)
    : initialScene("photo")
  const openFormCamera = (fieldCode?: string) => {
    setCameraField(fieldCode)
    setCamera("form")
  }
  const addRecordPhotos = (photos: RecordPhotos) => {
    const target = photoDefinition(photos.category)
    if (!target) throw new Error("请重新选择拍摄用途")
    if (camera !== "form") {
      resetFilters()
      setGroupCode(target.group)
      changeSubType(target.subType)
      openCreate(target.definition)
    }
    setFormValues(values => {
      const next = fillFromScene(values, photos)
      if (camera !== "form") next.recordDate = photos.date
      return next
    })
    const append = (existing: readonly RecordTailAttachmentDraft[]) => [
      ...existing,
      ...photos.images
        .filter(photo => !existing.some(image => image.id === photo.id))
        .map(photo => ({ ...photo, staged: true })),
    ]
    const field = photos.fieldCode
    if (field) {
      setFormUploadDraft(draft => ({ ...draft, [field]: append(draft[field] ?? []) }))
    } else if (target.material) {
      setTailDraft(draft => ({ ...draft, files: append(draft.files) }))
    } else {
      setTailDraft(draft => ({ ...draft, images: append(draft.images) }))
    }
    setFormDirty(true)
    setCamera(null)
  }

  /** 列表行不含公共尾部；真实接口实现 get 时先读详情，旧调用方则沿用列表行。 */
  const loadRecordDetail = (
    row: DailyRecordItem | string,
    onLoaded: (full: DailyRecordItem) => void,
  ) => {
    const get = api.get
    if (get === undefined) {
      if (typeof row !== "string") onLoaded(row)
      else setActionError("无法读取关联记录")
      return
    }
    void (async () => {
      try {
        const result = await get(projectId, typeof row === "string" ? row : row.id)
        if (result.ok) {
          onLoaded(result.data)
          return
        }
        setActionError(result.error.message)
        if (typeof row !== "string") onLoaded(row)
      } catch (error) {
        setActionError(error instanceof Error ? error.message : "读取记录详情失败")
        if (typeof row !== "string") onLoaded(row)
      }
    })()
  }

  const openEditRecord = useCallback((row: DailyRecordItem) => {
    const definition = findRecordSubType(row.groupCode, row.subType)
    if (definition === undefined) return
    const restored = valuesFromContent(definition, row.content)
    const capability = recordTailCapability(definition)
    const storedTail = recordTailDraftFromRecord(row)
    setChangeReason("")
    setEditing(row)
    setFormSubType(definition)
    setFormatting(row.formatting ?? {})
    setFormValues({ ...restored.values, recordDate: row.recordDate })
    setArrayRows(restored.arrays)
    setContactFormDrafts(
      capability.noticeForm
        ? noticeContactFormDraftsFromRecord(row)
        : createEmptyNoticeContactFormDrafts(),
    )
    // F-70 只暂存该子表单支持的尾部；不支持的既不上传也不随保存提交。
    setTailDraft({
      files: capability.files ? storedTail.files : [],
      images: capability.images ? storedTail.images : [],
      watermark: capability.watermark ? storedTail.watermark : "",
    })
    setFormUploadDraft(
      recordFormUploadsDraftFromRecord(recordUploadFields(definition), row.formUploads),
    )
    setFormDirty(false)
    setFormError(undefined)
    setWriteNotice("")
    setFormOpen(true)
  }, [])

  const correctionRow = ledgerCorrection?.row
  useEffect(() => {
    if (correctionRow) openEditRecord(correctionRow)
  }, [correctionRow, openEditRecord])

  const openEdit = (row: DailyRecordItem) => {
    loadRecordDetail(row, latest => {
      if (canEditRecord(latest, canUpdateOwn, canUpdateAny)) openEditRecord(latest)
      else {
        setActionError("记录状态已变化，请核对最新记录")
        reload()
      }
    })
  }

  const openDetail = (row: DailyRecordItem) => {
    loadRecordDetail(row, setDetail)
  }

  /** 已审批/未通过的单据在表单里只读；新建记录没有历史状态。 */
  const noticeFormStatuses: NoticeContactFormStatuses | undefined =
    editing === null
      ? undefined
      : {
        ...(editing.contactForm === null || editing.contactForm === undefined
          ? {}
          : { contact_form: editing.contactForm.approvalStatus }),
        ...(editing.notice === null || editing.notice === undefined
          ? {}
          : { notice: editing.notice.approvalStatus }),
      }

  /** 弹窗「取消」时删除本次上传但尚未保存的暂存附件；已保存附件不动。 */
  const discardStagedAttachments = useCallback(() => {
    const remove = api.deleteRecordAttachment
    if (remove === undefined) return
    const stagedIds = [
      ...contactFormDrafts.contact_form.images,
      ...contactFormDrafts.notice.images,
      ...tailDraft.files,
      ...tailDraft.images,
      ...Object.values(formUploadDraft).flat(),
    ]
      .filter((item) => item.staged)
      .map((item) => item.id)
    if (stagedIds.length === 0) return
    void (async () => {
      for (const attachmentId of stagedIds) {
        try {
          const result = await remove(projectId, attachmentId)
          if (!result.ok) setActionError(result.error.message)
        } catch {
          setActionError("暂存附件清理失败")
        }
      }
    })()
  }, [api, contactFormDrafts, formUploadDraft, projectId, tailDraft])

  const submitForm = async (action: "draft" | "submit"): Promise<boolean> => {
    if (formSubType === null || formBusy || voiceBusy) return false
    const recordDate = (formValues.recordDate ?? "").trim()
    if (!isValidRecordDate(recordDate)) {
      setFormError("请选择合法的填写日期")
      return false
    }
    const content = collectRecordContent(formSubType, formValues, arrayRows)
    const validation = validateRecordContent(formSubType, content)
    if (validation !== null) {
      setFormError(validation)
      return false
    }
    const noticeValidation = validateNoticeContactFormDrafts(contactFormDrafts, noticeFormStatuses)
    if (noticeValidation !== null) {
      setFormError(noticeValidation)
      return false
    }
    const tailValidation = validateRecordTailDraft(tailDraft)
    if (tailValidation !== null) {
      setFormError(tailValidation)
      return false
    }
    const uploadFields = recordUploadFields(formSubType)
    const formUploadValidation = validateRecordFormUploadsDraft(uploadFields, formUploadDraft)
    if (formUploadValidation !== null) {
      setFormError(formUploadValidation)
      return false
    }
    const tailInput = recordTailWriteInput(tailDraft)
    const capability = recordTailCapability(formSubType)

    setFormBusy(true)
    setFormError(undefined)
    try {
      const input = {
        groupCode: editing?.groupCode ?? groupCode,
        subType: formSubType.code,
        recordDate,
        content,
        ...formatPayload(formValues, formatting),
        action,
        // F-70 子表单没有的尾部项不提交；编辑历史数据时缺省即原样保留，清空由接口在传空值时处理。
        ...(capability.noticeForm
          ? {
            contactForm: isNoticeContactFormDecided(noticeFormStatuses?.contact_form)
              ? undefined
              : draftToWriteInput(contactFormDrafts.contact_form),
            notice: isNoticeContactFormDecided(noticeFormStatuses?.notice)
              ? undefined
              : draftToWriteInput(contactFormDrafts.notice),
          }
          : {}),
        ...(capability.files ? { fileIds: tailInput.fileIds } : {}),
        ...(capability.images ? { imageIds: tailInput.imageIds } : {}),
        ...(capability.watermark ? { watermark: tailInput.watermark } : {}),
        ...(uploadFields.length === 0
          ? {}
          : { formUploads: recordFormUploadsWriteInput(uploadFields, formUploadDraft) }),
      }
      if (editing?.status === "approved") {
        if (!changeReason.trim()) {
          setFormError("请填写更正原因")
          return false
        }
        const change = await requestChange(projectId, editing, changeReason, {
          recordDate, content, formUploads: input.formUploads, fileIds: input.fileIds, imageIds: input.imageIds, formatting: input.formatting,
        })
        if (!change.ok) {
          setFormError(change.error.message)
          return false
        }
        refreshTasks?.()
        setFormOpen(false)
        setEditing(null)
        setFormDirty(false)
        ledgerCorrection?.close(true)
        setWriteNotice("更正申请已提交，审批通过前原台账保持不变。")
        return true
      }
      const result = editing === null
        ? await api.create(projectId, input)
        : await api.update(projectId, editing.id, { ...input, expectedUpdatedAt: editing.updatedAt })
      if (!result.ok) {
        setFormError(result.error.message)
        return false
      }
      setFormOpen(false)
      setEditing(null)
      setFormDirty(false)
      setActionError(undefined)
      setWriteNotice(result.data.status === "approved" ? "每日记录已生效" : `每日记录已保存，当前状态为「${recordStatusLabel(result.data.status)}」`)
      refreshTasks?.()
      reload()
      return true
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "每日记录保存失败，请重试")
      return false
    } finally {
      setFormBusy(false)
    }
  }

  const deleteRecords = async (ids: readonly string[]) => {
    setActionError(undefined)
    setDeleteBusy(true)
    try {
      const result = await api.batchDelete(projectId, ids)
      if (!result.ok) {
        setActionError(result.error.message)
        setSelectedIds(new Set())
        reload()
        return
      }
      setDeleteTarget(null)
      setSelectedIds(new Set())
      setWriteNotice(`已删除 ${ids.length} 条每日记录`)
      reload()
    } finally {
      setDeleteBusy(false)
    }
  }

  const columns = useMemo<ListColumn<DailyRecordItem>[]>(
    () => [
      {
        id: "summary",
        header: "记录内容",
        className: "w-44",
        render: (row) => <RecordSummary row={row} />,
      },
      {
        id: "status",
        header: "状态",
        className: "record-status",
        render: (row) => (
          <div className="flex flex-col items-start gap-1">
            <StatusTag
              status={row.pendingChange === "void" ? "作废待审批" : recordStatusLabel(row.status)}
              tone={statusTone(row.pendingChange === "void" ? "submitted" : row.status)}
            />
            {row.status === "returned" && row.returnReason !== null ? (
              <span className="line-clamp-2 ly-footnote text-destructive" title={row.returnReason}>退回原因：{row.returnReason}</span>
            ) : null}
            {row.hasApprovedForm && (row.status === "submitted" || row.status === "returned") && (
              <span className="ly-footnote text-muted-foreground">关联单据已通过，不可删除</span>
            )}
          </div>
        ),
      },
      {
        id: "recordDate",
        header: "填写日期",
        className: "record-date ly-num ly-r text-right",
        render: (row) => row.recordDate,
      },
      {
        id: "createdByName",
        header: "填报人",
        className: "record-author w-20",
        render: (row) => row.createdByName,
      },
      {
        id: "createdAt",
        header: "上传时间",
        className: "record-time ly-num ly-r text-right w-36",
        render: (row) => formatDateTime(row.createdAt),
      },
      {
        id: "actions",
        header: "操作",
        className: "record-actions w-20",
        render: (row) => {
          const editable = canEditRecord(row, canUpdateOwn, canUpdateAny)
          const deletable = canDeleteRecord(row, canUpdateOwn, canUpdateAny)
          return (
            <ActionMenu>
              {editable ? (
                <LanyunButton size="sm" variant="outline" icon={<Pencil aria-hidden="true" />} aria-label="编辑" onClick={() => openEdit(row)}>
                  {row.status === "draft" ? "继续填写" : row.status === "returned" ? "修改重提" : "编辑"}
                </LanyunButton>
              ) : null}
              <LanyunButton size="sm" variant="outline" icon={<Eye aria-hidden="true" />} onClick={() => openDetail(row)}>
                查看
              </LanyunButton>
              {row.status === "approved" && !row.pendingChange && canUpdateOwn
                && (row.createdByMe || permissions.has("project.approval.decide")) && (
                <LanyunButton variant="outline" size="sm" onClick={() => setVoidTarget(row)}>
                  <span className="text-destructive">作废</span>
                </LanyunButton>
              )}
              {deletable ? (
                <LanyunButton size="sm" variant="outline" icon={<Trash2 className="text-destructive" aria-hidden="true" />} onClick={() => {
                  setActionError(undefined)
                  setDeleteTarget(row)
                }}>
                  删除
                </LanyunButton>
              ) : null}
            </ActionMenu>
          )
        },
      },
    ],
    [canUpdateAny, canUpdateOwn, permissions, projectId, api],
  )

  const showFilters = !activeSpecialTab && (!compact || filtersOpen)
  const typeOptions = activeGroup
    ? buildTabEntries(activeGroup).map(({ code, label }) => ({ value: code, label }))
    : []
  const filters = (
    <div className="record-filter" id="daily-record-filters">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          applyFilters()
        }}
      >
        <DateRangeFilter id="record" from={fromInput} to={toInput} setFrom={setFromInput} setTo={setToInput} />
        <div className="space-y-1">
          <Label className="sr-only" htmlFor="record-status">状态</Label>
          <FilterSelect
            id="record-status"
            className="w-full sm:w-44"
            value={statusInput}
            onValueChange={(value) => {
              if (value !== null) setStatusInput(value as ReportView | DailyRecordStatus)
            }}
            options={STATUS_FILTER_OPTIONS}
          />
        </div>
        <FilterActions onReset={resetFilters} />
      </form>
    </div>
  )

  const formFields = formSubType === null ? [] : fieldsFor(formSubType, formValues)
  const correcting = editing?.status === "approved"
  const inspectionCorrection = correcting && formFields.some(field => field.id === "inspectionItems")
  if (correcting) {
    const hazard = formFields.find(field => field.id === "hazardId")
    if (hazard) {
      formFields.splice(formFields.indexOf(hazard), 1)
      formFields.unshift({ ...hazard, fullWidth: true })
    }
  }
  if (inspectionCorrection) {
    for (const field of formFields) {
      if (field.id === "inspectionItems") field.groupId = "inspection"
      if (field.type === "textarea") field.groupId = "feedback"
    }
  }
  const hazardFieldRequired = formSubType?.fields.some(
    (field) => field.type === "hazard" && field.required,
  ) ?? false
  const submitDisabled = formBusy || (formOpen && hazardFieldRequired && !hazardOptions?.length)
  const hazardSnapshotLabel = editing === null
    ? undefined
    : typeof editing.content.hazardLabel === "string"
      ? editing.content.hazardLabel
      : undefined
  const formTail = recordTailCapability(formSubType)
  // 仅旧记录可能有独立的水印文字，现场照片已由相机直接加印。
  const editWatermark = formTail.watermark && !!editing?.watermark && !correcting
  const showTailUploads = formTail.files || formTail.images || editWatermark
  const formUploadFields = recordUploadFields(formSubType)

  const detailSubType = detail === null
    ? undefined
    : findRecordSubType(detail.groupCode, detail.subType)

  const deleteTargetSubType = deleteTarget === null
    ? undefined
    : findRecordSubType(deleteTarget.groupCode, deleteTarget.subType)

  const effectiveProjectName =
    projectName
    ?? detail?.projectName
    ?? rows.find((row) => row.projectName !== undefined)?.projectName
    ?? ""

  return (
    <div className="cspms-page w-full space-y-3" data-daily-project={projectId}
      data-record-group={activeSpecialTab ? undefined : groupCode}
      data-record-subtype={activeSpecialTab ? undefined : activeSubType?.code}>
      {!ledgerCorrection && <>
      <Toolbar className="page-toolbar report-toolbar"
        lead={<>
          <h2 className="sr-only">每日记录</h2>
          <ReportNavigation projectId={projectId} current="daily" />
        </>}
        actions={<>
          {!activeSpecialTab && canUpdateOwn && <PaymentChanges permissions={permissions} key={`changes-${projectId}`} projectId={projectId} />}
          {canCreate && !activeSpecialTab && activeSubType && (
            <LanyunButton variant="primary" onClick={() => openCreate()} aria-description={permissions.has("project.approval.decide") ? "暂存后可继续编辑，提交后直接生效。" : "暂存后可继续编辑，提交审批后由总监审核。"}>
              <Plus aria-hidden="true" className="size-3.5" />
              添加记录
            </LanyunButton>
          )}
        </>}
      >
        {!compact && showFilters && filters}
      </Toolbar>

      <Stack direction="row" gap="sm" className="record-types" wrap>
        <GroupTabs activeCode={groupCode} onChange={changeGroup} />
        {activeGroup && activeSubType && (compact ? (
          <FilterSelect aria-label="子类型" options={typeOptions}
            value={activeSpecialTab?.code ?? activeSubType.code} onValueChange={changeTab} />
        ) : (
          <div className="min-w-0 max-w-full overflow-x-auto">
            <Segmented
              role="tabs" label="子类型"
              value={activeSpecialTab?.code ?? activeSubType.code}
              items={typeOptions}
              onChange={changeTab}
            />
          </div>
        ))}
        {compact && !activeSpecialTab && (
          <LanyunButton variant="outline" className="ml-auto" aria-expanded={filtersOpen}
            aria-controls={filtersOpen ? "daily-record-filters" : undefined} onClick={() => setFiltersOpen(!filtersOpen)}>
            筛选
          </LanyunButton>
        )}
        {activeGroup?.pendingSubTypes?.map((item) => (
          <LanyunButton key={item.label} variant="secondary" size="sm" disabled>{item.label} · 待接入</LanyunButton>
        ))}
      </Stack>
      {compact && showFilters && filters}
      {showFilters && filterError !== undefined ? (
        <p role="alert" className="ly-footnote text-destructive">
          {filterError}
        </p>
      ) : null}
      {checkHazardEntry && !formOpen && (hazardLoadError || hazardOptions) && (
        <p role="alert" className="ly-footnote text-destructive">
          {hazardLoadError
            ? "危大工程清单加载失败，请刷新后重试。"
            : "该危大工程已销项或不在可填报范围内，请到危大管理查看。"}
        </p>
      )}
      {writeNotice && !actionError && (
        <SuccessFeedback message={writeNotice} />
      )}
      {actionError !== undefined ? (
        <p role="alert" className="ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}
      {activeGroup === undefined || activeSubType === undefined ? (
        <div role="status" className="rounded-xl bg-card p-6 ly-body text-muted-foreground ring-1 ring-foreground/10">
          此分组暂不可用。
        </div>
      ) : (
        <div role="tabpanel" aria-label={activeSpecialTab?.label ?? activeSubType.label} data-slot="tabs-content">
          {activeSpecialTab !== undefined ? (
            <ConstructionPersonnelPanel
              projectId={projectId}
              permissions={permissions}
              api={personnelApi}
            />
          ) : (
            <>
              <ListPage
                appliedFilters={{
                  onClear: resetFilters,
                  items: [
                    {
                      label: "日期",
                      value: dateRangeLabel(applied.from, applied.to),
                      remove: () => {
                        setFromInput("")
                        setToInput("")
                        setApplied({ ...applied, from: "", to: "" })
                        setPage(1)
                        setSelectedIds(new Set())
                      },
                    },
                    {
                      label: "状态",
                      value: applied.status === "all" ? "" : optionLabel(STATUS_FILTER_OPTIONS, applied.status),
                      remove: () => {
                        setStatusInput("all")
                        setApplied({ ...applied, status: "all" })
                        setPage(1)
                        setSelectedIds(new Set())
                      },
                    },
                  ],
                }}
                className="record-list daily-record-list"
                isRowSelectable={(row) => canDeleteRecord(row, canUpdateOwn, canUpdateAny)}
                loadState={loadState}
                columns={columns}
                rows={rows}
                onRowOpen={openDetail}
                pagination={{ total, page, pageSize, onPageChange: setPage }}
                selectable={canUpdateOwn}
                selectedIds={selectedIds}
                onSelectedIdsChange={setSelectedIds}
                errorDescription={loadError}
                onRetry={reload}
                emptyTitle={`还没有${activeSubType.label}记录`}
              />

              <BatchBar
                selectedIds={selectedIds}
                onDeselectAll={() => setSelectedIds(new Set())}
                actions={[
                  {
                    id: "delete",
                    label: "批量删除",
                    variant: "destructive",
                    visible: canUpdateOwn,
                    requireConfirm: true,
                    confirmTitle: "删除所选记录",
                    confirmDescription: "所选记录及其附件将一并删除，无法恢复。若有记录或关联单据已审批通过，整批不会删除。",
                    onAction: (ids) => deleteRecords([...ids]),
                  },
                ]}
              />
            </>
          )}
        </div>
      )}

      </>}
      {camera && canCapture && (
        <SiteCamera
          key={projectId}
          projectId={projectId}
          initial={cameraScene}
          inForm={camera === "form"}
          chooseMaterial={camera === "form" && chooseMaterial}
          existingCount={camera !== "form" ? 0 : cameraField
            ? formUploadDraft[cameraField]?.length ?? 0
            : tailDraft.files.length}
          hazards={hazardOptions ?? []}
          canArchive={permissions.has("project.archive.upload")}
          onClose={() => {
            setCamera(null)
            if (camera === "new") navigateTo(`/projects/${encodeURIComponent(projectId)}/home`, { replace: true })
          }}
          onRecord={addRecordPhotos}
        />
      )}
      {voidTarget && <VoidPayment projectId={projectId} row={voidTarget} close={submitted => {
        setVoidTarget(null)
        if (submitted) {
          setWriteNotice("作废申请已提交，总监审批通过后生效。")
          reload()
        }
      }} />}
      <FormDialog
        className={`record-entry daily-record-form${correcting ? " change-dialog" : ""}${inspectionCorrection ? " inspection-correction" : ""}`}
        open={formOpen && camera !== "form"}
        onOpenChange={(open) => {
          setFormOpen(open)
          if (!open) {
            ledgerCorrection?.close(false)
            setEditing(null)
            setFormDirty(false)
            setFormError(undefined)
            setContactFormDrafts(createEmptyNoticeContactFormDrafts())
            setTailDraft(createEmptyRecordTailDraft())
            setFormUploadDraft({})
          }
        }}
        title={editing?.status === "approved" ? "申请更正记录" : editing === null ? "添加记录" : "编辑记录"}
        saveLabel={editing?.status === "approved" ? "提交更正申请" : directSubmit ? "提交生效" : submissionLabel(editing?.status)}
        description={formSubType === null ? undefined : `${formSubType.label} · ${recordGroupLabel(groupCode)}`}
        hideDraftAction={
          editing !== null
          && (editing.status === "approved" || editing.status === "submitted" || editing.status === "returned")
        }
        disableSubmit={submitDisabled || voiceBusy || (correcting && !changeReason.trim())}
        preventDismiss={formBusy}
        groups={inspectionCorrection ? [
          { id: "content", title: "记录信息", columns: 2 },
          { id: "inspection", title: "巡视检查情况" },
          { id: "feedback", title: "评价与整改" },
        ] : [{
          id: "content",
          title: "记录信息",
          columns: formFields[1]?.type === "text" && formFields[2]?.type === "text" ? 3 : 2,
        }]}
        fields={formFields}
        values={formValues}
        dirty={formDirty}
        onFieldChange={(fieldId, value) => {
          setFormValues((previous) => ({ ...previous, [fieldId]: value }))
          setFormDirty(true)
        }}
        onCancel={() => {
          discardStagedAttachments()
          setEditing(null)
          setFormDirty(false)
          setFormError(undefined)
          setContactFormDrafts(createEmptyNoticeContactFormDrafts())
          setTailDraft(createEmptyRecordTailDraft())
        }}
        onDraft={() => submitForm("draft")}
        submitError={typeof formError === "string" ? formError : undefined}
        onSave={() => submitForm("submit")}
        renderField={(dialogField, context) => {
          const definition = dialogField.id === "recordDate"
            ? RECORD_DATE_DEF
            : formSubType?.fields.find((field) => field.id === dialogField.id)
          if (definition === undefined) return undefined
          if (definition.id === "contractFileId") {
            return <ContractFileSelect id={context.fieldId} projectId={projectId}
              value={formValues[definition.id] ?? ""} readOnly={context.readOnly}
              onChange={(fileId) => {
                setFormValues(previous => ({ ...previous, contractFileId: fileId }))
                setFormDirty(true)
              }} />
          }
          if (definition.type === "textarea") {
            return (
              <RichField
                id={context.fieldId}
                label={definition.label}
                value={formValues[definition.id] ?? ""}
                maxLength={definition.maxLength}
                required={dialogField.required}
                placeholder={definition.placeholder}
                readOnly={context.readOnly}
                invalid={context.invalid}
                ranges={formatting[definition.id]}
                onChange={(value, ranges) => {
                  setFormValues((previous) => ({ ...previous, [definition.id]: value }))
                  setFormatting((previous) => ({ ...previous, [definition.id]: ranges ?? [] }))
                  setFormDirty(true)
                }}
              />
            )
          }
          return (
            <RecordFieldControl
              field={definition}
              inputId={context.fieldId}
              value={formValues[definition.id] ?? ""}
              readOnly={context.readOnly}
              invalid={context.invalid}
              onChange={(value) => {
                if (["boolean", "select", "date", "datetime"].includes(definition.type)) {
                  setAnswered(previous => new Set(previous).add(definition.id))
                }
                if (definition.type === "checklist") {
                  const old = parseChecklistValue(formValues[definition.id] ?? "", definition.items)
                  const current = parseChecklistValue(value, definition.items)
                  setAnswered(previous => {
                    const next = new Set(previous)
                    current.forEach((answer, i) => {
                      if (answer !== old[i]) next.add(definition.id + "-" + i)
                    })
                    return next
                  })
                }
                setFormValues((previous) => ({ ...previous, [definition.id]: value }))
                setFormDirty(true)
              }}
              tableRows={definition.type === "table" ? arrayRows[definition.id] ?? [] : undefined}
              onTableChange={definition.type === "table"
                ? (next) => {
                  if (definition.id === "items" || definition.id === "personnel") {
                    const column = definition.id === "items" ? "result" : "validUntil"
                    const old = arrayRows[definition.id] ?? []
                    setAnswered(previous => {
                      const touched = new Set(previous)
                      next.forEach((row, i) => {
                        if ((row[column] ?? "") !== (old[i]?.[column] ?? "")) touched.add(definition.id + "-" + i + "-" + column)
                      })
                      return touched
                    })
                  }
                  setArrayRows((previous) => ({ ...previous, [definition.id]: next }))
                  setFormDirty(true)
                }
                : undefined}
              hazardOptions={definition.type === "hazard" ? hazardOptions : undefined}
              hazardSnapshotLabel={
                definition.type === "hazard" ? hazardSnapshotLabel : undefined
              }
              suggestions={
                definition.type === "text" && CONTRACTOR_FIELD_IDS.has(definition.id)
                  ? contractorNames
                  : undefined
              }
            />
          )
        }}
      >
        {formSubType !== null && formUploadFields.length > 0 ? (
          <RecordFormUploadsSection
            fields={formUploadFields}
            camera={field => canCapture && !correcting && cameraDefinition?.destinations.some(item => item.code === field.code) && (
              <LanyunButton type="button" variant="outline" size={field.kind === "file" ? "sm" : "md"} icon={<Camera size={14} strokeWidth={1.6} />}
                disabled={formBusy || (formUploadDraft[field.code]?.length ?? 0) >= field.max}
                onClick={() => openFormCamera(field.code)}>现场拍摄</LanyunButton>
            )}
            draft={formUploadDraft}
            onChange={(next) => {
              setFormUploadDraft(next)
              setFormDirty(true)
            }}
            disabled={formBusy}
            api={formUploadApi}
          />
        ) : null}
        {editing?.status === "approved" && (
          <ChangeReason label="更正原因（必填）" value={changeReason} disabled={formBusy}
            onChange={value => {
              setChangeReason(value)
              setFormDirty(true)
            }} />
        )}
        {editing?.status !== "approved" && formSubType !== null && formTail.noticeForm ? (
          <NoticeContactFormSection
            drafts={contactFormDrafts}
            error={typeof formError === "object" ? formError : undefined}
            onChange={(next) => {
              if (typeof formError === "object") {
                const { kind, field } = formError
                if (!next[kind].enabled || next[kind][field] !== contactFormDrafts[kind][field]) {
                  setFormError(undefined)
                }
              }
              setContactFormDrafts(next)
              setFormDirty(true)
            }}
            unitOptions={unitOptions}
            projectName={effectiveProjectName}
            disabled={formBusy}
            statuses={noticeFormStatuses}
            imageApi={noticeImageApi}
          />
        ) : null}
        {formOpen && camera !== "form" && formSubType && permissions.has("project.record.view")
          && (editing ? canUpdateOwn && canEditRecord(editing, canUpdateOwn, canUpdateAny) : canCreate) && (
          <RecordVoiceFill
            key={[projectId, photoGroup, formSubType.code, editing?.id].join(":")}
            projectId={projectId} groupCode={photoGroup} form={formSubType} recordId={editing?.id}
            values={formValues} tables={arrayRows} touched={answered} disabled={formBusy}
            onBusy={setVoiceBusy}
            onChange={({ values, tables }) => {
              setFormValues(previous => ({ ...previous, ...values }))
              setArrayRows(previous => ({ ...previous, ...tables }))
              setFormDirty(true)
              setFormError(undefined)
            }}
          />
        )}
        {formSubType !== null && showTailUploads ? (
          <RecordTailUploadsSection
            camera={cameraDefinition && !cameraDefinition.destinations.length && !correcting && canCapture && (
              <LanyunButton type="button" variant="outline" icon={<Camera size={14} strokeWidth={1.6} />}
                disabled={formBusy || (!!cameraDefinition.material && tailDraft.files.length >= RECORD_TAIL_FILE_MAX_COUNT)}
                onClick={() => openFormCamera()}>现场拍摄</LanyunButton>
            )}
            draft={tailDraft}
            onChange={(next) => {
              setTailDraft(next)
              setFormDirty(true)
            }}
            disabled={formBusy}
            api={tailAttachmentApi}
            onBusyChange={setFormBusy}
            capability={{ ...formTail, watermark: editWatermark }}
          />
        ) : null}
      </FormDialog>

      <FormDialog
        className="record-entry"
        open={detail !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null)
        }}
        readOnly
        title="查看记录"
        description={detail === null || detailSubType === undefined
          ? undefined
          : `${detailSubType.label} · ${detail.recordDate} · 上传人员 ${detail.createdByName}`}
        groups={[]}
        fields={[]}
        values={{}}
        dirty={false}
        onFieldChange={() => undefined}
        onCancel={() => setDetail(null)}
        onSave={() => undefined}
      >
        {detail && <RecordDetail detail={detail} projectName={effectiveProjectName} attachments={tailAttachmentApi} />}
      </FormDialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) setDeleteTarget(null)
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>删除记录</DialogTitle>
            <DialogDescription>
              确认删除「{deleteTargetSubType?.label ?? "所选记录"}」？
              记录及其附件将一并删除，无法恢复。
            </DialogDescription>
          </DialogHeader>
          {actionError !== undefined ? (
            <p role="alert" className="ly-footnote text-destructive">
              {actionError}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              loading={deleteBusy}
              onClick={() => {
                if (deleteTarget !== null) void deleteRecords([deleteTarget.id])
              }}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
