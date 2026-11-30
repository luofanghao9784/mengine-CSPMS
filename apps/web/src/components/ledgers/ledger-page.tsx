import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  BookMarked,
  ChevronLeft,
  Clock,
  Download,
  Eye,
  FileText,
  FolderOpen,
  RotateCcw,
  Search,
  Upload,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ArchiveUploadDialog } from "@/components/archive/archive-upload-dialog"
import { defaultArchiveApi } from "@/components/archive/archive-api"
import { formatArchiveDateTime, shortArchiveFileId } from "@/components/archive/archive-page"
import type { ArchiveApi, ArchiveFileItem, ArchiveFolderNode } from "@/components/archive/types"
import { StatusTag } from "@/components/business/status-tag"
import { ListPage } from "@/components/list"
import type { ListColumn, ListLoadState } from "@/components/list"
import {
  RECORD_STATUS_META,
  findRecordSubType,
  recordStatusLabel,
  type RecordFieldDef,
  type RecordSubTypeDef,
  type RecordTableColumnDef,
  type RecordTableFieldDef,
} from "@/components/daily-records/catalog"
import { RecordContentView, displayFieldValue } from "@/components/daily-records/record-content-view"

import { buildLedgerCsv, buildLedgerTableCsv, ledgerCsvFileName, saveCsvFile } from "./ledger-csv"
import { defaultLedgersApi } from "./ledgers-api"
import { isLedgerTableList } from "./types"
import type {
  LedgerCard,
  LedgerRecordItem,
  LedgersApi,
} from "./types"

const PAGE_SIZE = 20
const ARCHIVE_VIEW_PERMISSION = "project.archive.view"
const ARCHIVE_UPLOAD_PERMISSION = "project.archive.upload"

const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "submitted", label: RECORD_STATUS_META.submitted.label },
  { value: "approved", label: RECORD_STATUS_META.approved.label },
  { value: "returned", label: RECORD_STATUS_META.returned.label },
] as const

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
}

interface AppliedFilters {
  readonly from: string
  readonly to: string
  readonly status: "all" | "submitted" | "approved" | "returned"
}

const EMPTY_FILTERS: AppliedFilters = { from: "", to: "", status: "all" }

