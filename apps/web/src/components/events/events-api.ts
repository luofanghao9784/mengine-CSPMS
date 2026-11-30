import { apiRequest, type ApiResult } from "@/lib/api/client"

import type {
  EventsApi,
  EventsResult,
  HandleEventPayload,
  ProjectEventDetail,
  ProjectEventItem,
  ProjectEventList,
  ProjectEventListParams,
  ProjectEventStatus,
} from "./types"

function eventsPath(projectId: string, suffix = ""): string {
  return `/projects/${encodeURIComponent(projectId)}/events${suffix}`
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

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createEventsApi(
  request: <T>(
    path: string,
    init?: { method?: string; body?: unknown; signal?: AbortSignal },
  ) => Promise<ApiResult<T>> = apiRequest,
): EventsApi {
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
  }
}