import { useCallback, useEffect, useMemo, useState } from "react"
import {
  CalendarDays,
  Eye,
  FileText,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react"

import { BatchBar, ListPage } from "@/components/list"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog"
import type { ListColumn, ListLoadState } from "@/components/list"
import { StatusTag } from "@/components/business/status-tag"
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { navigateTo } from "@/components/shell/shell-state"
import { WeatherPrompt } from "@/components/project-home/weather-prompt"
import type { ProjectHomeApi } from "@/components/project-home/types"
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
  recordTailCapability,
  recordUploadFields,
  type DailyRecordStatus,
  type RecordDateFieldDef,
  type RecordFieldDef,
  type RecordGroupDef,
  type RecordSpecialTabDef,
  type RecordSubTypeDef,
} from "./catalog"
import { createDailyRecordsApi } from "./daily-records-api"
import { ConstructionPersonnelPanel } from "./construction-personnel-panel"
import type { ConstructionPersonnelApi } from "./construction-personnel-types"
import {
  NoticeContactFormSection,
  NoticeContactFormsView,
  createEmptyNoticeContactFormDrafts,
  draftToWriteInput,
  isNoticeContactFormDecided,
  noticeContactFormDraftsFromRecord,
  validateNoticeContactFormDrafts,
  type NoticeContactFormDrafts,
  type NoticeContactFormImageApi,
  type NoticeContactFormStatuses,
} from "./notice-contact-forms"
import { RecordContentView } from "./record-content-view"
import {
  RecordFormUploadsSection,
  RecordFormUploadsView,
  createEmptyRecordFormUploadsDraft,
  recordFormUploadsDraftFromRecord,
  recordFormUploadsWriteInput,
  validateRecordFormUploadsDraft,
  type RecordFormUploadApi,
  type RecordFormUploadsDraft,
} from "./record-form-uploads"
import {
  RecordTailUploadsSection,
  RecordTailUploadsView,
  createEmptyRecordTailDraft,
  recordTailDraftFromRecord,
  recordTailWriteInput,
  validateRecordTailDraft,
  type RecordTailAttachmentApi,
  type RecordTailAttachmentsDraft,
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
  { value: "draft", label: RECORD_STATUS_META.draft.label },
  { value: "submitted", label: RECORD_STATUS_META.submitted.label },
  { value: "approved", label: RECORD_STATUS_META.approved.label },
  { value: "returned", label: RECORD_STATUS_META.returned.label },
]

interface AppliedFilters {
  readonly from: string
  readonly to: string
  readonly status: "all" | DailyRecordStatus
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
  if (row.status === "approved") return false
  const ownSimple = row.createdByMe && (row.status === "draft" || row.status === "returned")
  return ownSimple ? canUpdateOwn : canUpdateAny
}

function canDeleteRecord(
  row: DailyRecordItem,
  canUpdateOwn: boolean,
  canUpdateAny: boolean,
): boolean {
  if (row.status !== "draft") return false
  return row.createdByMe ? canUpdateOwn : canUpdateAny
}

const RECORD_DATE_DEF: RecordDateFieldDef = {
  id: "recordDate",
  label: "填写日期",
  type: "date",
  required: true,
}

