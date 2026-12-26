export type KnowledgePublication = "kb_normal" | "kb_internal" | "kb_public" | "kb_company"

export const KNOWLEDGE_PUBLICATION_LABELS: Readonly<Record<KnowledgePublication, string>> = {
  kb_normal: "普通",
  kb_internal: "内部",
  kb_public: "公开",
  kb_company: "公司公开",
}

export const KNOWLEDGE_PUBLICATION_OPTIONS = [
  { value: "kb_normal", label: "普通" },
  { value: "kb_internal", label: "内部" },
  { value: "kb_public", label: "公开" },
  { value: "kb_company", label: "公司公开" },
] as const satisfies readonly { readonly value: KnowledgePublication; readonly label: string }[]

export type KnowledgeScope =
  | { readonly kind: "company" }
  | { readonly kind: "project"; readonly projectId: string }

export interface KnowledgeFolderNode {
  readonly code: string
  readonly name: string
  readonly count: number
  readonly readOnly: boolean
  readonly unread?: number
}

export interface KnowledgeFolderList {
  readonly folders: readonly KnowledgeFolderNode[]
}

export interface KnowledgeFileItem {
  readonly issue?: { version: number; active: boolean; total: number; read: number; due?: number;
    sentAt?: string; confirmed?: boolean | null; dueOn?: string | null; reviewOn?: string | null }
  readonly receipt?: { version: number; readAt: string | null; readerName: string | null; dueOn?: string | null; overdue?: boolean | null }
  readonly id: string
  readonly folderCode: string
  readonly folderName: string
  readonly fileName: string
  readonly originalName: string
  readonly extension: string
  readonly mimeType: string
  readonly sizeBytes: number
  readonly publication: KnowledgePublication
  readonly keywords: readonly string[]
  readonly uploadedByUserId: string
  readonly uploadedByName: string
  readonly sourceProjectId: string | null
  readonly uploadedAt: string
  readonly downloadCount: number
  readonly canDelete: boolean
}

export interface KnowledgeFilesList {
  readonly items: readonly KnowledgeFileItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface KnowledgeFilesParams {
  readonly scope: KnowledgeScope
  readonly folder: string
  readonly from?: string
  readonly to?: string
  readonly keyword?: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export type KnowledgeResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export type KnowledgeBlobResult =
  | { readonly ok: true; readonly blob: Blob }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface KnowledgeApi {
  acknowledge?(issueId: string): Promise<KnowledgeResult<KnowledgeFileItem>>
  listFolders(scope: KnowledgeScope, signal?: AbortSignal): Promise<KnowledgeResult<KnowledgeFolderList>>
  listFiles(params: KnowledgeFilesParams): Promise<KnowledgeResult<KnowledgeFilesList>>
  detail(scope: KnowledgeScope, fileId: string): Promise<KnowledgeResult<KnowledgeFileItem>>
  upload(scope: KnowledgeScope, formData: FormData): Promise<KnowledgeResult<KnowledgeFileItem>>
  download(scope: KnowledgeScope, fileId: string): Promise<KnowledgeBlobResult>
  preview(scope: KnowledgeScope, fileId: string): Promise<KnowledgeBlobResult>
  remove(scope: KnowledgeScope, fileId: string): Promise<KnowledgeResult<null>>
}