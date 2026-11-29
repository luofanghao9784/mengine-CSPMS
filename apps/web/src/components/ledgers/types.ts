export type LedgerSourceKind = "records" | "files" | "pending"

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
  readonly fileCount: number
  readonly latestUpdatedAt: string | null
  readonly downloadCount: number
}

export interface LedgerList {
  readonly items: readonly LedgerCard[]
}

export interface LedgerRecordItem {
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
  list(projectId: string, signal?: AbortSignal): Promise<LedgersResult<LedgerList>>
  listRecords(params: LedgerRecordsParams): Promise<LedgersResult<LedgerRecordsList>>
  recordExport(projectId: string, code: string): Promise<LedgersResult<LedgerExportResult>>
}