const RECORD_DATE_FIELD: FormDialogField = {
  id: "recordDate",
  groupId: "basic",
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

function fieldsFor(subType: RecordSubTypeDef): FormDialogField[] {
  return [RECORD_DATE_FIELD, ...subType.fields.map(toFormField)]
}

function ReportNavigation({
  projectId,
  onNavigate,
}: {
  readonly projectId: string
  readonly onNavigate: (path: string) => void
}) {
  const weeklyPath = `/projects/${projectId}/records/weekly`
  return (
    <nav aria-label="记录类型" className="space-y-1 rounded-xl bg-card p-2 ring-1 ring-foreground/10">
      <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">记录</p>
      <span
        aria-current="page"
        className="flex h-9 items-center gap-2 rounded-lg bg-muted px-3 text-sm font-medium"
      >
        <NotebookPen aria-hidden="true" className="size-4" />
        每日记录
      </span>
      <a
        href={weeklyPath}
        className="flex h-9 items-center gap-2 rounded-lg px-3 text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
        onClick={(event) => {
          event.preventDefault()
          onNavigate(weeklyPath)
        }}
      >
        <CalendarDays aria-hidden="true" className="size-4" />
        监理周报
      </a>
      <a
        href={`/projects/${projectId}/records/monthly`}
        className="flex h-9 items-center gap-2 rounded-lg px-3 text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
        onClick={(event) => {
          event.preventDefault()
          onNavigate(`/projects/${projectId}/records/monthly`)
        }}
      >
        <CalendarDays aria-hidden="true" className="size-4" />
        监理月报
      </a>
      <button
        type="button"
        disabled
        aria-disabled="true"
        className="flex h-9 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-muted-foreground opacity-60"
      >
        <FileText aria-hidden="true" className="size-4" />
        监理期报
        <span className="ml-auto text-[11px]">待接入</span>
      </button>
    </nav>
  )
}

function GroupTabs({
  activeCode,
  onChange,
}: {
  readonly activeCode: string
  readonly onChange: (group: RecordGroupDef) => void
}) {
  return (
    <div
      role="tablist"
      aria-label="每日记录分组"
      className="flex flex-wrap gap-1 rounded-xl bg-muted p-1"
    >
      {DAILY_RECORD_GROUPS.map((group) => {
        const active = group.enabled && group.code === activeCode
        return (
          <Button
            key={group.code}
            type="button"
            role="tab"
            aria-selected={active}
            variant={active ? "default" : "ghost"}
            size="sm"
            disabled={!group.enabled}
            className="gap-1 aria-disabled:opacity-60"
            onClick={() => {
              if (group.enabled) onChange(group)
            }}
          >
            {group.label}
            {!group.enabled ? <span className="text-[11px] font-normal">待接入</span> : null}
          </Button>
        )
      })}
    </div>
  )
}

function statusTone(status: DailyRecordStatus): Tone {
  return RECORD_STATUS_META[status].tone
}

export interface DailyRecordsPageProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: DailyRecordsApi
  readonly pageSize?: number
  /** 审查审核「施工人员管理」数据源；不传走默认接口。 */
  readonly personnelApi?: ConstructionPersonnelApi
  /** 本日天气提醒复用的项目首页数据源；不传走默认接口。 */
  readonly weatherApi?: ProjectHomeApi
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
  api: injectedApi,
  pageSize = 10,
  personnelApi,
  weatherApi,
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

  /** F-65 记录尾部附件：与 F-64 共用上传/删除/预览接口，下载单独取 blob。 */
  const tailAttachmentApi = useMemo<RecordTailAttachmentApi>(() => {
    const upload = api.uploadRecordTailAttachment
    const remove = api.deleteRecordAttachment
    const preview = api.previewRecordAttachment
    const download = api.downloadRecordAttachment
    return {
      ...(upload === undefined
        ? {}
        : {
          uploadFile: (file: File) => upload(projectId, "record_file", file),
          uploadImage: (file: File) => upload(projectId, "record_image", file),
        }),
      ...(remove === undefined ? {} : { remove: (id: string) => remove(projectId, id) }),
      ...(preview === undefined ? {} : { preview: (id: string) => preview(projectId, id) }),
      ...(download === undefined
        ? {}
        : { download: (id: string) => download(projectId, id) }),
    }
  }, [api, projectId])

  /** F-71 表单专用上传：上传接口按字段类型选 form_file / form_image，其余复用。 */
  const formUploadApi = useMemo<RecordFormUploadApi>(() => {
    const upload = api.uploadRecordFormUploadAttachment
    const remove = api.deleteRecordAttachment
    const preview = api.previewRecordAttachment
    const download = api.downloadRecordAttachment
    return {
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
  const [hazardOptions, setHazardOptions] = useState<readonly HazardOption[]>([])
  const [contractorNames, setContractorNames] = useState<readonly string[]>([])
  const [unitOptions, setUnitOptions] = useState<readonly string[]>([])

  useEffect(() => {
    const loadHazardOptions = api.hazardOptions
    if (loadHazardOptions === undefined) return
    let cancelled = false
    const run = async () => {
      try {
        const result = await loadHazardOptions(projectId)
        if (cancelled) return
        setHazardOptions(result.ok ? result.data : [])
      } catch {
        if (!cancelled) setHazardOptions([])
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [api, projectId])

  useEffect(() => {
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
  }, [api, projectId])

  useEffect(() => {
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
  }, [api, projectId, contractorNames])

  const canCreate = permissions.has("project.record.create")
  const canUpdateOwn = permissions.has("project.record.update_own")
  const canUpdateAny = permissions.has("project.record.update_any")
  const canDeleteAny = canUpdateOwn || canUpdateAny

  const [groupCode, setGroupCode] = useState(DEFAULT_GROUP_CODE)
  const [subType, setSubType] = useState(DEFAULT_SUB_TYPE)
  const [specialTabCode, setSpecialTabCode] = useState<string | null>(null)
  const activeGroup = findRecordGroup(groupCode)
  const activeSubTypes = activeGroup?.subTypes ?? []
  const activeSubType = activeSubTypes.find((item) => item.code === subType) ?? activeSubTypes[0]
  const activeSpecialTab = (activeGroup?.specialTabs ?? []).find(
    (tab) => tab.code === specialTabCode,
  )

  const [fromInput, setFromInput] = useState("")
  const [toInput, setToInput] = useState("")
  const [statusInput, setStatusInput] = useState<"all" | DailyRecordStatus>("all")
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS)
  const [filterError, setFilterError] = useState<string | undefined>(undefined)
  const [page, setPage] = useState(1)

  const [loadState, setLoadState] = useState<ListLoadState>("loading")
  const [rows, setRows] = useState<DailyRecordItem[]>([])
  const [total, setTotal] = useState(0)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  const [formOpen, setFormOpen] = useState(false)
  const [formSubType, setFormSubType] = useState<RecordSubTypeDef | null>(null)
  const [editing, setEditing] = useState<DailyRecordItem | null>(null)
  const [formValues, setFormValues] = useState<FormDialogValues>({})
  const [arrayRows, setArrayRows] = useState<Record<string, RecordTableRow[]>>({})
  const [formDirty, setFormDirty] = useState(false)
  const [formError, setFormError] = useState<string | undefined>(undefined)
  const [formBusy, setFormBusy] = useState(false)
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

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    if (activeSubType === undefined || activeSpecialTab !== undefined) return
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
          ...(applied.status !== "all" ? { status: applied.status } : {}),
          page,
          pageSize,
        })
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
  }, [api, projectId, groupCode, activeSubType, activeSpecialTab, applied, page, pageSize, reloadKey])

  const changeGroup = (group: RecordGroupDef) => {
    if (!group.enabled || group.subTypes.length === 0) return
    setGroupCode(group.code)
    setSubType(group.subTypes[0]?.code ?? DEFAULT_SUB_TYPE)
    setSpecialTabCode(null)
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
    setApplied({ from, to, status: statusInput })
    setPage(1)
    setSelectedIds(new Set())
  }

  const resetFilters = () => {
    setFromInput("")
    setToInput("")
    setStatusInput("all")
    setApplied(EMPTY_FILTERS)
    setPage(1)
    setFilterError(undefined)
    setSelectedIds(new Set())
  }

  const openCreate = () => {
    if (activeSubType === undefined) return
    setEditing(null)
    setFormSubType(activeSubType)
    setFormValues(createEmptyValues(activeSubType, localDateInUtc8()))
    setArrayRows(createEmptyTableRows(activeSubType))
    setContactFormDrafts(createEmptyNoticeContactFormDrafts())
    setTailDraft(createEmptyRecordTailDraft())
    setFormUploadDraft(
      createEmptyRecordFormUploadsDraft(recordUploadFields(activeSubType)),
    )
    setFormDirty(false)
    setFormError(undefined)
    setFormOpen(true)
  }

  /** 列表行不含公共尾部；真实接口实现 get 时先读详情，旧调用方则沿用列表行。 */
  const loadRecordDetail = (
    row: DailyRecordItem,
    onLoaded: (full: DailyRecordItem) => void,
  ) => {
    const get = api.get
    if (get === undefined) {
      onLoaded(row)
      return
    }
    void (async () => {
      try {
        const result = await get(projectId, row.id)
        if (result.ok) {
          onLoaded(result.data)
          return
        }
        setActionError(result.error.message)
        onLoaded(row)
      } catch (error) {
        setActionError(error instanceof Error ? error.message : "读取记录详情失败")
        onLoaded(row)
      }
    })()
  }

  const openEditRecord = (row: DailyRecordItem) => {
    const definition = findRecordSubType(row.groupCode, row.subType)
    if (definition === undefined) return
    const restored = valuesFromContent(definition, row.content)
    const capability = recordTailCapability(definition)
    const storedTail = recordTailDraftFromRecord(row)
    setEditing(row)
    setFormSubType(definition)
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
    setFormOpen(true)
  }

  const openEdit = (row: DailyRecordItem) => {
    loadRecordDetail(row, openEditRecord)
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
    if (formSubType === null || formBusy) return false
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
      const result = editing === null
        ? await api.create(projectId, input)
        : await api.update(projectId, editing.id, input)
      if (!result.ok) {
        setFormError(result.error.message)
        return false
      }
      setFormOpen(false)
      setEditing(null)
      setFormDirty(false)
      reload()
      return true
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
        return
      }
      setDeleteTarget(null)
      setSelectedIds(new Set())
      reload()
    } finally {
      setDeleteBusy(false)
    }
  }

  const columns = useMemo<ListColumn<DailyRecordItem>[]>(
    () => [
      {
        id: "id",
        header: "ID",
        className: "w-56",
        render: (row) => <span className="tnum block truncate text-xs" title={row.id}>{row.id}</span>,
      },
      {
        id: "createdByName",
        header: "上传人员",
        render: (row) => row.createdByName,
      },
      {
        id: "createdAt",
        header: "上传时间",
        className: "whitespace-nowrap",
        render: (row) => formatDateTime(row.createdAt),
      },
      {
        id: "recordDate",
        header: "填写日期",
        className: "tnum whitespace-nowrap",
        render: (row) => row.recordDate,
      },
      {
        id: "summary",
        header: "填写内容",
        className: "max-w-[280px]",
        render: (row) => <span className="line-clamp-2">{row.summary}</span>,
      },
      {
        id: "status",
        header: "状态",
        className: "w-36",
        render: (row) => (
          <div className="flex flex-col items-start gap-1">
            <StatusTag
              status={recordStatusLabel(row.status)}
              tone={statusTone(row.status)}
            />
            {row.status === "returned" && row.returnReason !== null ? (
              <span className="text-xs text-destructive">退回原因：{row.returnReason}</span>
            ) : null}
          </div>
        ),
      },
      {
        id: "actions",
        header: "操作",
        className: "w-44",
        render: (row) => {
          const editable = canEditRecord(row, canUpdateOwn, canUpdateAny)
          const deletable = canDeleteRecord(row, canUpdateOwn, canUpdateAny)
          return (
            <div className="flex flex-wrap items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => openDetail(row)}>
                <Eye className="size-3.5" aria-hidden="true" />
                查看
              </Button>
              {editable ? (
                <Button size="sm" variant="ghost" onClick={() => openEdit(row)}>
                  <Pencil className="size-3.5" aria-hidden="true" />
                  编辑
                </Button>
              ) : null}
              {deletable ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => setDeleteTarget(row)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  删除
                </Button>
              ) : null}
            </div>
          )
        },
      },
    ],
    [canUpdateAny, canUpdateOwn],
  )

  const filters = (
    <div className="space-y-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="record-from">开始日期</Label>
          <Input
            id="record-from"
            type="date"
            value={fromInput}
            className="w-40"
            onChange={(event) => setFromInput(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="record-to">结束日期</Label>
          <Input
            id="record-to"
            type="date"
            value={toInput}
            className="w-40"
            onChange={(event) => setToInput(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="record-status">状态</Label>
          <Select
            value={statusInput}
            onValueChange={(value) => {
              if (value !== null) setStatusInput(value as "all" | DailyRecordStatus)
            }}
          >
            <SelectTrigger id="record-status" className="w-32">
              <SelectValue>{optionLabel(STATUS_FILTER_OPTIONS, statusInput)}</SelectValue>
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
          <Search aria-hidden="true" className="size-3.5" />
          查询
        </Button>
        <Button variant="ghost" onClick={resetFilters}>
          重置
        </Button>
        {canCreate ? (
          <Button className="ml-auto" onClick={openCreate}>
            <Plus aria-hidden="true" className="size-3.5" />
            添加记录
          </Button>
        ) : null}
      </div>
      {filterError !== undefined ? (
        <p role="alert" className="text-xs text-destructive">
          {filterError}
        </p>
      ) : null}
      {actionError !== undefined ? (
        <p role="alert" className="text-xs text-destructive">
          {actionError}
        </p>
      ) : null}
    </div>
  )

  const formFields = formSubType === null ? [] : fieldsFor(formSubType)
  const hazardFieldRequired = formSubType?.fields.some(
    (field) => field.type === "hazard" && field.required,
  ) ?? false
  const submitDisabled = formOpen && hazardFieldRequired && hazardOptions.length === 0
  const hazardSnapshotLabel = editing === null
    ? undefined
    : typeof editing.content.hazardLabel === "string"
      ? editing.content.hazardLabel
      : undefined
  const formGroups = formSubType === null
    ? []
    : [
      { id: "basic", title: "记录信息" },
      { id: "content", title: formSubType.label },
    ]

  const formTail = recordTailCapability(formSubType)
  const showTailUploads = formTail.files || formTail.images || formTail.watermark
  const formUploadFields = recordUploadFields(formSubType)

  const detailSubType = detail === null
    ? undefined
    : findRecordSubType(detail.groupCode, detail.subType)
  const detailTail = recordTailCapability(detailSubType)
  const detailUploadFields = recordUploadFields(detailSubType)

  const deleteTargetSubType = deleteTarget === null
    ? undefined
    : findRecordSubType(deleteTarget.groupCode, deleteTarget.subType)

  const effectiveProjectName =
    projectName
    ?? detail?.projectName
    ?? rows.find((row) => row.projectName !== undefined)?.projectName
    ?? ""

  return (
    <div className="mx-auto max-w-[1200px] space-y-4">
      <WeatherPrompt projectId={projectId} permissions={permissions} api={weatherApi} />
      <div className="flex flex-col gap-4 lg:flex-row">
        <aside className="shrink-0 lg:w-48">
          <ReportNavigation projectId={projectId} onNavigate={navigateTo} />
        </aside>

        <div className="min-w-0 flex-1 space-y-4">
          <div>
            <h2 className="font-heading text-lg font-semibold">每日记录</h2>
            <p className="text-xs text-muted-foreground">
              按分组填写现场记录；保存后进入总监审批，暂存不提交。
            </p>
          </div>

          <GroupTabs activeCode={groupCode} onChange={changeGroup} />

          {activeGroup === undefined || activeSubType === undefined ? (
            <div role="status" className="rounded-xl bg-card p-6 text-sm text-muted-foreground ring-1 ring-foreground/10">
              该分组暂未接入。
            </div>
          ) : (
            <Tabs value={activeSpecialTab?.code ?? activeSubType.code} onValueChange={(value) => {
              if (value !== null) changeTab(value)
            }}>
              <TabsList variant="line" aria-label="子类型" className="h-auto flex-wrap">
                {buildTabEntries(activeGroup).map((entry) => (
                  <TabsTrigger key={`${entry.kind}-${entry.code}`} value={entry.code} className="px-2">
                    {entry.label}
                  </TabsTrigger>
                ))}
                {(activeGroup.pendingSubTypes ?? []).map((item) => (
                  <TabsTrigger
                    key={`pending-${item.label}`}
                    value={`pending-${item.label}`}
                    className="px-2"
                    disabled
                  >
                    {item.label}
                    <span className="text-[11px] font-normal">待接入</span>
                  </TabsTrigger>
                ))}
              </TabsList>
              {activeSpecialTab !== undefined ? (
                <TabsContent value={activeSpecialTab.code} className="space-y-4">
                  <ConstructionPersonnelPanel
                    projectId={projectId}
                    permissions={permissions}
                    api={personnelApi}
                  />
                </TabsContent>
              ) : (
                <TabsContent value={activeSubType.code} className="space-y-4">
                  {filters}

                  <BatchBar
                    selectedIds={selectedIds}
                    actions={[
                      {
                        id: "delete",
                        label: "批量删除",
                        variant: "destructive",
                        visible: canDeleteAny,
                        requireConfirm: true,
                        confirmTitle: "删除所选记录",
                        confirmDescription: "确认删除所选记录？只有暂存的记录可以删除，批量中任一条不允许时整批都不会删除。",
                        onAction: (ids) => {
                          void deleteRecords([...ids])
                        },
                      },
                    ]}
                  />

                  <ListPage
                    loadState={loadState}
                    columns={columns}
                    rows={rows}
                    pagination={{ total, page, pageSize, onPageChange: setPage }}
                    selectable={canDeleteAny}
                    selectedIds={selectedIds}
                    onSelectedIdsChange={setSelectedIds}
                    errorDescription={loadError}
                    onRetry={reload}
                    emptyTitle={`还没有${activeSubType.label}记录`}
                    emptyDescription="当前分组与筛选条件下没有记录，可以调整查询时间后重试。"
                  />
                </TabsContent>
              )}
            </Tabs>
          )}
        </div>
      </div>

      <FormDialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open)
          if (!open) {
            setEditing(null)
            setFormDirty(false)
            setFormError(undefined)
            setContactFormDrafts(createEmptyNoticeContactFormDrafts())
            setTailDraft(createEmptyRecordTailDraft())
            setFormUploadDraft({})
          }
        }}
        title={editing === null ? "添加记录" : "编辑记录"}
        description={formSubType === null ? undefined : `${formSubType.label} · ${recordGroupLabel(groupCode)}`}
        hideDraftAction={
          editing !== null
          && (editing.status === "submitted" || editing.status === "returned")
        }
        disableSubmit={submitDisabled}
        groups={formGroups}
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
        onDraft={() => {
          void submitForm("draft")
        }}
        onSave={() => submitForm("submit")}
        renderField={(dialogField, context) => {
          const definition = dialogField.id === "recordDate"
            ? RECORD_DATE_DEF
            : formSubType?.fields.find((field) => field.id === dialogField.id)
          if (definition === undefined) return undefined
          return (
            <RecordFieldControl
              field={definition}
              inputId={context.fieldId}
              value={formValues[definition.id] ?? ""}
              readOnly={context.readOnly}
              invalid={context.invalid}
              onChange={(value) => {
                setFormValues((previous) => ({ ...previous, [definition.id]: value }))
                setFormDirty(true)
              }}
              tableRows={definition.type === "table" ? arrayRows[definition.id] ?? [] : undefined}
              onTableChange={definition.type === "table"
                ? (next) => {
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
            draft={formUploadDraft}
            onChange={(next) => {
              setFormUploadDraft(next)
              setFormDirty(true)
            }}
            disabled={formBusy}
            api={formUploadApi}
          />
        ) : null}
        {formSubType !== null && formTail.noticeForm ? (
          <NoticeContactFormSection
            drafts={contactFormDrafts}
            onChange={(next) => {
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
        {formSubType !== null && showTailUploads ? (
          <RecordTailUploadsSection
            draft={tailDraft}
            onChange={(next) => {
              setTailDraft(next)
              setFormDirty(true)
            }}
            disabled={formBusy}
            api={tailAttachmentApi}
            capability={formTail}
          />
        ) : null}
        {formError !== undefined ? (
          <p role="alert" className="text-xs text-destructive">
            {formError}
          </p>
        ) : null}
      </FormDialog>

      <FormDialog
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
        onDraft={() => undefined}
        onSave={() => undefined}
      >
        {detailSubType !== undefined && detail !== null ? (
          <RecordContentView
            subType={detailSubType}
            content={detail.content}
            recordDate={detail.recordDate}
          />
        ) : null}
        {detail !== null && detailUploadFields.length > 0 ? (
          <RecordFormUploadsView
            fields={detailUploadFields}
            formUploads={detail.formUploads}
            api={formUploadApi}
          />
        ) : null}
        {detail !== null ? (
          <NoticeContactFormsView
            contactForm={detail.contactForm}
            notice={detail.notice}
            projectName={effectiveProjectName}
            imageApi={noticeImageApi}
          />
        ) : null}
        {detail !== null ? (
          <RecordTailUploadsView
            files={detail.files}
            images={detail.images}
            watermark={detail.watermark}
            api={tailAttachmentApi}
            capability={detailTail}
          />
        ) : null}
        {detail?.status === "returned" && detail.returnReason !== null ? (
          <p role="alert" className="rounded-lg bg-tone-rose-bg px-3 py-2 text-xs text-tone-rose-fg">
            退回原因：{detail.returnReason}
          </p>
        ) : null}
      </FormDialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>删除记录</DialogTitle>
            <DialogDescription>
              确认删除「{deleteTargetSubType?.label ?? "所选记录"}」？
              删除后不可恢复，只有暂存的记录可以删除。
            </DialogDescription>
          </DialogHeader>
          {actionError !== undefined ? (
            <p role="alert" className="text-xs text-destructive">
              {actionError}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={deleteBusy}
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