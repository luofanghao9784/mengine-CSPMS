import { apiRequest, type ApiResult } from "@/lib/api/client"

import type {
  ConstructionPersonnelApi,
  ConstructionPersonnelItem,
  ConstructionPersonnelList,
  ConstructionPersonnelResult,
  ConstructionPersonnelWriteInput,
} from "./construction-personnel-types"

function personnelPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/qualification-personnel`
}

function personnelItemPath(projectId: string, personnelId: string): string {
  return `${personnelPath(projectId)}/${encodeURIComponent(personnelId)}`
}

function adapt<T>(result: ApiResult<T>): ConstructionPersonnelResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createConstructionPersonnelApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
): ConstructionPersonnelApi {
  return {
    list: async (projectId, params) => {
      const search = new URLSearchParams({
        page: String(params.page),
        pageSize: String(params.pageSize),
      })
      return adapt(
        await request<ConstructionPersonnelList>(`${personnelPath(projectId)}?${search.toString()}`),
      )
    },
    update: async (projectId, personnelId, input: ConstructionPersonnelWriteInput) =>
      adapt(
        await request<ConstructionPersonnelItem>(personnelItemPath(projectId, personnelId), {
          method: "PATCH",
          body: input,
        }),
      ),
    batchDelete: async (projectId, ids) =>
      adapt(
        await request<{ deleted: number }>(`${personnelPath(projectId)}/batch-delete`, {
          method: "POST",
          body: { ids },
        }),
      ),
  }
}