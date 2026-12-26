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
  ArchiveRecipient,
  ArchiveSuggestion,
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

function filePath(projectId: string, fileId: string, action: string, received = false): string {
  if (received) return `/projects/${encodeURIComponent(projectId)}/received-files/${encodeURIComponent(fileId)}/${action}`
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

  async function postFile<T>(projectId: string, formData: FormData): Promise<ArchiveResult<T>> {
    try {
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
      return { ok: true, data: (await response.json()) as T }
    } catch {
      return { ok: false, error: { message: "无法连接文件服务，请检查网络后重试" } }
    }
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

    recipients: async (projectId) =>
      adapt(await request<{ items: ArchiveRecipient[] }>(archivePath(projectId, "recipients"))),

    changePublication: async (projectId, fileId, publication, sharedPartyIds) =>
      adapt(await request<ArchiveFileItem>(filePath(projectId, fileId, "publication"), {
        method: "PATCH",
        body: { publication, sharedPartyIds },
      })),

    upload: (projectId, form) => postFile<ArchiveFileItem>(projectId, form),

    analyze: (projectId, file) => {
      const form = new FormData()
      form.append("file", file)
      form.append("analyze", "true")
      return postFile<ArchiveSuggestion>(projectId, form)
    },

    download: async (projectId, fileId, received) => {
      const loaded = await authenticatedFetch(filePath(projectId, fileId, "download", received))
      if (loaded.kind === "error") return loaded.result
      if (!loaded.response.ok) {
        return { ok: false, error: { message: await errorMessage(loaded.response) } }
      }
      return { ok: true, blob: await loaded.response.blob() }
    },

    preview: async (projectId, fileId, received) => {
      const loaded = await authenticatedFetch(filePath(projectId, fileId, "preview", received))
      if (loaded.kind === "error") return loaded.result
      if (!loaded.response.ok) {
        return { ok: false, error: { message: await errorMessage(loaded.response) } }
      }
      const dimensions = loaded.response.headers.get("X-Preview-Size")?.match(/^(\d+)x(\d+)$/)
      const pageSize = dimensions ? { width: Number(dimensions[1]), height: Number(dimensions[2]) } : undefined
      return { ok: true, blob: await loaded.response.blob(), pageSize }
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

// 历史系统文件的名称中含有内部标识，仅替换旧版固定格式，原文件和关联键不变。
export function archiveDisplayName(name: string) {
  // 仅识别旧版系统生成的文件名，保留用户自定义文件名中的数字。
  return name
    .replace(/^(.*台账(?:（[^（）_]*）)*(?:_(?:全部期间|(?:起始|\d{4}-\d{2}-\d{2})至(?:今|\d{4}-\d{2}-\d{2})))?_|照片)(\d{13})(?=\.(?:xlsx|jpe?g|png)$|$)/iu,
      (_, title: string, stamp: string) => {
        const time = new Date(Number(stamp) + 8 * 3600000).toISOString().slice(0, 19)
        return title + time.replace("T", " ").replace(":", "时").replace(":", "分") + "秒"
      })
    .replace(/^(监理通知单(?:复查记录)?|工作联系单(?:复查记录)?|施工单位整改回复)_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})_[\da-f]{8}(?:_[\da-f]{8})?(?=\.docx$|$)/iu,
      "$1_$2-$3-$4 $5时$6分")
    .replace(/^(危大工程销项记录_\d{4}-\d{2}-\d{2})_[\da-f]{8}(?=\.docx$|$)/iu, "$1")
    .replace(/^现场照片-[\da-f]{8}-(\d+)(?=\.jpg$|$)/iu, "现场照片 第$1张")
}

export const defaultArchiveApi = createArchiveApi()