import { apiRequest } from "@/lib/api/client"

import type {
  WorkerRow,
  WorkerWriteInput,
  WorkersApi,
  WorkersList,
  WorkersListParams,
  WorkersResult,
} from "./types"

function buildListPath(params: WorkersListParams): string {
  const search = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.name !== undefined && params.name.length > 0) search.set("name", params.name)
  if (params.projectId) search.set("projectId", params.projectId)
  if (params.partyId) search.set("partyId", params.partyId)
  if (params.onSite !== undefined) search.set("onSite", String(params.onSite))
  return `/company/workers?${search.toString()}`
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createWorkersApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<WorkersResult<T>> = apiRequest,
): WorkersApi {
  return {
    list: (params) => request<WorkersList>(buildListPath(params)),
    create: (input: WorkerWriteInput) =>
      request<WorkerRow>("/company/workers", { method: "POST", body: input }),
    update: (workerId: string, input: Partial<WorkerWriteInput>) =>
      request<WorkerRow>(`/company/workers/${encodeURIComponent(workerId)}`, {
        method: "PATCH",
        body: input,
      }),
    remove: (workerIds: readonly string[]) =>
      request<{ deleted: number }>("/company/workers/delete", {
        method: "POST",
        body: { ids: workerIds },
      }),
  }
}