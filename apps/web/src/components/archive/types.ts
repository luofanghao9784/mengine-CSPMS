export type ArchivePublication = "public" | "internal" | "specific"

export interface ArchiveRecipient {
  readonly id: string
  readonly name: string
  readonly type: "authority" | "owner" | "contractor"
}

export interface ArchiveSuggestion {
  readonly folderCode: string | null
  readonly keywords: string[]
  readonly source: string | null
  readonly sameName: number
  readonly sameContent: number
}

export interface ArchiveFolderNode {
  readonly code: string
  readonly name: string
  readonly count: number
  readonly children?: readonly ArchiveFolderNode[]
}

export interface ArchiveFolderList {
  readonly folders: readonly ArchiveFolderNode[]
}

export interface ArchiveFileItem {
  readonly id: string
  readonly folderCode: string
  readonly fileName: string
  readonly originalName: string
  readonly extension: string
  readonly mimeType: string
  readonly sizeBytes: number
  readonly publication: ArchivePublication
  readonly remark?: string
  readonly keywords: readonly string[]
  readonly uploadedByUserId: string
  readonly uploadedByName: string
  readonly uploadedAt: string
  readonly downloadCount: number
  readonly canDelete: boolean
  readonly sharedPartyIds?: string[]
  readonly canChangePublication?: boolean
}

export interface ArchiveFilesList {
  readonly items: readonly ArchiveFileItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface ArchiveFilesParams {
  readonly projectId: string
  readonly folder: string
  readonly from?: string
  readonly to?: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export type ArchiveResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export type ArchiveBlobResult =
  | { readonly ok: true; readonly blob: Blob; readonly pageSize?: { width: number; height: number } }
  | { readonly ok: false; readonly error: { readonly message: string } }

/** 批量下载结果：blob 与从 Content-Disposition 解析出的 zip 文件名。 */
export type ArchiveBatchBlobResult =
  | { readonly ok: true; readonly blob: Blob; readonly fileName: string }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface ArchiveApi {
  listFolders(projectId: string, signal?: AbortSignal): Promise<ArchiveResult<ArchiveFolderList>>
  listFiles(params: ArchiveFilesParams): Promise<ArchiveResult<ArchiveFilesList>>
  recipients?(projectId: string): Promise<ArchiveResult<{ items: ArchiveRecipient[] }>>
  changePublication?(projectId: string, fileId: string, publication: ArchivePublication, sharedPartyIds: string[]): Promise<ArchiveResult<ArchiveFileItem>>
  analyze?(projectId: string, file: File): Promise<ArchiveResult<ArchiveSuggestion>>
  upload(projectId: string, formData: FormData): Promise<ArchiveResult<ArchiveFileItem>>
  download(projectId: string, fileId: string, received?: boolean): Promise<ArchiveBlobResult>
  preview(projectId: string, fileId: string, received?: boolean): Promise<ArchiveBlobResult>
  batchDownload(projectId: string, fileIds: readonly string[]): Promise<ArchiveBatchBlobResult>
  remove(projectId: string, fileId: string): Promise<ArchiveResult<null>>
}