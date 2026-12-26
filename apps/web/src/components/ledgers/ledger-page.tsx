import { FilterActions } from "@/components/list/filter-actions"
import { ActionMenu } from "@/components/business/action-menu"
import { FilterSelect } from "@/components/list/filter-select"
import { Loader, SearchField, Section, Segmented, Notice, Toolbar } from "@lanyun/ui"
import { ChangeButtons, LedgerChangeDialog, SourceDetails, type ChangeTarget } from "./ledger-changes"
import { PaymentChanges } from "../daily-records/payment-changes"
import { PERMISSION } from "@/app/permission-codes"
import { FilterSummary } from "@/components/list/filter-summary"
import { DateRangeFilter, dateRangeLabel } from "@/components/list/date-range-filter"
import "@/components/daily-records/record-layout.css"
import "./ledger-page.css"

import { ArchivePreview, FilePreview, canPreviewFile } from "@/components/archive/archive-preview"
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import {
  BookMarked,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileText,
  FolderOpen,
  RotateCcw,
  Upload,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ArchiveUploadDialog } from "@/components/archive/archive-upload-dialog"
import { archiveDisplayName, defaultArchiveApi } from "@/components/archive/archive-api"
import { formatArchiveDateTime } from "@/components/archive/archive-page"
import type { ArchiveApi, ArchiveFileItem, ArchiveFolderNode } from "@/components/archive/types"
import { StatusTag } from "@/components/business/status-tag"
import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import {
  RECORD_STATUS_META,
  findRecordSubType,
  recordStatusLabel,
  type RecordSubTypeDef,
  type RecordTableColumnDef,
  type RecordTableFieldDef,
} from "@/components/daily-records/catalog"
import { RecordContentView, displayFieldValue } from "@/components/daily-records/record-content-view"

import { buildLedgerCsv, buildLedgerTableCsv, ledgerCsvFileName, saveCsvFile } from "./ledger-csv"
import { LedgerPhotos } from "./ledger-photos"
import { LedgerFileLinks } from "./ledger-file-links"
import { defaultLedgersApi } from "./ledgers-api"
import { isLedgerTableList } from "./types"
import type {
  LedgerCard,
  LedgerRecordItem,
  LedgersApi,
} from "./types"

const EXPORT_PAGE_SIZE = 200
const PAGE_SIZE = 20
const ARCHIVE_VIEW_PERMISSION = "project.archive.view"
const ARCHIVE_UPLOAD_PERMISSION = "project.archive.upload"

const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "submitted", label: RECORD_STATUS_META.submitted.label },
  { value: "approved", label: RECORD_STATUS_META.approved.label },
  { value: "returned", label: RECORD_STATUS_META.returned.label },
] as const

// 屏幕优先显示对象、检查结论及处置情况。未列入的字段仍按表单原序展示。
const recordPriority: Record<string, string[]> = {
  construction: ["constructionPart", "safetyPart", "weatherOk", "workName", "progressDescription", "safetyManagerPresent", "impactReason"],
  inspection: ["inspectionPart", "part", "workName", "issues", "problemHandle", "rectification", "rectificationRequirements"],
  side_station: ["keyPartProcess", "onsiteSupervisionName", "sidePart", "part", "issues", "issuesHandlingSituations", "rectification"],
  material_inspection: ["name", "usagePart", "entryApproved", "meetsDesign", "quantity", "unit"],
  sampling: ["sampleName", "testItem", "samplingPart", "testPart", "meetsDesign", "result", "reportDueDate"],
  review: ["planName", "applicantUnit", "unit", "conclusion", "reviewer", "approver"],
  acceptance: ["workName", "equipmentName", "part", "usagePart", "result", "acceptanceResult", "conclusion", "issues", "existingProblem", "rejectReason"],
  check: ["topic", "reason", "content", "problems", "issues", "handling", "replyDate"],
  meeting: ["topic", "meetingName", "session", "meetingAt", "location"],
  payment_claim: ["requestUnit", "claimUnit", "periodNo", "actualPaidAmount", "payableAmount", "approvedAmount", "claimAmount", "approvedDays", "claimDays", "reason", "amount"],
  document: ["subject", "visaParty", "department", "recipient", "replyStatus", "content", "confirmedPrice"],
  other: ["projectName", "unit", "content", "effectiveness", "issuesHandling"],
}

const tablePriority: Record<string, string[]> = {
  notices: ["事由", "复查结论", "发文对象", "签发日期", "监理复查人", "通知单及回复单", "抄送单位", "序号"],
  reminder_events: ["不合格项", "处理是否通过", "整改日期", "监理复查结论", "监理复查人", "检查日期", "不合格项类型", "序号"],
  personnel: ["姓名", "岗位名称", "有效期至", "证书名称", "所属单位", "离场时间", "累计在场时间（天）", "电话号码", "证书编号", "报审时间", "序号"],
}

function prioritize<T>(columns: readonly T[], priority: string[], key: (column: T) => string) {
  const rank = new Map(priority.map((name, index) => [name, index]))
  return [...columns].sort((a, b) => (rank.get(key(a)) ?? priority.length) - (rank.get(key(b)) ?? priority.length))
}

const SOURCE_LABEL: Readonly<Record<string, string>> = {
  records: "记录汇总",
  files: "文件归档",
  pending: "汇总待接入",
  notices: "通知单汇总",
  personnel: "人员名册",
  reminder_events: "事件提醒",
}

/** F-66 不合格项台账：立达标题行在台账名后加「（事件提醒）」，第二行为「项目名称」。 */
const REMINDER_EVENTS_TITLE_SUFFIX = "（事件提醒）"
const REMINDER_EVENTS_PROJECT_LABEL = "项目名称"

/** F-62 表格型台账的一行：序号与列值都由后端按立达表头给出。 */
interface LedgerTableRow {
  readonly id: string
  readonly cells: readonly string[]
  readonly changeId?: string | null
}

interface AppliedFilters {
  readonly from: string
  readonly to: string
  readonly status: "all" | "submitted" | "approved" | "returned"
}

const DEFAULT_FILTERS: AppliedFilters = { from: "", to: "", status: "approved" }

interface LedgerDisplayColumn {
  readonly id: string
  readonly header: string
  readonly value: (row: LedgerRecordItem) => string
  readonly status?: boolean
  readonly numeric?: boolean
}

