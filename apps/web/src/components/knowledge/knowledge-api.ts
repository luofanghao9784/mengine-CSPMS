import {
  API_BASE_URL,
  apiRequest,
  captureTokenGeneration,
  notifyUnauthorizedForRequest,
  type ApiResult,
} from "@/lib/api/client"
import { getApiActiveTenantId } from "@/lib/api/session-tenant"
import { getToken } from "@/lib/api/token-store"

import type {
  KnowledgeApi,
  KnowledgeBlobResult,
  KnowledgeFileItem,
  KnowledgeFilesList,
  KnowledgeFilesParams,
  KnowledgeFolderList,
  KnowledgeResult,
  KnowledgeScope,
} from "./types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface KnowledgeApiOptions {
  readonly request?: RequestFn
  readonly fetchImpl?: FetchFn
  readonly tokenProvider?: () => string | null
  readonly tenantProvider?: () => string | null
}

function scopePath(scope: KnowledgeScope): string {
  if (scope.kind === "company") return "/company/knowledge"
  return `/projects/${encodeURIComponent(scope.projectId)}/standards`
}

function filePath(scope: KnowledgeScope, fileId: string, action?: string): string {
  const base = `${scopePath(scope)}/files/${encodeURIComponent(fileId)}`
  return action === undefined ? base : `${base}/${action}`
}

function adapt<T>(result: ApiResult<T>): KnowledgeResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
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
 * 公司知识库/项目「规范查询」接口适配器。
 *
 * 上传用 FormData，下载/预览走带 `Authorization` 头的 fetch 取 blob；
 * 令牌不放进 URL。公司级接口自动附带 `X-Tenant-Id`，与 API 客户端保持一致。
 */
export function createKnowledgeApi(options: KnowledgeApiOptions = {}): KnowledgeApi {
  const request = options.request ?? apiRequest
  const fetchImpl: FetchFn =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const tokenProvider = options.tokenProvider ?? getToken
  const tenantProvider = options.tenantProvider ?? getApiActiveTenantId

  function buildUrl(path: string): string {
    return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
  }

  function authHeaders(scope: KnowledgeScope): Record<string, string> {
    const headers: Record<string, string> = {}
    const token = tokenProvider()
    if (token !== null) headers.Authorization = `Bearer ${token}`
    if (scope.kind === "company") {
      const tenantId = tenantProvider()
      if (tenantId !== null) headers["X-Tenant-Id"] = tenantId
    }
    return headers
  }

  function buildListPath(params: KnowledgeFilesParams): string {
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
    return `${scopePath(params.scope)}/files?${search.toString()}`
  }

  async function fetchBlob(
    scope: KnowledgeScope,
    fileId: string,
    action: "download" | "preview",
  ): Promise<KnowledgeBlobResult> {
    if (tokenProvider() === null) return { ok: false, error: { message: "未登录" } }
    const tokenGenerationAtRequest = captureTokenGeneration()
    const response = await fetchImpl(buildUrl(filePath(scope, fileId, action)), {
      method: "GET",
      headers: authHeaders(scope),
    })
    if (!response.ok) {
      if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
      const fallback = action === "download" ? "下载失败" : "请求失败"
      return { ok: false, error: { message: await errorMessage(response, fallback) } }
    }
    return { ok: true, blob: await response.blob() }
  }

  return {
    acknowledge: async (issueId) => adapt(await request<KnowledgeFileItem>(
      filePath({ kind: "company" }, issueId) + "/acknowledge", { method: "POST" },
    )),
    listFolders: async (scope, signal) =>
      adapt(await request<KnowledgeFolderList>(`${scopePath(scope)}/folders`, { signal })),

    listFiles: async (params) =>
      adapt(
        await request<KnowledgeFilesList>(buildListPath(params), {
          signal: params.signal,
        }),
      ),

    detail: async (scope, fileId) =>
      adapt(await request<KnowledgeFileItem>(filePath(scope, fileId))),

    upload: async (scope, formData) => {
      if (tokenProvider() === null) return { ok: false, error: { message: "未登录" } }
      const tokenGenerationAtRequest = captureTokenGeneration()
      const response = await fetchImpl(buildUrl(`${scopePath(scope)}/files`), {
        method: "POST",
        headers: authHeaders(scope),
        body: formData,
      })
      if (!response.ok) {
        if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
        return { ok: false, error: { message: await errorMessage(response, "上传失败") } }
      }
      return { ok: true, data: (await response.json()) as KnowledgeFileItem }
    },

    download: async (scope, fileId) => fetchBlob(scope, fileId, "download"),
    preview: async (scope, fileId) => fetchBlob(scope, fileId, "preview"),

    remove: async (scope, fileId) => {
      const result = await request<undefined>(filePath(scope, fileId), { method: "DELETE" })
      if (result.ok) return { ok: true, data: null }
      const message =
        result.error.message === "请求失败" ? "删除失败" : result.error.message
      return { ok: false, error: { message } }
    },
  }
}

export const defaultKnowledgeApi = createKnowledgeApi()