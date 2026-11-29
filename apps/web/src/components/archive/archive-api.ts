import { API_BASE_URL, apiRequest, type ApiResult } from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"

import type {
  ArchiveApi,
  ArchiveBatchBlobResult,
  ArchiveBlobResult,
  ArchiveFileItem,
  ArchiveFilesList,
  ArchiveFilesParams,
  ArchiveFolderList,
  ArchiveResult,
} from "./types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface ArchiveApiOptions {
  readonly request?: RequestFn
  readonly fetchImpl?: FetchFn
  readonly tokenProvider?: () => string | null
}

function archivePath(projectId: string, suffix: string): string {
  return `/projects/${encodeURIComponent(projectId)}/archive/${suffix}`
}

function filePath(projectId: string, fileId: string, action: string): string {
  return archivePath(
    projectId,
    `files/${encodeURIComponent(fileId)}/${action}`,
  )
}

function adapt<T>(result: ApiResult<T>): ArchiveResult<T> {
  return result.ok ? { ok: true, data: result.data } : { ok: false, error: { message: result.error.message } }
}

/** 从 Content-Disposition 读 `filename*`（RFC 5987），缺失时退回 ASCII 文件名。 */
export function parseContentDispositionFileName(header: string | null): string | undefined {
  if (header === null || header.length === 0) return undefined
  const utf8 = /filename\*=UTF-8''([^;]+)/iu.exec(header)?.[1]
  if (utf8 !== undefined) {
    try {
      return decodeURIComponent(utf8.trim())
    } catch (error) {
      if (!(error instanceof URIError)) throw error
      return undefined
    }
  }
  return /filename="([^"]+)"/iu.exec(header)?.[1]
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (typeof payload === "object" && payload !== null && "message" in payload) {
      const message = (payload as { message?: unknown }).message
      if (typeof message === "string" && message.length > 0) return message
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return response.statusText.length > 0 ? response.statusText : "请求失败"
}

/**
 * 资料文件接口适配器。
 *
 * 上传用 FormData，下载/预览走带 `Authorization` 头的 fetch 取 blob；
 * 令牌不放进 URL，也不写进 `<a href>`。
 */
export function createArchiveApi(options: ArchiveApiOptions = {}): ArchiveApi {
  const request = options.request ?? apiRequest
  const fetchImpl: FetchFn =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const tokenProvider = options.tokenProvider ?? getToken

  function buildUrl(path: string): string {
    return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
  }

  async function authenticatedFetch(
    path: string,
  ): Promise<{ readonly kind: "response"; readonly response: Response } | { readonly kind: "error"; readonly result: ArchiveBlobResult }> {
    const token = tokenProvider()
    if (token === null) {
      return { kind: "error", result: { ok: false, error: { message: "未登录" } } }
    }
    return {
      kind: "response",
      response: await fetchImpl(buildUrl(path), {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      }),
    }
  }

  function buildListPath(params: ArchiveFilesParams): string {
    const search = new URLSearchParams({
      folder: params.folder,
      page: String(params.page),
      pageSize: String(params.pageSize),
    })
    if (params.from !== undefined && params.from.length > 0) search.set("from", params.from)
    if (params.to !== undefined && params.to.length > 0) search.set("to", params.to)
    return `${archivePath(params.projectId, "files")}?${search.toString()}`
  }

  return {
    listFolders: async (projectId, signal) =>
      adapt(await request<ArchiveFolderList>(archivePath(projectId, "folders"), { signal })),

    listFiles: async (params) =>
      adapt(
        await request<ArchiveFilesList>(buildListPath(params), {
          signal: params.signal,
        }),
      ),

    upload: async (projectId, formData) => {
      const token = tokenProvider()
      if (token === null) return { ok: false, error: { message: "未登录" } }
      const response = await fetchImpl(buildUrl(archivePath(projectId, "files")), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      })
      if (!response.ok) {
        return { ok: false, error: { message: await errorMessage(response) } }
      }
      return { ok: true, data: (await response.json()) as ArchiveFileItem }
    },

    download: async (projectId, fileId) => {
      const loaded = await authenticatedFetch(filePath(projectId, fileId, "download"))
      if (loaded.kind === "error") return loaded.result
      if (!loaded.response.ok) {
        return { ok: false, error: { message: await errorMessage(loaded.response) } }
      }
      return { ok: true, blob: await loaded.response.blob() }
    },

    preview: async (projectId, fileId) => {
      const loaded = await authenticatedFetch(filePath(projectId, fileId, "preview"))
      if (loaded.kind === "error") return loaded.result
      if (!loaded.response.ok) {
        return { ok: false, error: { message: await errorMessage(loaded.response) } }
      }
      return { ok: true, blob: await loaded.response.blob() }
    },

    batchDownload: async (projectId, fileIds): Promise<ArchiveBatchBlobResult> => {
      const token = tokenProvider()
      if (token === null) return { ok: false, error: { message: "未登录" } }
      const response = await fetchImpl(buildUrl(archivePath(projectId, "files/batch-download")), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fileIds: [...fileIds] }),
      })
      if (!response.ok) {
        return { ok: false, error: { message: await errorMessage(response) } }
      }
      return {
        ok: true,
        blob: await response.blob(),
        fileName:
          parseContentDispositionFileName(response.headers.get("content-disposition")) ??
          "资料归档.zip",
      }
    },

    remove: async (projectId, fileId) => {
      const result = await request<undefined>(
        archivePath(projectId, `files/${encodeURIComponent(fileId)}`),
        { method: "DELETE" },
      )
      return result.ok ? { ok: true, data: null } : { ok: false, error: { message: result.error.message } }
    },
  }
}

export const defaultArchiveApi = createArchiveApi()