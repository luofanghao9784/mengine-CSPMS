export type SearchSource = "project" | "company" | "platform"

export interface SearchFileItem {
  readonly source: SearchSource
  readonly id: string
  readonly fileName: string
  readonly extension: string
  readonly folderCode: string
  readonly folderName: string
  readonly excerpt?: string | null
  readonly publication: "specific" | "public" | "internal" | "kb_normal" | "kb_internal" | "kb_public" | "kb_company"
  readonly uploadedByName: string
  readonly uploadedAt: string
  readonly downloadCount: number
}

export interface SearchFilesList {
  readonly items: readonly SearchFileItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface SearchFilesParams {
  readonly projectId: string
  readonly scope?: SearchSource | "all"
  readonly q: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export type SearchResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export type SearchBlobResult =
  | { readonly ok: true; readonly blob: Blob }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface SearchApi {
  searchFiles(params: SearchFilesParams): Promise<SearchResult<SearchFilesList>>
  download(projectId: string, fileId: string, source?: SearchSource): Promise<SearchBlobResult>
}