import { apiRequest, type ApiResult } from "@/lib/api/client"

import type {
  ApprovalLogList,
  ApprovalsApi,
  ApprovalsResult,
  ApprovePayload,
  ApproveResult,
  InstantApprovalDecision,
  InstantApprovalList,
  InstantApprovalsApi,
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
  if (params.periodic !== undefined) search.set("periodic", String(params.periodic))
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
          `${approvalsPath(projectId, "logs")}?page=${params.page}&pageSize=${params.pageSize}${params.eventId ? "&eventId=" + encodeURIComponent(params.eventId) : ""}`,
          { signal: params.signal },
        ),
      ),
  }
}

/** F-59 通知单-即时审批接口适配器。 */
export function createInstantApprovalsApi(
  request: <T>(
    path: string,
    init?: { method?: string; body?: unknown; signal?: AbortSignal },
  ) => Promise<ApiResult<T>> = apiRequest,
): InstantApprovalsApi {
  return {
    listInstant: async (projectId, params) =>
      adapt(
        await request<InstantApprovalList>(approvalsPath(projectId, "instant"), {
          signal: params?.signal,
        }),
      ),
    decideInstant: async (projectId: string, id: string, decision: InstantApprovalDecision) =>
      adapt(
        await request<{
          id: string
          decision: InstantApprovalDecision
          eventId: string | null
        }>(`${approvalsPath(projectId, `instant/${encodeURIComponent(id)}`)}/decision`, {
          method: "POST",
          body: { decision },
        }),
      ),
  }
}