function tableColumnValue(column: RecordTableColumnDef, raw: unknown): string {
  if (column.type === "boolean") return raw === true ? "是" : raw === false ? "否" : "—"
  if (typeof raw === "string") return raw.length > 0 ? raw : "—"
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw)
  return "—"
}

/** 表格类字段折叠成一列文字：每行「列名：值」用「；」连接，行间换行。 */
export function foldTableField(field: RecordTableFieldDef, raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) return "—"
  return raw
    .map((item) => {
      const row =
        typeof item === "object" && item !== null
          ? (item as Readonly<Record<string, unknown>>)
          : {}
      return field.columns
        .map((column) => `${column.label}：${tableColumnValue(column, row[column.id])}`)
        .join("；")
    })
    .join("\n")
}

/** 按表单原序生成导出和详情共用的列。列表在渲染时单独调整顺序。 */
export function buildLedgerDisplayColumns(
  subType: RecordSubTypeDef,
  subTypeLabels: Readonly<Record<string, string>>,
  multipleSubTypes: boolean,
): LedgerDisplayColumn[] {
  const columns: LedgerDisplayColumn[] = [
    {
      id: "recordDate",
      header: "记录日期",
      numeric: true,
      value: (row) => row.recordDate,
    },
  ]
  if (multipleSubTypes) {
    columns.push({
      id: "subType",
      header: "子类型",
      value: (row) => subTypeLabels[row.subType] ?? row.subType,
    })
  }
  for (const field of subType.fields) {
    columns.push({
      id: `field:${field.id}`,
      header: field.label,
      numeric: ["integer", "decimal", "percent", "date", "datetime"].includes(field.type),
      value: (row) => {
        const raw = row.content[field.id]
        if (field.id === "contractFileId") return raw ? row.contractName ?? "合同不可用" : "未关联合同"
        if (field.type === "table") return foldTableField(field, raw)
        const value = field.type === "hazard" ? row.content.hazardLabel ?? "—" : raw
        return displayFieldValue(field, value)
      },
    })
  }
  columns.push(
    { id: "createdByName", header: "填写人", value: (row) => row.createdByName },
    {
      id: "status",
      header: "状态",
      status: true,
      value: (row) => recordStatusLabel(row.status),
    },
    {
      id: "decidedAt",
      header: "审批时间",
      numeric: true,
      value: (row) => (row.decidedAt === null ? "—" : formatArchiveDateTime(row.decidedAt)),
    },
  )
  return columns
}

function publicationLabel(publication: ArchiveFileItem["publication"]): string {
  if (publication === "specific") return "特定"
  return publication === "public" ? "公开" : "内部"
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.rel = "noopener"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export interface LedgerPageProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: LedgersApi
  readonly archiveApi?: ArchiveApi
}

