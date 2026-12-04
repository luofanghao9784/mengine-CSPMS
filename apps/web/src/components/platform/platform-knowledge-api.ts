import {
  API_BASE_URL,
  apiRequest,
  captureTokenGeneration,
  notifyUnauthorizedForRequest,
  type ApiResult,
} from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"

import type {
  KnowledgeBlobResult,
  KnowledgeFileItem,
  KnowledgeFilesList,
  KnowledgeFolderList,
  KnowledgeResult,
} from "@/components/knowledge/types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

const PLATFORM_KNOWLEDGE_PATH = "/platform/knowledge"

export interface PlatformKnowledgeFilesParams {
  readonly folder: string
  readonly from?: string
  readonly to?: string
  readonly keyword?: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export interface PlatformKnowledgeApi {
  listFolders(signal?: AbortSignal): Promise<KnowledgeResult<KnowledgeFolderList>>
  listFiles(params: PlatformKnowledgeFilesParams): Promise<KnowledgeResult<KnowledgeFilesList>>
  detail(fileId: string): Promise<KnowledgeResult<KnowledgeFileItem>>
  upload(formData: FormData): Promise<KnowledgeResult<KnowledgeFileItem>>
  download(fileId: string): Promise<KnowledgeBlobResult>
  preview(fileId: string): Promise<KnowledgeBlobResult>
  remove(fileId: string): Promise<KnowledgeResult<null>>
}

export interface PlatformKnowledgeApiOptions {
  readonly request?: RequestFn
  readonly fetchImpl?: FetchFn
  readonly tokenProvider?: () => string | null
}

function filePath(fileId: string, action?: string): string {
  const base = `${PLATFORM_KNOWLEDGE_PATH}/files/${encodeURIComponent(fileId)}`
  return action === undefined ? base : `${base}/${action}`
}

function adapt<T>(result: ApiResult<T>): KnowledgeResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
}

/** 从 Content-Disposition 读 `filename*`（RFC 5987），缺失时退回 ASCII 文件名。 */
export function parsePlatformKnowledgeFileName(header: string | null): string | undefined {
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

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (typeof payload === "object" && payload !== null && "message" in payload) {
      const message = (payload as { message?: unknown }).message
      if (typeof message === "string" && message.length > 0) return message
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return response.statusText.length > 0 ? response.statusText : fallback
}

/**
 * 平台知识管理库接口适配器。
 *
 * 平台接口只认 `is_platform_admin`，不带 `X-Tenant-Id`，避免把平台操作混进公司租户上下文；
 * 上传用 FormData，下载/预览走带 `Authorization` 头的 fetch 取 blob。
 */
export function createPlatformKnowledgeApi(
  options: PlatformKnowledgeApiOptions = {},
): PlatformKnowledgeApi {
  const request = options.request ?? apiRequest
  const fetchImpl: FetchFn =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const tokenProvider = options.tokenProvider ?? getToken

  function buildUrl(path: string): string {
    return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
  }

  function authHeaders(): Record<string, string> {
    const token = tokenProvider()
    return token === null ? {} : { Authorization: `Bearer ${token}` }
  }

  function buildListPath(params: PlatformKnowledgeFilesParams): string {
    const search = new URLSearchParams({
      folder: params.folder,
      page: String(params.page),
      pageSize: String(params.pageSize),
    })
    if (params.from !== undefined && params.from.length > 0) search.set("from", params.from)
    if (params.to !== undefined && params.to.length > 0) search.set("to", params.to)
    if (params.keyword !== undefined && params.keyword.trim().length > 0) {
      search.set("keyword", params.keyword.trim())
    }
    return `${PLATFORM_KNOWLEDGE_PATH}/files?${search.toString()}`
  }

  async function fetchBlob(
    fileId: string,
    action: "download" | "preview",
  ): Promise<KnowledgeBlobResult> {
    if (tokenProvider() === null) return { ok: false, error: { message: "未登录" } }
    const tokenGenerationAtRequest = captureTokenGeneration()
    const response = await fetchImpl(buildUrl(filePath(fileId, action)), {
      method: "GET",
      headers: authHeaders(),
    })
    if (!response.ok) {
      if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
      const fallback = action === "download" ? "下载失败！" : "请求失败"
      return { ok: false, error: { message: await errorMessage(response, fallback) } }
    }
    return { ok: true, blob: await response.blob() }
  }

  return {
    listFolders: async (signal) =>
      adapt(await request<KnowledgeFolderList>(`${PLATFORM_KNOWLEDGE_PATH}/folders`, { signal })),

    listFiles: async (params) =>
      adapt(
        await request<KnowledgeFilesList>(buildListPath(params), {
          signal: params.signal,
        }),
      ),

    detail: async (fileId) =>
      adapt(await request<KnowledgeFileItem>(filePath(fileId))),

    upload: async (formData) => {
      if (tokenProvider() === null) return { ok: false, error: { message: "未登录" } }
      const tokenGenerationAtRequest = captureTokenGeneration()
      const response = await fetchImpl(buildUrl(`${PLATFORM_KNOWLEDGE_PATH}/files`), {
        method: "POST",
        headers: authHeaders(),
        body: formData,
      })
      if (!response.ok) {
        if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
        return { ok: false, error: { message: await errorMessage(response, "上传失败") } }
      }
      return { ok: true, data: (await response.json()) as KnowledgeFileItem }
    },

    download: async (fileId) => fetchBlob(fileId, "download"),
    preview: async (fileId) => fetchBlob(fileId, "preview"),

    remove: async (fileId) => {
      const result = await request<undefined>(filePath(fileId), { method: "DELETE" })
      if (result.ok) return { ok: true, data: null }
      const message =
        result.error.message === "请求失败" ? "删除失败" : result.error.message
      return { ok: false, error: { message } }
    },
  }
}

export const defaultPlatformKnowledgeApi = createPlatformKnowledgeApi()