export type LedgerSourceKind =
  | "records"
  | "files"
  | "pending"
  | "notices"
  | "personnel"
  | "reminder_events"

export interface LedgerSubType {
  readonly code: string
  readonly label: string
}

export interface LedgerCard {
  readonly code: string
  readonly name: string
  readonly folderCode: string
  readonly source: LedgerSourceKind
  readonly pendingReason?: string
  readonly groupCode?: string
  readonly subTypes: readonly LedgerSubType[]
  readonly recordCount: number
  readonly approvedCount?: number
  readonly fileCount: number
  readonly latestUpdatedAt: string | null
  readonly downloadCount: number
}

export interface LedgerList {
  readonly items: readonly LedgerCard[]
}

export interface LedgerPhoto {
  readonly id: string
  readonly field: string | null
  readonly eventId: string | null
}

export interface LedgerRecordItem {
  readonly photos?: readonly LedgerPhoto[]
  readonly canChange?: boolean
  readonly contractName?: string
  readonly id: string
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
  readonly content: Readonly<Record<string, unknown>>
  readonly summary: string
  readonly status: "submitted" | "approved" | "returned"
  readonly createdByName: string
  readonly submittedAt: string | null
  readonly decidedAt: string | null
}

export interface LedgerRecordsList {
  readonly items: readonly LedgerRecordItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

/** F-62 表格型台账：后端按立达表头逐字返回列名，每行与列一一对应。 */
export interface LedgerTableList {
  readonly changeIds?: readonly (string | null)[]
  readonly columns: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
  /** 导出 CSV 前两行的工程名称。 */
  readonly projectName: string
}

export type LedgerRecordsResponse = LedgerRecordsList | LedgerTableList

export function isLedgerTableList(data: LedgerRecordsResponse): data is LedgerTableList {
  return "columns" in data
}

export interface LedgerRecordsParams {
  readonly projectId: string
  readonly code: string
  readonly subType?: string
  readonly from?: string
  readonly to?: string
  readonly status?: LedgerRecordItem["status"]
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export type LedgersResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface LedgerExportResult {
  readonly downloadCount: number
}

export interface LedgersApi {
  previewTemplate?(projectId: string, code: string): Promise<LedgersResult<Blob>>
  downloadTemplate?(projectId: string, code: string): Promise<LedgersResult<Blob>>
  archive?(
    projectId: string,
    code: string,
    filters: { subType?: string; from?: string; to?: string },
  ): Promise<LedgersResult<{ id: string; fileName: string; total: number; reused?: boolean }>>
  list(projectId: string, signal?: AbortSignal): Promise<LedgersResult<LedgerList>>
  listRecords(params: LedgerRecordsParams): Promise<LedgersResult<LedgerRecordsResponse>>
  recordExport(projectId: string, code: string): Promise<LedgersResult<LedgerExportResult>>
}
