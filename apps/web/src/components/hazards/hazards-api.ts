import { API_BASE_URL, apiRequest, type ApiResult } from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"

import type {
  HazardDetail,
  HazardList,
  HazardListParams,
  HazardPayload,
  HazardResult,
  HazardStatus,
  HazardTypeList,
  HazardUploadedFile,
  HazardsApi,
} from "./types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface HazardsApiOptions {
  readonly request?: RequestFn
  readonly fetchImpl?: FetchFn
  readonly tokenProvider?: () => string | null
}

function hazardsPath(projectId: string, suffix: string): string {
  return `/projects/${encodeURIComponent(projectId)}/hazards${suffix}`
}

function adapt<T>(result: ApiResult<T>): HazardResult<T> {
  return result.ok ? { ok: true, data: result.data } : { ok: false, error: { message: result.error.message } }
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

function buildListPath(projectId: string, params: HazardListParams): string {
  const search = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.category !== undefined) search.set("category", String(params.category))
  return `${hazardsPath(projectId, "")}?${search.toString()}`
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createHazardsApi(options: HazardsApiOptions = {}): HazardsApi {
  const request = options.request ?? apiRequest
  const fetchImpl: FetchFn = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const tokenProvider = options.tokenProvider ?? getToken

  function buildUrl(path: string): string {
    return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
  }

  return {
    listTypes: async (projectId, signal) =>
      adapt(await request<HazardTypeList>(hazardsPath(projectId, "/types"), { signal })),

    list: async (params) =>
      adapt(await request<HazardList>(buildListPath(params.projectId, params), { signal: params.signal })),

    detail: async (projectId, hazardId, signal) =>
      adapt(
        await request<HazardDetail>(hazardsPath(projectId, `/${encodeURIComponent(hazardId)}`), {
          signal,
        }),
      ),

    create: async (projectId, payload: HazardPayload) =>
      adapt(await request<HazardDetail>(hazardsPath(projectId, ""), { method: "POST", body: payload })),

    update: async (projectId, hazardId, payload: HazardPayload) =>
      adapt(
        await request<HazardDetail>(hazardsPath(projectId, `/${encodeURIComponent(hazardId)}`), {
          method: "PUT",
          body: payload,
        }),
      ),

    updateStatus: async (projectId, hazardId, status: HazardStatus) =>
      adapt(
        await request<HazardDetail>(
          hazardsPath(projectId, `/${encodeURIComponent(hazardId)}/status`),
          { method: "PATCH", body: { status } },
        ),
      ),

    uploadAttachment: async (projectId, uploadItem, file) => {
      const token = tokenProvider()
      if (token === null) return { ok: false, error: { message: "未登录" } }
      const formData = new FormData()
      formData.append("uploadItem", uploadItem)
      formData.append("file", file)
      const response = await fetchImpl(buildUrl(hazardsPath(projectId, "/attachments")), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      })
      if (!response.ok) {
        return { ok: false, error: { message: await errorMessage(response) } }
      }
      return { ok: true, data: (await response.json()) as HazardUploadedFile }
    },

    deleteUpload: async (projectId, fileId) =>
      adapt(
        await request<void>(
          hazardsPath(projectId, `/uploads/${encodeURIComponent(fileId)}`),
          { method: "DELETE" },
        ),
      ),
  }
}

export const defaultHazardsApi = createHazardsApi()