interface LedgerDisplayColumn {
  readonly id: string
  readonly header: string
  readonly value: (row: LedgerRecordItem) => string
  readonly status?: boolean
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

/**
 * 列定义从前端每日记录 catalog 自动生成：
 * 记录日期、多子类型时的子类型、该子类型表单的全部非表格字段、填写人、状态、审批时间。
 */
export function buildLedgerDisplayColumns(
  subType: RecordSubTypeDef,
  subTypeLabels: Readonly<Record<string, string>>,
  multipleSubTypes: boolean,
): LedgerDisplayColumn[] {
  const columns: LedgerDisplayColumn[] = [
    {
      id: "recordDate",
      header: "记录日期",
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
      value: (row) =>
        field.type === "table"
          ? foldTableField(field, row.content[field.id])
          : displayFieldValue(field as RecordFieldDef, row.content[field.id]),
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
      value: (row) => (row.decidedAt === null ? "—" : formatArchiveDateTime(row.decidedAt)),
    },
  )
  return columns
}

function publicationLabel(publication: ArchiveFileItem["publication"]): string {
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
  const [activeCode, setActiveCode] = useState<string | null>(null)

  const [activeSubType, setActiveSubType] = useState("")
  const [fromInput, setFromInput] = useState("")
  const [toInput, setToInput] = useState("")
  const [statusInput, setStatusInput] = useState<AppliedFilters["status"]>("all")
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS)
  const [page, setPage] = useState(1)
  const [records, setRecords] = useState<readonly LedgerRecordItem[]>([])
  const [recordsTotal, setRecordsTotal] = useState(0)
  const [recordsState, setRecordsState] = useState<"loading" | "ready" | "error">("loading")
  const [recordsToken, setRecordsToken] = useState(0)
  const [tableColumns, setTableColumns] = useState<readonly string[]>([])
  const [tableRows, setTableRows] = useState<readonly (readonly string[])[]>([])
  const [recordsProjectName, setRecordsProjectName] = useState("")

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
    void (async () => {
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
      if (controller.signal.aborted) return
      if (result.ok) {
        if (isLedgerTableList(result.data)) {
          setTableColumns(result.data.columns)
          setTableRows(result.data.rows)
          setRecordsProjectName(result.data.projectName)
          setRecords([])
        } else {
          setRecords(result.data.items)
          setTableColumns([])
          setTableRows([])
        }
        setRecordsTotal(result.data.total)
        setRecordsState("ready")
      } else {
        setActionError(result.error.message)
        setRecordsState("error")
      }
    })()
    return () => controller.abort()
  }, [activeCard, activeSubType, api, applied, page, projectId, recordsToken])

  useEffect(() => {
    if (activeCard === null || !canViewFiles) return
    const controller = new AbortController()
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
        setFiles(result.data.items)
        setFilesTotal(result.data.total)
        setFilesState("ready")
      } else {
        setFilesState("error")
      }
    })()
    return () => controller.abort()
  }, [activeCard, archiveApi, canViewFiles, filePage, filesToken, projectId])

  const openCard = (code: string) => {
    const card = cards.find((item) => item.code === code)
    if (card === undefined) return
    setActiveCode(card.code)
    setActiveSubType(card.subTypes[0]?.code ?? "")
    setFromInput("")
    setToInput("")
    setStatusInput("all")
    setApplied(EMPTY_FILTERS)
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
    setActiveCode(null)
    setSelectedRecord(null)
    setActionError(undefined)
    setActionNotice(undefined)
  }

  const handleQuery = (event: FormEvent) => {
    event.preventDefault()
    setApplied({ from: fromInput, to: toInput, status: statusInput })
    setPage(1)
  }

  const handleReset = () => {
    setFromInput("")
    setToInput("")
    setStatusInput("all")
    setApplied(EMPTY_FILTERS)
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

  const structuredRows = useMemo<LedgerTableRow[]>(
    () => tableRows.map((cells, index) => ({ id: `row-${index}`, cells })),
    [tableRows],
  )

  const structuredColumns = useMemo<ListColumn<LedgerTableRow>[]>(
    () =>
      tableColumns.map((header, index) => ({
        id: `col-${index}`,
        header,
        render: (row) =>
          header === "通知单及回复单" ? (
            <span className="text-muted-foreground">{row.cells[index] ?? ""}</span>
          ) : (
            <span>{row.cells[index] ?? ""}</span>
          ),
      })),
    [tableColumns],
  )

  const exportDisabled =
    activeCard === null
    || activeCard.source === "files"
    || activeCard.source === "pending"
    || exportBusy

  const collectAllRecords = async (): Promise<
    { readonly ok: true; readonly items: readonly LedgerRecordItem[] } |
    { readonly ok: false; readonly message: string }
  > => {
    if (activeCard === null) return { ok: false, message: "请先选择台账" }
    const items: LedgerRecordItem[] = []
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
        pageSize: 200,
      })
      if (!result.ok) return { ok: false, message: result.error.message }
      if (isLedgerTableList(result.data)) {
        return { ok: false, message: "台账数据格式不正确" }
      }
      total = result.data.total
      items.push(...result.data.items)
      if (result.data.items.length === 0) break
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
        pageSize: 200,
      })
      if (!result.ok) return { ok: false, message: result.error.message }
      if (!isLedgerTableList(result.data)) {
        return { ok: false, message: "台账数据格式不正确" }
      }
      total = result.data.total
      projectName = result.data.projectName
      rows.push(...result.data.rows)
      if (result.data.rows.length === 0) break
      currentPage += 1
    } while (rows.length < total)
    return { ok: true, rows, projectName }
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

  const handlePreview = async (file: ArchiveFileItem) => {
    setActionError(undefined)
    const result = await archiveApi.preview(projectId, file.id)
    if (!result.ok) {
      setActionError(result.error.message)
      return
    }
    const url = URL.createObjectURL(result.blob)
    window.open(url, "_blank", "noopener,noreferrer")
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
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
    return (
      <div className="mx-auto flex max-w-[1200px] flex-col gap-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">台账查询</h2>
            <p className="text-xs text-muted-foreground">
              台账由每日记录实时汇总，并汇总台账目录里当前可见的资料文件。
            </p>
          </div>
        </header>

        {cardsError !== undefined ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            台账加载失败：{cardsError}
          </p>
        ) : null}

        {cardsLoadState === "loading" ? (
          <p className="rounded-xl bg-card p-6 text-sm text-muted-foreground ring-1 ring-foreground/10">
            台账加载中…
          </p>
        ) : null}
        {cardsLoadState === "error" ? (
          <div role="alert" className="rounded-xl bg-card p-6 text-sm ring-1 ring-foreground/10">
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
          <p className="rounded-xl bg-card p-6 text-sm text-muted-foreground ring-1 ring-foreground/10">
            暂无台账
          </p>
        ) : null}

        {cardsLoadState === "ready" ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="台账卡片">
            {cards.map((card) => (
              <button
                key={card.code}
                type="button"
                className="flex flex-col gap-2 rounded-xl bg-card p-4 text-left ring-1 ring-foreground/10 transition-colors duration-150 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => openCard(card.code)}
              >
                <span className="flex items-start gap-2">
                  <BookMarked aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span className="font-medium">{card.name}</span>
                  {card.source === "pending" ? (
                    <Badge variant="secondary" className="ml-auto shrink-0">
                      汇总待接入
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="ml-auto shrink-0">
                      {SOURCE_LABEL[card.source] ?? card.source}
                    </Badge>
                  )}
                </span>
                <span className="grid gap-1 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Clock aria-hidden="true" className="size-3" />
                    最近更新：
                    {card.latestUpdatedAt === null
                      ? "暂无"
                      : formatArchiveDateTime(card.latestUpdatedAt)}
                  </span>
                  <span>
                    纳入记录：{card.recordCount} 条 · 可见文件：{card.fileCount} 个
                  </span>
                  <span>下载量：{card.downloadCount}</span>
                </span>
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

  const recordColumns: ListColumn<LedgerRecordItem>[] = [
    ...displayColumns.map((column) => ({
      id: column.id,
      header: column.header,
      className: column.id.startsWith("field:") ? "max-w-[240px]" : undefined,
      render: (row: LedgerRecordItem) =>
        column.status ? (
          <StatusTag
            status={recordStatusLabel(row.status)}
            tone={RECORD_STATUS_META[row.status].tone}
          />
        ) : (
          <span className="whitespace-pre-wrap">{column.value(row)}</span>
        ),
    })),
    {
      id: "actions",
      header: "操作",
      className: "w-24",
      render: (row) => (
        <Button size="sm" variant="ghost" onClick={() => setSelectedRecord(row)}>
          <Eye aria-hidden="true" />
          查看
        </Button>
      ),
    },
  ]

  const fileColumns: ListColumn<ArchiveFileItem>[] = [
    {
      id: "id",
      header: "ID",
      className: "w-24",
      render: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{shortArchiveFileId(row.id)}</span>
      ),
    },
    {
      id: "fileName",
      header: "文件名",
      render: (row) => (
        <div className="flex items-center gap-2">
          <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
          <span className="font-medium">{row.fileName}</span>
          <span className="text-xs text-muted-foreground">{row.extension}</span>
        </div>
      ),
    },
    { id: "uploader", header: "上传人员", render: (row) => row.uploadedByName },
    {
      id: "uploadedAt",
      header: "上传时间",
      render: (row) => <span className="tnum">{formatArchiveDateTime(row.uploadedAt)}</span>,
    },
    {
      id: "downloadCount",
      header: "下载量",
      className: "w-20",
      render: (row) => <span className="tnum">{String(row.downloadCount)}</span>,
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
    {
      id: "actions",
      header: "操作",
      className: "w-44",
      render: (row) => (
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-label={`下载 ${row.fileName}`}
            onClick={() => void handleDownload(row)}
          >
            <Download aria-hidden="true" />
            下载
          </Button>
          {row.extension === "pdf" || row.extension === "jpg" ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`预览 ${row.fileName}`}
              onClick={() => void handlePreview(row)}
            >
              <Eye aria-hidden="true" />
              预览
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const selectedSubType =
    selectedRecord === null || activeCard.groupCode === undefined
      ? undefined
      : findRecordSubType(activeCard.groupCode, selectedRecord.subType)

  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-4">
      <nav aria-label="面包屑" className="flex items-center gap-2 text-sm">
        <Button size="sm" variant="ghost" onClick={closeCard}>
          <ChevronLeft aria-hidden="true" />
          台账查询
        </Button>
        <span className="text-muted-foreground">/</span>
        <span className="font-medium">{activeCard.name}</span>
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{activeCard.name}</h2>
          <p className="text-xs text-muted-foreground">
            最近更新：
            {activeCard.latestUpdatedAt === null
              ? "暂无"
              : formatArchiveDateTime(activeCard.latestUpdatedAt)}
            ，下载量：{activeCard.downloadCount}
          </p>
        </div>
      </header>

      {actionError !== undefined ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}
      {actionNotice !== undefined ? (
        <p role="status" className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
          {actionNotice}
        </p>
      ) : null}

      {activeCard.source === "pending" ? (
        <section
          aria-label="汇总明细"
          className="rounded-xl bg-card p-4 ring-1 ring-foreground/10"
        >
          <h3 className="text-sm font-medium">汇总明细</h3>
          <p className="mt-2 text-sm text-muted-foreground">
            汇总数据待接入：{activeCard.pendingReason ?? "立达口径未获取"}
          </p>
        </section>
      ) : null}

      {activeCard.source !== "pending" && activeCard.source !== "files" ? (
        <section aria-label="汇总明细" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">汇总明细</h3>
            <Button
              size="sm"
              variant="outline"
              disabled={exportDisabled}
              title="导出格式为 CSV（我方口径，立达导出格式未获取）。"
              onClick={() => void handleExport()}
            >
              <Download aria-hidden="true" />
              导出 CSV
            </Button>
          </div>

          <form
            aria-label="台账明细查询"
            className="flex flex-wrap items-end gap-3 rounded-xl bg-card p-3 ring-1 ring-foreground/10"
            onSubmit={handleQuery}
          >
            <span className="pb-2 text-xs font-medium text-muted-foreground">查询时间</span>
            <div className="space-y-1">
              <Label htmlFor="ledger-from">开始日期</Label>
              <Input
                id="ledger-from"
                type="date"
                value={fromInput}
                onChange={(event) => setFromInput(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ledger-to">结束日期</Label>
              <Input
                id="ledger-to"
                type="date"
                value={toInput}
                onChange={(event) => setToInput(event.target.value)}
              />
            </div>
            {activeCard.source === "records" ? (
              <div className="space-y-1">
                <Label htmlFor="ledger-status">状态</Label>
                <Select
                  value={statusInput}
                  onValueChange={(value) =>
                    setStatusInput(value as AppliedFilters["status"])
                  }
                >
                  <SelectTrigger id="ledger-status" className="w-32">
                    <SelectValue>
                      {STATUS_FILTER_OPTIONS.find((item) => item.value === statusInput)?.label ??
                        "全部状态"}
                    </SelectValue>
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
            ) : null}
            <Button type="submit" size="sm">
              <Search aria-hidden="true" />
              查询
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={handleReset}>
              <RotateCcw aria-hidden="true" />
              重置
            </Button>
          </form>

          {activeCard.subTypes.length > 1 ? (
            <Tabs
              value={activeSubType}
              onValueChange={(value) => {
                if (value.length > 0) {
                  setActiveSubType(value)
                  setPage(1)
                }
              }}
            >
              <TabsList variant="line" aria-label="子类型" className="h-auto flex-wrap">
                {activeCard.subTypes.map((item) => (
                  <TabsTrigger key={item.code} value={item.code} className="px-2">
                    {item.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : null}

          {activeCard.source === "records" ? (
            <ListPage
              loadState={recordsLoadState}
              columns={recordColumns}
              rows={[...records]}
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
              loadState={recordsLoadState}
              columns={structuredColumns}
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
        <section aria-label="台账文件" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-medium">
              <FolderOpen aria-hidden="true" className="size-4 text-muted-foreground" />
              台账文件
            </h3>
            {canUpload ? (
              <Button size="sm" onClick={() => setUploadOpen(true)}>
                <Upload aria-hidden="true" />
                上传资料
              </Button>
            ) : null}
          </div>
          <ListPage
            loadState={filesLoadState}
            columns={fileColumns}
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
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{activeCard.name}</DialogTitle>
            <DialogDescription>
              记录日期：{selectedRecord?.recordDate ?? ""}
            </DialogDescription>
          </DialogHeader>
          {selectedRecord !== null && selectedSubType !== undefined ? (
            <RecordContentView
              subType={selectedSubType}
              content={selectedRecord.content}
              recordDate={selectedRecord.recordDate}
            />
          ) : (
            <p className="text-sm text-muted-foreground">该记录的子类型未收录。</p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

