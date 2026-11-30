import { API_BASE_URL, apiRequest, type ApiResult } from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"

import type {
  EventAttachmentItem,
  EventAttachmentKind,
  EventsApi,
  EventsBlobResult,
  EventsResult,
  HandleEventPayload,
  ProjectEventDetail,
  ProjectEventItem,
  ProjectEventList,
  ProjectEventListParams,
  ProjectEventStatus,
} from "./types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface EventsApiOptions {
  readonly request?: RequestFn
  readonly fetchImpl?: FetchFn
  readonly tokenProvider?: () => string | null
}

function eventsPath(projectId: string, suffix = ""): string {
  return `/projects/${encodeURIComponent(projectId)}/events${suffix}`
}

function attachmentPath(
  projectId: string,
  eventId: string,
  suffix = "",
): string {
  return eventsPath(
    projectId,
    `/${encodeURIComponent(eventId)}/attachments${suffix}`,
  )
}

function adapt<T>(result: ApiResult<T>): EventsResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
}

function buildListPath(projectId: string, params: ProjectEventListParams): string {
  const search = new URLSearchParams({
    filter: params.filter,
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.date !== undefined && params.date.length > 0) {
    search.set("date", params.date)
  }
  return `${eventsPath(projectId)}?${search.toString()}`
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
 * 真实接口适配器；组件用例通过 props 注入假实现，不发请求。
 * 上传用 FormData，下载/预览走带 `Authorization` 头的 fetch 取 blob，
 * 令牌不放进 URL，也不写进 `<a href>`。
 */
export function createEventsApi(
  request: RequestFn = apiRequest,
  options: Omit<EventsApiOptions, "request"> = {},
): EventsApi {
  const fetchImpl: FetchFn =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const tokenProvider = options.tokenProvider ?? getToken

  function buildUrl(path: string): string {
    return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
  }

  async function authenticatedFetch(
    path: string,
  ): Promise<
    | { readonly kind: "response"; readonly response: Response }
    | { readonly kind: "error"; readonly result: EventsBlobResult }
  > {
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

  async function loadBlob(path: string): Promise<EventsBlobResult> {
    const loaded = await authenticatedFetch(path)
    if (loaded.kind === "error") return loaded.result
    if (!loaded.response.ok) {
      return { ok: false, error: { message: await errorMessage(loaded.response) } }
    }
    return { ok: true, blob: await loaded.response.blob() }
  }

  return {
    list: async (projectId, params) =>
      adapt(
        await request<ProjectEventList>(buildListPath(projectId, params), {
          signal: params.signal,
        }),
      ),
    get: async (projectId, eventId) =>
      adapt(
        await request<ProjectEventDetail>(
          eventsPath(projectId, `/${encodeURIComponent(eventId)}`),
        ),
      ),
    updateType: async (projectId, eventId, payload) =>
      adapt(
        await request<ProjectEventItem>(
          eventsPath(projectId, `/${encodeURIComponent(eventId)}/type`),
          { method: "PATCH", body: payload },
        ),
      ),
    handle: async (projectId, eventId, payload: HandleEventPayload) =>
      adapt(
        await request<{ id: string; status: ProjectEventStatus }>(
          eventsPath(projectId, `/${encodeURIComponent(eventId)}/handle`),
          { method: "POST", body: payload },
        ),
      ),

    uploadAttachment: async (
      projectId: string,
      eventId: string,
      kind: EventAttachmentKind,
      file: File,
    ) => {
      const token = tokenProvider()
      if (token === null) return { ok: false, error: { message: "未登录" } }
      const form = new FormData()
      form.append("file", file)
      const response = await fetchImpl(
        buildUrl(`${attachmentPath(projectId, eventId)}?kind=${encodeURIComponent(kind)}`),
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        },
      )
      if (!response.ok) {
        return { ok: false, error: { message: await errorMessage(response) } }
      }
      return { ok: true, data: (await response.json()) as EventAttachmentItem }
    },

    deleteAttachment: async (projectId, eventId, attachmentId) => {
      const result = await request<undefined>(
        attachmentPath(projectId, eventId, `/${encodeURIComponent(attachmentId)}`),
        { method: "DELETE" },
      )
      return result.ok
        ? { ok: true, data: null }
        : { ok: false, error: { message: result.error.message } }
    },

    downloadAttachment: async (projectId, eventId, attachmentId) =>
      loadBlob(
        attachmentPath(projectId, eventId, `/${encodeURIComponent(attachmentId)}/download`),
      ),

    previewAttachment: async (projectId, eventId, attachmentId) =>
      loadBlob(
        attachmentPath(projectId, eventId, `/${encodeURIComponent(attachmentId)}/preview`),
      ),
  }
}