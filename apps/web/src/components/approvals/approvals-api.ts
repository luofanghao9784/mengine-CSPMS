import { apiRequest, type ApiResult } from "@/lib/api/client"

import type {
  ApprovalLogList,
  ApprovalsApi,
  ApprovalsResult,
  ApprovePayload,
  ApproveResult,
  PendingApprovalList,
  PendingApprovalParams,
  ReturnPayload,
} from "./types"

function approvalsPath(projectId: string, suffix: string): string {
  return `/projects/${encodeURIComponent(projectId)}/approvals/${suffix}`
}

function adapt<T>(result: ApiResult<T>): ApprovalsResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
}

function buildPendingPath(projectId: string, params: PendingApprovalParams): string {
  const search = new URLSearchParams({
    targetType: params.targetType,
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.groupCode !== undefined && params.groupCode.length > 0) {
    search.set("groupCode", params.groupCode)
  }
  return `${approvalsPath(projectId, "pending")}?${search.toString()}`
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createApprovalsApi(
  request: <T>(
    path: string,
    init?: { method?: string; body?: unknown; signal?: AbortSignal },
  ) => Promise<ApiResult<T>> = apiRequest,
): ApprovalsApi {
  return {
    listPending: async (projectId, params) =>
      adapt(
        await request<PendingApprovalList>(buildPendingPath(projectId, params), {
          signal: params.signal,
        }),
      ),
    approve: async (projectId: string, payload: ApprovePayload) =>
      adapt(await request<ApproveResult>(approvalsPath(projectId, "approve"), {
        method: "POST",
        body: payload,
      })),
    returnPending: async (projectId: string, payload: ReturnPayload) =>
      adapt(
        await request<{ id: string; reason: string }>(approvalsPath(projectId, "return"), {
          method: "POST",
          body: payload,
        }),
      ),
    listLogs: async (projectId, params) =>
      adapt(
        await request<ApprovalLogList>(
          `${approvalsPath(projectId, "logs")}?page=${params.page}&pageSize=${params.pageSize}`,
          { signal: params.signal },
        ),
      ),
  }
}