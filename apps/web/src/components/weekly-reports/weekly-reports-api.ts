import { apiRequest, type ApiResult } from "@/lib/api/client"

import type {
  WeeklyReportDetail,
  WeeklyReportList,
  WeeklyReportListParams,
  WeeklyReportsApi,
  WeeklyReportWritePayload,
} from "./types"

function reportBase(pid: string): string {
  return `/projects/${encodeURIComponent(pid)}/weekly-reports`
}

function buildListPath(pid: string, params: WeeklyReportListParams): string {
  const search = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.from !== undefined && params.from.length > 0) search.set("from", params.from)
  if (params.to !== undefined && params.to.length > 0) search.set("to", params.to)
  if (params.view !== undefined) search.set("view", params.view)
  if (params.status !== undefined) search.set("status", params.status)
  return `${reportBase(pid)}?${search.toString()}`
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createWeeklyReportsApi(
  request: <T>(
    path: string,
    init?: { method?: string; body?: unknown; signal?: AbortSignal },
  ) => Promise<ApiResult<T>> = apiRequest,
): WeeklyReportsApi {
  return {
    list: (pid, params) =>
      request<WeeklyReportList>(buildListPath(pid, params), { signal: params.signal }),
    detail: (pid, id) => request<WeeklyReportDetail>(`${reportBase(pid)}/${encodeURIComponent(id)}`),
    create: (pid, payload: WeeklyReportWritePayload) =>
      request<WeeklyReportDetail>(reportBase(pid), { method: "POST", body: payload }),
    update: (pid, id, payload: WeeklyReportWritePayload) =>
      request<WeeklyReportDetail>(`${reportBase(pid)}/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: payload,
      }),
    batchDelete: (pid, ids) =>
      request<undefined>(`${reportBase(pid)}/batch-delete`, {
        method: "POST",
        body: { ids },
      }),
  }
}