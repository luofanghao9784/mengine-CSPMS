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
  readonly tenantId?: string
  readonly from?: string
  readonly to?: string
  readonly keyword?: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export type IssueRecipient = {
  tenantId: string | null
  name: string
  readAt: string | null
  readerName: string | null
  dueOn: string | null
  addedAt: string | null
  sender: string | null
  pending: boolean | null
  needsFollowup: boolean | null
  followups: { id: string; at: string; actor: string; note: string; reviewOn: string }[]
}

export type IssueVersion = {
  id: string
  version: number
  originalName: string
  issuedAt: string
  issuerName: string
  endedAt: string | null
  endedByName: string | null
  endKind: "withdrawn" | "replaced" | null
  matchesFile: boolean
  recipients: IssueRecipient[]
}

export type IssueHistory = {
  today: string
  revision: string
  originalName: string
  companies: { id: string; name: string }[]
  versions: IssueVersion[]
}

export type IssueRequest = {
  revision: string
  latestId: string | null
  replace: boolean
  tenantIds: string[]
  dueOn?: string
  recipientCount?: number
}

type DeliveryRequest =
  | { action: "supplement"; tenantIds: string[]; dueOn?: string }
  | { action: "follow"; tenantId: string; note: string; revision: string | null; reviewOn: string }

type PlatformFolders = KnowledgeFolderList & {
  delivery?: { total: number; companies: { id: string; name: string }[] }
}

export interface IssueApi {
  history(id: string, signal?: AbortSignal): Promise<KnowledgeResult<IssueHistory>>
  publish(id: string, input: IssueRequest, file?: File): Promise<KnowledgeResult<{ id: string; version: number }>>
  delivery(id: string, issueId: string, input: DeliveryRequest): Promise<KnowledgeResult<{ version: number }>>
  withdraw(id: string, issueId: string): Promise<KnowledgeResult<{ withdrawn: boolean }>>
  download(issueId: string): Promise<KnowledgeBlobResult>
}

export interface PlatformKnowledgeApi {
  issues?: IssueApi
  listFolders(signal?: AbortSignal): Promise<KnowledgeResult<PlatformFolders>>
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
    if (params.tenantId) search.set("tenantId", params.tenantId)
    if (params.from !== undefined && params.from.length > 0) search.set("from", params.from)
    if (params.to !== undefined && params.to.length > 0) search.set("to", params.to)
    if (params.keyword !== undefined && params.keyword.trim().length > 0) {
      search.set("keyword", params.keyword.trim())
    }
    return `${PLATFORM_KNOWLEDGE_PATH}/files?${search.toString()}`
  }

  async function fetchBlob(
    fileId: string,
    action: "download" | "preview" | "issue",
  ): Promise<KnowledgeBlobResult> {
    if (tokenProvider() === null) return { ok: false, error: { message: "未登录" } }
    const tokenGenerationAtRequest = captureTokenGeneration()
    const path = action === "issue"
      ? `${PLATFORM_KNOWLEDGE_PATH}/issues/${encodeURIComponent(fileId)}/download` : filePath(fileId, action)
    const response = await fetchImpl(buildUrl(path), {
      method: "GET",
      headers: authHeaders(),
    })
    if (!response.ok) {
      if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
      const fallback = action === "preview" ? "请求失败" : "下载失败"
      return { ok: false, error: { message: await errorMessage(response, fallback) } }
    }
    return { ok: true, blob: await response.blob() }
  }

  async function postFile<T>(path: string, body: FormData): Promise<KnowledgeResult<T>> {
    if (tokenProvider() === null) return { ok: false, error: { message: "未登录" } }
    const generation = captureTokenGeneration()
    const response = await fetchImpl(buildUrl(path), { method: "POST", headers: authHeaders(), body })
    if (!response.ok) {
      if (response.status === 401) notifyUnauthorizedForRequest(generation)
      return { ok: false, error: { message: await errorMessage(response, "上传失败") } }
    }
    return { ok: true, data: (await response.json()) as T }
  }

  return {
    issues: {
      history: async (id, signal) => adapt(await request<IssueHistory>(filePath(id, "issues"), { signal })),
      publish: async (id, input, file) => {
        if (!file) {
          return adapt(await request<{ id: string; version: number }>(filePath(id, "issues"), {
            method: "POST", body: input,
          }))
        }
        const form = new FormData()
        form.append("file", file)
        form.append("revision", input.revision)
        form.append("replace", String(input.replace))
        if (input.dueOn) form.append("dueOn", input.dueOn)
        if (input.recipientCount) form.append("recipientCount", String(input.recipientCount))
        if (input.latestId) form.append("latestId", input.latestId)
        for (const tenantId of input.tenantIds) form.append("tenantId", tenantId)
        return postFile<{ id: string; version: number }>(filePath(id, "revisions"), form)
      },
      delivery: async (id, issueId, input) => adapt(await request<{ version: number }>(
        filePath(id, "issues") + "/" + encodeURIComponent(issueId) + "/delivery", { method: "POST", body: input },
      )),
      withdraw: async (id, issueId) => adapt(await request<{ withdrawn: boolean }>(
        filePath(id, "issues") + "/" + encodeURIComponent(issueId) + "/withdraw", { method: "POST" },
      )),
      download: (issueId) => fetchBlob(issueId, "issue"),
    },
    listFolders: async (signal) =>
      adapt(await request<PlatformFolders>(`${PLATFORM_KNOWLEDGE_PATH}/folders`, { signal })),

    listFiles: async (params) =>
      adapt(
        await request<KnowledgeFilesList>(buildListPath(params), {
          signal: params.signal,
        }),
      ),

    detail: async (fileId) =>
      adapt(await request<KnowledgeFileItem>(filePath(fileId))),

    upload: (formData) => postFile<KnowledgeFileItem>(`${PLATFORM_KNOWLEDGE_PATH}/files`, formData),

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