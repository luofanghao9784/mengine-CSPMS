import { apiRequest, type ApiResult } from "@/lib/api/client"

import type {
  DailyRecordItem,
  DailyRecordWriteInput,
  DailyRecordsApi,
  DailyRecordsList,
  DailyRecordsListParams,
  DailyRecordsResult,
} from "./types"

function recordsPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/records`
}

function recordPath(projectId: string, recordId: string): string {
  return `${recordsPath(projectId)}/${encodeURIComponent(recordId)}`
}

function buildListPath(params: DailyRecordsListParams): string {
  const search = new URLSearchParams({
    groupCode: params.groupCode,
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.subType !== undefined && params.subType.length > 0) search.set("subType", params.subType)
  if (params.from !== undefined && params.from.length > 0) search.set("from", params.from)
  if (params.to !== undefined && params.to.length > 0) search.set("to", params.to)
  if (params.status !== undefined) search.set("status", params.status)
  return `${recordsPath(params.projectId)}?${search.toString()}`
}

function adapt<T>(result: ApiResult<T>): DailyRecordsResult<T> {
  return result.ok ? { ok: true, data: result.data } : { ok: false, error: { message: result.error.message } }
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createDailyRecordsApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
): DailyRecordsApi {
  return {
    list: async (params) => adapt(await request<DailyRecordsList>(buildListPath(params))),
    create: async (projectId, input: DailyRecordWriteInput) =>
      adapt(await request<DailyRecordItem>(recordsPath(projectId), { method: "POST", body: input })),
    update: async (projectId, recordId, input: DailyRecordWriteInput) =>
      adapt(await request<DailyRecordItem>(recordPath(projectId, recordId), { method: "PATCH", body: input })),
    batchDelete: async (projectId, ids) => {
      const result = await request<undefined>(`${recordsPath(projectId)}/batch-delete`, {
        method: "POST",
        body: { ids },
      })
      return result.ok ? { ok: true, data: null } : { ok: false, error: { message: result.error.message } }
    },
  }
}