export function LedgerPage({
  projectId,
  permissions,
  api = defaultLedgersApi,
  archiveApi = defaultArchiveApi,
}: LedgerPageProps) {
  const [cards, setCards] = useState<readonly LedgerCard[]>([])
  const [cardsState, setCardsState] = useState<"loading" | "ready" | "error">("loading")
  const [cardsError, setCardsError] = useState<string | undefined>()
  const [cardsToken, setCardsToken] = useState(0)
  const [sourceFilter, setSourceFilter] = useState("all")
  const [keyword, setKeyword] = useState("")
  const detailTitle = useRef<HTMLHeadingElement>(null)
  const lastCard = useRef<string | null>(null)
  const [activeCode, setActiveCode] = useState<string | null>(() => {
    const code = new URLSearchParams(window.location.search).get("code")
    return code && ["quality_notice", "safety_notice", "contractor_personnel", "equipment"].includes(code) ? code : null
  })

  const [pickedSubType, setActiveSubType] = useState("")
  const [fromInput, setFromInput] = useState("")
  const [toInput, setToInput] = useState("")
  const [statusInput, setStatusInput] = useState<AppliedFilters["status"]>(DEFAULT_FILTERS.status)
  const [applied, setApplied] = useState<AppliedFilters>(DEFAULT_FILTERS)
  const [page, setPage] = useState(1)
  const [records, setRecords] = useState<readonly LedgerRecordItem[]>([])
  const [recordsTotal, setRecordsTotal] = useState(0)
  const [recordsState, setRecordsState] = useState<"loading" | "ready" | "error">("loading")
  const [recordsToken, setRecordsToken] = useState(0)
  const pendingRows = useRef(new Map<string, string | null>())
  const refreshPendingRows = useRef<(() => Promise<void>) | undefined>(undefined)
  const [changeTarget, setChangeTarget] = useState<ChangeTarget>()
  const [changeIds, setChangeIds] = useState<readonly (string | null)[]>([])
  const [tableColumns, setTableColumns] = useState<readonly string[]>([])
  const [tableRows, setTableRows] = useState<readonly (readonly string[])[]>([])
  const [recordsProjectName, setRecordsProjectName] = useState("")

  const [previewId, setPreviewId] = useState<string | null>(null)
  const [files, setFiles] = useState<readonly ArchiveFileItem[]>([])
  const [filesTotal, setFilesTotal] = useState(0)
  const [filesState, setFilesState] = useState<"loading" | "ready" | "error">("loading")
  const [filePage, setFilePage] = useState(1)
  const [filesToken, setFilesToken] = useState(0)

  const [uploadOpen, setUploadOpen] = useState(false)
  const [archiveFolders, setArchiveFolders] = useState<readonly ArchiveFolderNode[]>([])
  const [selectedRecord, setSelectedRecord] = useState<LedgerRecordItem | null>(
    null,
  )
  const [exportBusy, setExportBusy] = useState(false)
  const [actionError, setActionError] = useState<string | undefined>()
  const [generated, setGenerated] = useState<{ id: string; fileName: string; code: string }>()
  const [actionNotice, setActionNotice] = useState<string | undefined>()

  const canViewFiles = permissions.has(ARCHIVE_VIEW_PERMISSION)
  const canUpload = permissions.has(ARCHIVE_UPLOAD_PERMISSION)

  useEffect(() => {
    const controller = new AbortController()
    setCardsState("loading")
    void (async () => {
      const result = await api.list(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setCards(result.data.items)
        setCardsError(undefined)
        setCardsState("ready")
      } else {
        setCardsError(result.error.message)
        setCardsState("error")
      }
    })()
    return () => controller.abort()
  }, [api, projectId, cardsToken])

  useEffect(() => {
    if (!canUpload) return
    const controller = new AbortController()
    void (async () => {
      const result = await archiveApi.listFolders(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) setArchiveFolders(result.data.folders)
    })()
    return () => controller.abort()
  }, [archiveApi, canUpload, projectId])

  const activeCard = useMemo(
    () => cards.find((card) => card.code === activeCode) ?? null,
    [cards, activeCode],
  )

  useEffect(() => {
    if (cardsState !== "ready" || activeCode === null || activeCard !== null) return
    setActiveCode(null)
  }, [activeCard, activeCode, cardsState])

  // 从首页直达台账时，与点击台账卡片一样默认选择首个子类型。
  const activeSubType = pickedSubType || activeCard?.subTypes[0]?.code || ""
  const activeSubTypeDef = useMemo(() => {
    if (activeCard === null || activeCard.source !== "records" || activeCard.groupCode === undefined) {
      return undefined
    }
    if (activeSubType.length === 0) return undefined
    return findRecordSubType(activeCard.groupCode, activeSubType)
  }, [activeCard, activeSubType])

  useEffect(() => {
    if (activeCard === null) return
    const structured = activeCard.source === "notices" || activeCard.source === "personnel" || activeCard.source === "reminder_events"
    if (!structured && activeCard.source !== "records") return
    if (!structured && activeSubType.length === 0) return
    const controller = new AbortController()
    setRecordsState("loading")
    let loading = false
    const loadRecords = async () => {
      if (loading) return
      loading = true
      const result = await api.listRecords({
        projectId,
        code: activeCard.code,
        ...(structured ? {} : { subType: activeSubType }),
        from: applied.from,
        to: applied.to,
        ...(structured || applied.status === "all" ? {} : { status: applied.status }),
        page,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      loading = false
      if (controller.signal.aborted) return
      if (result.ok) {
        if (isLedgerTableList(result.data)) {
          setChangeIds(result.data.changeIds ?? [])
          setTableColumns(result.data.columns)
          setTableRows(result.data.rows)
          setRecordsProjectName(result.data.projectName)
          setRecords([])
        } else {
          const items = result.data.items
          let changed = false
          for (const [id, decidedAt] of pendingRows.current) {
            if (items.find(item => item.id === id)?.decidedAt !== decidedAt) {
              pendingRows.current.delete(id)
              changed = true
            }
          }
          if (changed) setFilesToken(value => value + 1)
          setRecords(items)
          setTableColumns([])
          setTableRows([])
        }
        if (page > 1 && (page - 1) * PAGE_SIZE >= result.data.total) {
          setPage(Math.max(1, Math.ceil(result.data.total / PAGE_SIZE)))
        }
        setRecordsTotal(result.data.total)
        setRecordsState("ready")
      } else {
        setActionError(result.error.message)
        setRecordsState("error")
      }
    }
    refreshPendingRows.current = loadRecords
    void loadRecords()
    return () => {
      refreshPendingRows.current = undefined
      controller.abort()
    }
  }, [activeCard, activeSubType, api, applied, page, projectId, recordsToken])

  useEffect(() => {
    pendingRows.current.clear()
  }, [projectId, activeCode, activeSubType, applied, page])

  useEffect(() => {
    if (activeCard === null || !canViewFiles) return
    const controller = new AbortController()
    setPreviewId(null)
    setFilesState("loading")
    void (async () => {
      const result = await archiveApi.listFiles({
        projectId,
        folder: activeCard.folderCode,
        page: filePage,
        pageSize: PAGE_SIZE,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (result.ok) {
        setFiles(result.data.items.map(file => ({ ...file, fileName: archiveDisplayName(file.fileName) })))
        setFilesTotal(result.data.total)
        setFilesState("ready")
      } else {
        setFilesState("error")
      }
    })()
    return () => controller.abort()
  }, [activeCard, archiveApi, canViewFiles, filePage, filesToken, projectId])

  useEffect(() => {
    if (activeCode !== null) {
      if (!detailTitle.current || lastCard.current === activeCode) return
      lastCard.current = activeCode
      detailTitle.current?.focus({ preventScroll: true })
      const main = detailTitle.current?.closest("main")
      if (main) main.scrollTop = 0
      if (document.scrollingElement) document.scrollingElement.scrollTop = 0
    } else if (lastCard.current !== null) {
      document.getElementById(`ledger-card-${lastCard.current}`)?.focus()
      lastCard.current = null
    }
  }, [activeCode, cardsState])

  const openCard = (code: string) => {
    const card = cards.find((item) => item.code === code)
    if (card === undefined) return
    setActiveCode(card.code)
    setActiveSubType(card.subTypes[0]?.code ?? "")
    setFromInput("")
    setToInput("")
    setStatusInput(DEFAULT_FILTERS.status)
    setApplied(DEFAULT_FILTERS)
    setPage(1)
    setFilePage(1)
    setSelectedRecord(null)
    setTableColumns([])
    setTableRows([])
    setRecordsProjectName("")
    setActionError(undefined)
    setActionNotice(undefined)
  }

  const closeCard = () => {
    const url = new URL(window.location.href)
    if (url.searchParams.has("code")) {
      url.searchParams.delete("code")
      window.history.replaceState(window.history.state, "", url)
    }
    setChangeTarget(undefined)
    setActiveCode(null)
    setSelectedRecord(null)
    setActionError(undefined)
    setActionNotice(undefined)
  }

  const handleQuery = (event: FormEvent) => {
    event.preventDefault()
    if (fromInput && toInput && fromInput > toInput) {
      setActionError("开始日期不能晚于结束日期")
      return
    }
    setActionError(undefined)
    setApplied({ from: fromInput, to: toInput, status: statusInput })
    setPage(1)
  }

  const handleReset = () => {
    setFromInput("")
    setToInput("")
    setStatusInput(DEFAULT_FILTERS.status)
    setApplied(DEFAULT_FILTERS)
    setPage(1)
  }

  const displayColumns = useMemo(() => {
    if (activeCard === null || activeCard.source !== "records" || activeSubTypeDef === undefined) {
      return []
    }
    const labels: Record<string, string> = {}
    for (const item of activeCard.subTypes) labels[item.code] = item.label
    return buildLedgerDisplayColumns(activeSubTypeDef, labels, activeCard.subTypes.length > 1)
  }, [activeCard, activeSubTypeDef])

  const isWeather = activeCard?.code === "weather"
  const dailySource = (activeCard?.source === "records" && !isWeather) || activeCard?.source === "reminder_events"
  const canApply = permissions.has(PERMISSION.projectLedgerView) && permissions.has(PERMISSION.projectRecordView)
    && permissions.has("project.record.update_own") && (dailySource || canViewFiles)

  // 总监可能在另一台设备审批。只在明细可见时检查版本，未变化时保留当前表格和滚动位置。
  useEffect(() => {
    if (!activeCard || cardsState !== "ready") return
    const controller = new AbortController()
    let checking = false
    const checkLedger = async () => {
      if (document.visibilityState !== "visible") return
      // 已提交申请的原页直接核对审批时间和作废结果，不等待全部台账的汇总响应。
      if (pendingRows.current.size > 0) await refreshPendingRows.current?.()
      if (checking || controller.signal.aborted) return
      checking = true
      const result = await api.list(projectId, controller.signal)
      checking = false
      if (controller.signal.aborted || !result.ok) return
      const latest = result.data.items.find(item => item.code === activeCard.code)
      if (latest && (latest.latestUpdatedAt !== activeCard.latestUpdatedAt
        || latest.fileCount !== activeCard.fileCount || latest.recordCount !== activeCard.recordCount)) {
        setCards(result.data.items)
      }
    }
    const timer = window.setInterval(checkLedger, 5000)
    document.addEventListener("visibilitychange", checkLedger)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", checkLedger)
    }
  }, [activeCard, api, cardsState, projectId])

  const structuredRows = useMemo<LedgerTableRow[]>(
    () => tableRows.map((cells, index) => ({ id: `row-${index}`, cells, changeId: changeIds[index] ?? null })),
    [tableRows, changeIds],
  )

  const structuredColumns = useMemo<ListColumn<LedgerTableRow>[]>(() => {
    // 保持原始列下标取值，调换显示位置不改变导出及申请变更的行对应关系。
    const columns = tableColumns.map<ListColumn<LedgerTableRow>>((header, index) => ({
      id: `col-${index}`,
      header,
      className: /日期|时间|有效期至|序号/u.test(header) ? "ly-num ly-r text-right" : undefined,
      render: (row) => (
        <span
          className={header === "通知单及回复单" ? "line-clamp-2 text-muted-foreground" : "line-clamp-2"}
          title={row.cells[index] ?? undefined}
        >
          {row.cells[index] ?? ""}
        </span>
      ),
    })).filter(column => column.header !== "通知单编号")
    return prioritize(columns, tablePriority[activeCard?.source ?? ""] ?? [], column => column.header)
  }, [tableColumns, activeCard?.source])

  const detailPanel = useRef<HTMLElement>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)

  useEffect(() => {
    const table = detailPanel.current?.querySelector<HTMLElement>(".ledger-records .cspms-data")
    if (!table) {
      setCanScrollLeft(false)
      setCanScrollRight(false)
      return
    }
    const update = () => {
      setCanScrollLeft(table.scrollLeft > 1)
      setCanScrollRight(table.scrollLeft + table.clientWidth < table.scrollWidth - 1)
    }
    update()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update)
    observer?.observe(table)
    table.addEventListener("scroll", update)
    return () => {
      observer?.disconnect()
      table.removeEventListener("scroll", update)
    }
  }, [activeCard, activeSubType, recordsState, records, tableRows, canApply])

  const scrollColumns = (direction: number) => {
    const table = detailPanel.current?.querySelector<HTMLElement>(".ledger-records .cspms-data")
    if (!table) return
    const actions = table.querySelector<HTMLElement>(".ly-list__row > .sticky")
    const first = table.querySelector<HTMLElement>('[role="columnheader"]')
    const pinned = first && getComputedStyle(first).position === "sticky" ? first.offsetWidth : 0
    const distance = table.clientWidth - (actions?.offsetWidth ?? 0) - pinned
    table.scrollBy({ left: direction * distance })
  }

  const filtersChanged =
    fromInput !== applied.from || toInput !== applied.to || statusInput !== applied.status
  const exportDisabled =
    filtersChanged
    || activeCard === null
    || activeCard.source === "files"
    || activeCard.source === "pending"
    || exportBusy

  const collectAllRecords = async (): Promise<
    { readonly ok: true; readonly items: readonly LedgerRecordItem[] } |
    { readonly ok: false; readonly message: string }
  > => {
    if (activeCard === null) return { ok: false, message: "请先选择台账" }
    const items: LedgerRecordItem[] = []
    const seen = new Set<string>()
    let currentPage = 1
    let total = 0
    do {
      const result = await api.listRecords({
        projectId,
        code: activeCard.code,
        subType: activeSubType,
        from: applied.from,
        to: applied.to,
        ...(applied.status === "all" ? {} : { status: applied.status }),
        page: currentPage,
        pageSize: EXPORT_PAGE_SIZE,
      })
      if (!result.ok) return { ok: false, message: result.error.message }
      if (isLedgerTableList(result.data)) {
        return { ok: false, message: "台账数据格式不正确" }
      }
      if (currentPage === 1) total = result.data.total
      if (result.data.total !== total || result.data.items.length !== Math.min(EXPORT_PAGE_SIZE, total - items.length)) {
        return { ok: false, message: "明细已变化，请重新查询后导出" }
      }
      for (const item of result.data.items) {
        if (seen.has(item.id)) return { ok: false, message: "明细已变化，请重新查询后导出" }
        seen.add(item.id)
      }
      items.push(...result.data.items)
      currentPage += 1
    } while (items.length < total)
    return { ok: true, items }
  }

  const collectTableRows = async (): Promise<
    {
      readonly ok: true
      readonly rows: readonly (readonly string[])[]
      readonly projectName: string
    } |
    { readonly ok: false; readonly message: string }
  > => {
    if (activeCard === null) return { ok: false, message: "请先选择台账" }
    const rows: (readonly string[])[] = []
    let projectName = recordsProjectName
    let currentPage = 1
    let total = 0
    do {
      const result = await api.listRecords({
        projectId,
        code: activeCard.code,
        from: applied.from,
        to: applied.to,
        page: currentPage,
        pageSize: EXPORT_PAGE_SIZE,
      })
      if (!result.ok) return { ok: false, message: result.error.message }
      if (!isLedgerTableList(result.data)) {
        return { ok: false, message: "台账数据格式不正确" }
      }
      if (currentPage === 1) total = result.data.total
      if (result.data.total !== total || result.data.rows.length !== Math.min(EXPORT_PAGE_SIZE, total - rows.length)) {
        return { ok: false, message: "明细已变化，请重新查询后导出" }
      }
      projectName = result.data.projectName
      rows.push(...result.data.rows)
      currentPage += 1
    } while (rows.length < total)
    return { ok: true, rows, projectName }
  }

  const canArchive = canViewFiles && canUpload && permissions.has("project.record.view") && !!api.archive
  const archiveApproved = isWeather || activeCard?.source !== "records" || applied.status === "approved"

  const handleTemplateDownload = async () => {
    if (!api.downloadTemplate || !activeCard || exportBusy) return
    setExportBusy(true)
    setActionError(undefined)
    setActionNotice(undefined)
    try {
      const result = await api.downloadTemplate(projectId, activeCard.code)
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      saveBlob(result.data, `${activeCard.name.replaceAll("/", "、")}（空白模板）.xlsx`)
    } catch {
      setActionError("空白模板下载失败，请检查网络后重试")
    } finally {
      setExportBusy(false)
    }
  }

  const handleArchive = async () => {
    if (!api.archive || !activeCard || !archiveApproved || !canArchive || exportBusy) return
    setExportBusy(true)
    setActionError(undefined)
    setActionNotice(undefined)
    try {
      const result = await api.archive(projectId, activeCard.code, {
        ...(activeCard.source === "records" ? { subType: activeSubType } : {}),
        ...(applied.from ? { from: applied.from } : {}),
        ...(applied.to ? { to: applied.to } : {}),
      })
      if (!result.ok) {
        setActionError(result.error.message)
        return
      }
      const fileName = archiveDisplayName(result.data.fileName)
      setGenerated({ id: result.data.id, fileName, code: activeCard.code })
      setActionNotice(result.data.reused
        ? `内容未变化，已使用上次归档的 ${fileName}。`
        : `已将 ${result.data.total} 条明细归档为 ${fileName}。`)
      setFilePage(1)
      setFilesToken((value) => value + 1)
      setCardsToken((value) => value + 1)
      const downloaded = await archiveApi.download(projectId, result.data.id)
      if (!downloaded.ok) {
        setActionError("文件已归档，下载失败。可在下方的台账文件中重新下载。")
        return
      }
      saveBlob(downloaded.blob, fileName)
    } finally {
      setExportBusy(false)
    }
  }

  const handleExport = async () => {
    if (activeCard === null || exportBusy) return
    setExportBusy(true)
    setActionError(undefined)
    setActionNotice(undefined)
    try {
      const collected =
        activeCard.source === "records" ? await collectAllRecords() : await collectTableRows()
      if (!collected.ok) {
        setActionError(collected.message)
        return
      }
      const csv =
        activeCard.source === "records" && "items" in collected
          ? buildLedgerCsv(
              displayColumns.map((column) => column.header),
              collected.items.map((row) => displayColumns.map((column) => column.value(row))),
            )
          : buildLedgerTableCsv(
              activeCard.source === "reminder_events"
                ? `${activeCard.name}${REMINDER_EVENTS_TITLE_SUFFIX}`
                : activeCard.name,
              "projectName" in collected ? collected.projectName : "",
              tableColumns,
              "rows" in collected ? collected.rows : [],
              activeCard.source === "reminder_events"
                ? REMINDER_EVENTS_PROJECT_LABEL
                : "工程名称",
            )
      saveCsvFile(csv, ledgerCsvFileName(activeCard.name))
      const recorded = await api.recordExport(projectId, activeCard.code)
      if (!recorded.ok) {
        setActionError(recorded.error.message)
        return
      }
      const downloadCount = recorded.data.downloadCount
      setCards((current) =>
        current.map((card) => (card.code === activeCard.code ? { ...card, downloadCount } : card)),
      )
      const exportedRows = "items" in collected ? collected.items.length : collected.rows.length
      setActionNotice(`已导出 ${exportedRows} 条，下载量已记为该台账当前值 ${downloadCount}。`)
    } finally {
      setExportBusy(false)
    }
  }

  const handleDownload = async (file: ArchiveFileItem) => {
    setActionError(undefined)
    const result = await archiveApi.download(projectId, file.id)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    saveBlob(result.blob, `${file.fileName}.${file.extension}`)
    setFilesToken((value) => value + 1)
    setCardsToken((value) => value + 1)
  }


  if (activeCard === null) {
    const cardsLoadState: ListLoadState =
      cardsState === "loading"
        ? "loading"
        : cardsState === "error"
          ? "error"
          : cards.length === 0
            ? "empty"
            : "ready"
    const search = keyword.trim().toLowerCase()
    const sources = Array.from(new Set(cards.map(card => card.source)))
    const matches = cards.filter((card) =>
      (sourceFilter === "all" || card.source === sourceFilter) &&
      (card.name.toLowerCase().includes(search)
        || card.subTypes.some((subType) => subType.label.toLowerCase().includes(search))),
    )
    return (
      <div className="cspms-page flex w-full flex-col gap-4">
        <LedgerFileLinks permissions={permissions} key={projectId} projectId={projectId} archiveApi={archiveApi} save={saveBlob} />
        <Toolbar
          className="page-toolbar"
          lead={
            <div>
              <h2 className="sr-only">台账查询</h2>
              {cardsLoadState === "ready" && (
                <p role="status" className="ly-footnote text-muted-foreground">
                  {search || sourceFilter !== "all" ? `找到 ${matches.length} 项，共 ${cards.length} 项台账` : `共 ${cards.length} 项台账`}
                </p>
              )}
            </div>
          }
        >
          <FilterSelect
            aria-label="台账来源"
            value={sourceFilter}
            onValueChange={setSourceFilter}
            options={[
              { value: "all", label: "全部来源" },
              ...sources.map(source => ({ value: source, label: SOURCE_LABEL[source] ?? source })),
            ]}
          />
          <SearchField
            aria-label="搜索台账"
            placeholder="搜索台账名称或子类型"
            className="w-full sm:w-80"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </Toolbar>

        {cardsError !== undefined ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
            台账加载失败：{cardsError}
          </p>
        ) : null}

        {cardsLoadState === "loading" ? (
          <div className="grid min-h-52 place-items-center">
            <Loader label="台账加载中…" />
          </div>
        ) : null}
        {cardsLoadState === "error" ? (
          <div role="alert" className="rounded-xl bg-card p-6 ly-body ring-1 ring-foreground/10">
            <p className="font-medium">台账加载失败</p>
            <Button
              className="mt-3"
              size="sm"
              variant="outline"
              onClick={() => setCardsToken((value) => value + 1)}
            >
              <RotateCcw aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : null}
        {cardsLoadState === "empty" ? (
          <p className="rounded-xl bg-card p-6 ly-body text-muted-foreground ring-1 ring-foreground/10">
            暂无台账
          </p>
        ) : null}

        {cardsLoadState === "ready" && matches.length === 0 && (
          <div className="flex flex-col items-center gap-3 py-12 ly-body">
            <p>未找到匹配的台账</p>
            <Button variant="outline" onClick={() => {
              setKeyword("")
              setSourceFilter("all")
            }}>清空筛选</Button>
          </div>
        )}
        {cardsLoadState === "ready" && matches.length > 0 ? (
          <div className="ledger-directory" aria-label="台账卡片">
            <div className="ledger-entry ledger-labels ly-footnote text-muted-foreground" aria-hidden="true">
              <span>台账名称</span>
              <span>记录数（不含草稿）</span>
              <span>可见文件</span>
              <span>最近更新</span>
              <span>数据来源</span>
              <span>下载量</span>
            </div>
            {matches.map((card) => (
              <button
                id={`ledger-card-${card.code}`}
                key={card.code}
                type="button"
                className="ledger-entry hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => openCard(card.code)}
              >
                <span className="flex items-center gap-3 font-semibold">
                  <BookMarked aria-hidden="true" className="size-4 shrink-0 text-primary" />
                  {card.name}
                </span>
                <span>
                  <span className="ledger-caption">纳入记录：</span>
                  {card.source === "files" ? "—" : card.approvedCount === undefined ? (
                    <>{card.recordCount} 条</>
                  ) : (
                    <span title={`已通过 ${card.approvedCount} 条，共 ${card.recordCount} 条非草稿`}>
                      {card.recordCount} 条<span className="text-muted-foreground"> · 已通过 {card.approvedCount} 条</span>
                    </span>
                  )}
                </span>
                <span><span className="sr-only"> · </span><span className="ledger-caption">可见文件：</span>{card.fileCount} 个</span>
                <span className="text-muted-foreground">
                  <span className="ledger-caption">最近更新：</span>
                  {card.latestUpdatedAt === null ? "暂无" : formatArchiveDateTime(card.latestUpdatedAt)}
                </span>
                <span className="text-muted-foreground">{SOURCE_LABEL[card.source] ?? card.source}</span>
                <span><span className="ledger-caption">下载量：</span>{card.downloadCount}</span>
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              </button>
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  const recordsLoadState: ListLoadState =
    recordsState === "loading"
      ? "loading"
      : recordsState === "error"
        ? "error"
        : (activeCard.source === "records" ? records.length : tableRows.length) === 0
          ? "empty"
          : "ready"

  const filesLoadState: ListLoadState =
    filesState === "loading"
      ? "loading"
      : filesState === "error"
        ? "error"
        : files.length === 0
          ? "empty"
          : "ready"

  const fieldIds = recordPriority[activeCard?.groupCode ?? ""] ?? []
  const keyFields = fieldIds.map(id => "field:" + id).filter(id => displayColumns.some(column => column.id === id))
  const readingOrder = ["recordDate", ...keyFields.slice(0, 3), "status", ...keyFields.slice(3), "subType", "createdByName"]
  const recordColumns: ListColumn<LedgerRecordItem>[] = [
    ...prioritize(displayColumns, readingOrder, column => column.id).map((column) => ({
      id: column.id,
      header: column.header,
      className: column.numeric ? "ly-num ly-r text-right" : undefined,
      render: (row: LedgerRecordItem) => {
        if (column.status) {
          return <StatusTag status={recordStatusLabel(row.status)} tone={RECORD_STATUS_META[row.status].tone} />
        }
        const value = column.value(row)
        if (column.id === "recordDate") {
          return (
            <div className="ledger-date">
              <span>{value}</span>
              {row.summary && <span className="ledger-preview line-clamp-2 font-medium" title={row.summary}>{row.summary}</span>}
              {row.photos?.length ? <LedgerPhotos compact projectId={projectId} record={row} /> : null}
            </div>
          )
        }
        return <span className="line-clamp-2 whitespace-pre-wrap wrap-anywhere" title={value}>{value}</span>
      },
    })),
    {
      id: "actions",
      header: "操作",
      className: "sticky right-0 w-20 bg-card",
      render: (row) => {
        const view = (
          <Button size="xs" variant="outline" onClick={() => setSelectedRecord(row)}>
            <Eye className="size-3.5" aria-hidden="true" />
            查看
          </Button>
        )
        return canApply && dailySource && row.status === "approved" && row.canChange
          ? <ChangeButtons id={row.id} apply={setChangeTarget}>{view}</ChangeButtons>
          : view
      },
    },
  ]

  const fileColumns: ListColumn<ArchiveFileItem>[] = [
    {
      id: "fileName",
      header: "文件名",
      className: "w-64",
      render: (row) => (
        <div className="flex items-center gap-2">
          <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="line-clamp-2 min-w-0 wrap-anywhere font-medium" title={row.fileName}>{row.fileName}</span>
          <span className="shrink-0 whitespace-nowrap ly-footnote uppercase text-muted-foreground">{row.extension}</span>
        </div>
      ),
    },
    {
      id: "publication",
      header: "公开方式",
      render: (row) => (
        <Badge variant={row.publication === "public" ? "outline" : "secondary"}>
          {publicationLabel(row.publication)}
        </Badge>
      ),
    },
    { id: "uploader", header: "上传人员", render: (row) => row.uploadedByName },
    {
      id: "uploadedAt",
      header: "上传时间",
      className: "ly-num ly-r text-right",
      render: (row) => <span className="tnum">{formatArchiveDateTime(row.uploadedAt)}</span>,
    },
    {
      id: "downloadCount",
      header: "下载量",
      className: "w-20",
      render: (row) => <span className="tnum">{String(row.downloadCount)}</span>,
    },
    {
      id: "actions",
      header: "操作",
      className: "sticky right-0 w-20 bg-card",
      render: (row) => (
        <ActionMenu keepMounted>
          <Button
            size="xs"
            variant="outline"
            aria-label={`下载 ${row.fileName}`}
            onClick={() => void handleDownload(row)}
          >
            <Download className="size-3.5" aria-hidden="true" />
            下载
          </Button>
          {canPreviewFile(row.extension, row.folderCode) && (
            <ArchivePreview
              projectId={projectId}
              file={row}
              api={archiveApi}
              open={previewId === row.id}
              onOpenChange={(open) => setPreviewId(open ? row.id : null)}
            />
          )}
        </ActionMenu>
      ),
    },
  ]

  const selectedSubType =
    selectedRecord === null || activeCard.groupCode === undefined
      ? undefined
      : findRecordSubType(activeCard.groupCode, selectedRecord.subType)

  return (
    <div className="cspms-page ledger-detail flex w-full flex-col gap-4">
      <nav aria-label="面包屑" className="flex items-center gap-2 ly-body">
        <Button size="sm" variant="ghost" onClick={closeCard}>
          <ChevronLeft aria-hidden="true" />
          台账查询
        </Button>
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 ref={detailTitle} tabIndex={-1} className="ly-title font-semibold outline-none">{activeCard.name}</h2>
          <p className="ly-footnote text-muted-foreground">
            最近更新：
            {activeCard.latestUpdatedAt === null
              ? "暂无"
              : formatArchiveDateTime(activeCard.latestUpdatedAt)}
             · 下载量：{activeCard.downloadCount}
          </p>
        </div>
        <ActionMenu label="台账操作" keepMounted>
          {canApply && <PaymentChanges permissions={permissions} key={projectId} projectId={projectId} />}
          {canArchive && (isWeather || activeCard.source === "files") && (
            <Button type="button" size="sm" disabled={exportBusy || filtersChanged} onClick={handleArchive}>
              {isWeather ? "按每日天气生成 Excel 并归档" : "生成 Excel 并归档"}
            </Button>
          )}
          {permissions.has(PERMISSION.projectLedgerView) && api.previewTemplate && (
            <FilePreview file={{ id: activeCard.code, fileName: activeCard.name + "（空白模板）", extension: "xlsx" }}
              buttonLabel="预览空白模板" load={async (code) => {
                const result = await api.previewTemplate!(projectId, code)
                return result.ok ? { ok: true, blob: result.data } : result
              }} />
          )}
          {permissions.has(PERMISSION.projectLedgerView) && api.downloadTemplate && (
            <Button type="button" size="sm" variant="outline" disabled={exportBusy} onClick={handleTemplateDownload}>
              <Download aria-hidden="true" />
              下载空白模板
            </Button>
          )}
        </ActionMenu>
      </header>

      {canApply && changeTarget && (
        <LedgerChangeDialog key={`${projectId}/${activeCard.code}/${changeTarget.id}`} projectId={projectId} code={activeCard.code}
          permissions={permissions} daily={dailySource} target={changeTarget}
          close={submitted => {
            setChangeTarget(undefined)
            if (!submitted) return
            const row = records.find(item => item.id === changeTarget.id)
            if (row) pendingRows.current.set(row.id, row.decidedAt)
            setActionNotice("已提交总监审批，可在「更正与作废记录」跟踪进度。")
          }}
        />
      )}
      {canApply && activeCard.source === "reminder_events" && (
        <p className="ly-footnote text-muted-foreground">申请更正或作废的是整条来源记录，审批通过后会同步更新关联台账和提醒事件。</p>
      )}
      {isWeather && canArchive && (
        <p className="ly-footnote text-muted-foreground">Excel 按查询日期汇总项目每日天气，审批状态仅筛选施工环境记录和 CSV。</p>
      )}
      {actionError !== undefined ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-footnote text-destructive">
          {actionError}
        </p>
      ) : null}
      {actionNotice !== undefined ? (
        <Notice
          title={actionNotice}
          action={canViewFiles && generated?.code === activeCard.code && actionNotice.includes(generated.fileName) && (
            <ArchivePreview projectId={projectId} api={archiveApi} buttonLabel="预览归档文件"
              file={{ id: generated.id, fileName: generated.fileName.replace(/\.xlsx$/iu, ""), extension: "xlsx" }} />
          )}
        />
      ) : null}

      {activeCard.source === "pending" ? (
        <section
          aria-label="汇总明细"
          className="rounded-xl bg-card p-4 ring-1 ring-foreground/10"
        >
          <h3 className="ly-body font-medium">汇总明细</h3>
          <p className="mt-2 ly-body text-muted-foreground">
            汇总数据待接入：{activeCard.pendingReason ?? "统计范围待核实"}
          </p>
        </section>
      ) : null}

      {canApply && activeCard.source === "files" && (
        <SourceDetails key={`${projectId}/${activeCard.code}`} projectId={projectId} card={activeCard}
          from="" to="" apply={setChangeTarget} />
      )}

      {activeCard.source !== "pending" && activeCard.source !== "files" ? (
        <section ref={detailPanel} aria-label="汇总明细" className="ledger-panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-semibold">
              <BookMarked aria-hidden="true" className="size-4 text-primary" />
              汇总明细
              {recordsState === "ready" && <span className="ly-footnote font-normal text-muted-foreground">{recordsTotal} 条</span>}
            </h3>
            {(canScrollLeft || canScrollRight) && (
              <div className="flex items-center gap-1">
                <Button variant="outline" size="icon-xs" aria-label="向左查看列" data-hint="向左查看列"
                  disabled={!canScrollLeft} onClick={() => scrollColumns(-1)}>
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <Button variant="outline" size="icon-xs" aria-label="向右查看列" data-hint="向右查看列"
                  disabled={!canScrollRight} onClick={() => scrollColumns(1)}>
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
          <form
            aria-label="台账明细查询"
            className="min-w-0"
            onSubmit={handleQuery}
          >
            <Toolbar className="page-toolbar"
              actions={<>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <ActionMenu label="导出与归档">
                    <Button type="button"
                      size="sm"
                      variant="outline"
                      disabled={exportDisabled}
                      data-hint="导出 CSV 文件"
                      onClick={() => void handleExport()}
                    >
                      <Download aria-hidden="true" />
                      导出 CSV
                    </Button>
                    {canArchive && !isWeather && archiveApproved && (
                      <Button type="button"
                        size="sm"
                        disabled={exportDisabled || recordsState !== "ready" || recordsTotal === 0}
                        onClick={() => void handleArchive()}
                      >
                        生成 Excel 并归档
                      </Button>
                    )}
                  </ActionMenu>
                  {canArchive && !isWeather && !archiveApproved && (
                    <span className="ly-footnote text-muted-foreground">选择“已通过”后可归档正式台账</span>
                  )}
                </div>
                {filtersChanged && (
                  <p className="col-span-2 ly-footnote text-muted-foreground">筛选条件已修改，请先查询再导出或归档。</p>
                )}
              </>}
            >
              <DateRangeFilter id="ledger" from={fromInput} to={toInput} setFrom={setFromInput} setTo={setToInput} />
              {activeCard.source === "records" ? (
                <div className="space-y-1">
                  <Label htmlFor="ledger-status">状态</Label>
                  <FilterSelect
                    id="ledger-status"
                    className="w-full sm:w-32"
                    value={statusInput}
                    onValueChange={(value) =>
                      setStatusInput(value as AppliedFilters["status"])
                    }
                    options={STATUS_FILTER_OPTIONS}
                  />
                </div>
              ) : null}
              <div className="col-span-2 flex gap-2 min-[380px]:col-span-1">
                <FilterActions onReset={handleReset} />
              </div>
            </Toolbar>
          </form>

          <FilterSummary
            onClear={handleReset}
            items={[
              {
                label: "日期",
                value: dateRangeLabel(applied.from, applied.to),
                remove: () => {
                  setFromInput("")
                  setToInput("")
                  setApplied({ ...applied, from: "", to: "" })
                  setPage(1)
                },
              },
              {
                label: "状态",
                value: activeCard.source === "records" && applied.status !== DEFAULT_FILTERS.status ? STATUS_FILTER_OPTIONS.find((item) => item.value === applied.status)?.label : "",
                remove: () => {
                  setStatusInput(DEFAULT_FILTERS.status)
                  setApplied({ ...applied, status: DEFAULT_FILTERS.status })
                  setPage(1)
                },
              },
            ]}
          />
          {canApply && isWeather && (
            <>
              <SourceDetails key={`${projectId}/${applied.from}/${applied.to}`} projectId={projectId} card={activeCard}
                from={applied.from} to={applied.to} apply={setChangeTarget} />
              <h3 className="ly-body font-medium">施工环境记录（CSV）</h3>
            </>
          )}
          {activeCard.subTypes.length > 1 ? (
            <div className="max-w-full overflow-x-auto">
              <Segmented
                role="tabs"
                label="子类型"
                items={activeCard.subTypes.map((item) => ({ value: item.code, label: item.label }))}
                value={activeSubType}
                onChange={(value) => {
                  setActiveSubType(value)
                  setPage(1)
                }}
              />
            </div>
          ) : null}

          {activeCard.source === "records" ? (
            <ListPage
              className="ledger-records"
              stickyFirst
              loadState={recordsLoadState}
              columns={recordColumns}
              rows={[...records]}
              onRowOpen={(row) => setSelectedRecord(row)}
              pagination={{
                page,
                pageSize: PAGE_SIZE,
                total: recordsTotal,
                onPageChange: setPage,
              }}
              emptyTitle="暂无汇总记录"
              emptyDescription="当前筛选条件下没有纳入台账的每日记录。"
              onRetry={() => setRecordsToken((value) => value + 1)}
            />
          ) : (
            <ListPage<LedgerTableRow>
              className="ledger-records"
              stickyFirst
              loadState={recordsLoadState}
              columns={canApply ? [...structuredColumns, {
                id: "actions", header: "操作", className: "sticky right-0 w-20 bg-card",
                render: row => row.changeId ? <ChangeButtons id={row.changeId} apply={setChangeTarget} /> : "—",
              }] : structuredColumns}
              rows={structuredRows}
              pagination={{
                page,
                pageSize: PAGE_SIZE,
                total: recordsTotal,
                onPageChange: setPage,
              }}
              emptyTitle="暂无汇总记录"
              emptyDescription="当前筛选条件下没有纳入台账的数据。"
              onRetry={() => setRecordsToken((value) => value + 1)}
            />
          )}
        </section>
      ) : null}

      {canViewFiles ? (
        <section aria-label="台账文件" className="ledger-panel space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-semibold">
              <FolderOpen aria-hidden="true" className="size-4 text-primary" />
              台账文件
              {filesState === "ready" && <span className="ly-footnote font-normal text-muted-foreground">{filesTotal} 个</span>}
            </h3>
            {canUpload ? (
              <Button size="sm" variant="outline" onClick={() => setUploadOpen(true)}>
                <Upload aria-hidden="true" />
                上传资料
              </Button>
            ) : null}
          </div>
          <ListPage
            className="ledger-files"
            loadState={filesLoadState}
            columns={fileColumns}
            canOpenRow={(row) => canPreviewFile(row.extension)}
            onRowOpen={(row) => setPreviewId(row.id)}
            rows={[...files]}
            pagination={{
              page: filePage,
              pageSize: PAGE_SIZE,
              total: filesTotal,
              onPageChange: setFilePage,
            }}
            emptyTitle="暂无台账文件"
            emptyDescription="该台账目录下没有当前用户可见的资料文件。"
            onRetry={() => setFilesToken((value) => value + 1)}
          />
        </section>
      ) : null}

      {canUpload ? (
        <ArchiveUploadDialog
          open={uploadOpen}
          onOpenChange={setUploadOpen}
          projectId={projectId}
          folders={archiveFolders}
          defaultFolderCode={activeCard.folderCode}
          api={archiveApi}
          onUploaded={() => {
            setFilePage(1)
            setFilesToken((value) => value + 1)
            setCardsToken((value) => value + 1)
          }}
        />
      ) : null}

      <Dialog
        open={selectedRecord !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedRecord(null)
        }}
      >
        <DialogContent kind="detail">
          <DialogHeader>
            <DialogTitle>{activeCard.name}</DialogTitle>
            <DialogDescription className="flex flex-wrap gap-x-4 gap-y-1">
              <span>记录日期：{selectedRecord?.recordDate ?? ""}</span>
              {selectedRecord && <span>填写人：{selectedRecord.createdByName}</span>}
            </DialogDescription>
          </DialogHeader>
          {selectedRecord !== null && selectedSubType !== undefined ? (
            <>
              <Section title="记录内容">
                <RecordContentView
                  subType={selectedSubType}
                  content={selectedRecord.content.contractFileId
                    ? { ...selectedRecord.content, contractFileId: selectedRecord.contractName ?? "合同不可用" }
                    : selectedRecord.content}
                />
              </Section>
              {!!selectedRecord.photos?.length && (
                <Section title="照片">
                  <LedgerPhotos projectId={projectId} record={selectedRecord} />
                </Section>
              )}
            </>
          ) : (
            <p className="ly-body text-muted-foreground">该记录的子类型未收录。</p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
