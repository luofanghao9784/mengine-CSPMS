import {
  API_BASE_URL,
  apiRequest,
  captureTokenGeneration,
  notifyUnauthorizedForRequest,
  type ApiResult,
} from "@/lib/api/client"
import { getApiActiveTenantId } from "@/lib/api/session-tenant"
import { getToken } from "@/lib/api/token-store"

import type {
  CompanyMemberCreateInput,
  CompanyMemberCreateResult,
  CompanyMemberDeleteResult,
  CompanyMemberDetail,
  CompanyMemberProfileUpdateInput,
  CompanyMemberRoleCode,
  CompanyMemberRow,
  CompanyMembersApi,
  CompanyMembersBatchDeleteResult,
  CompanyMembersList,
  CompanyMembersListParams,
  CompanyMembersRoles,
  CompanyMemberSignatureBlob,
  CompanyMemberSignatureState,
} from "./types"

function buildListPath(params: CompanyMembersListParams): string {
  const search = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.name !== undefined && params.name.length > 0) search.set("name", params.name)
  if (params.roleCode !== undefined && params.roleCode.length > 0) search.set("role", params.roleCode)
  if (params.status !== undefined) search.set("status", params.status)
  return `/company/members?${search.toString()}`
}

function memberPath(memberId: string, suffix: string): string {
  return `/company/members/${encodeURIComponent(memberId)}/${suffix}`
}

function memberProfilePath(memberId: string): string {
  return `/company/members/${encodeURIComponent(memberId)}`
}

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

function buildUrl(path: string): string {
  return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
}

/** 签名上传/预览直连 fetch 时沿用 API 客户端的鉴权与公司上下文头，令牌不放进 URL。 */
function signatureAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token !== null) headers.Authorization = `Bearer ${token}`
  const tenantId = getApiActiveTenantId()
  if (tenantId !== null) headers["X-Tenant-Id"] = tenantId
  return headers
}

async function signatureErrorMessage(response: Response): Promise<string> {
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

async function fetchSignatureBlob(
  fetchImpl: FetchFn,
  memberId: string,
): Promise<
  { ok: true; data: CompanyMemberSignatureBlob } | { ok: false; error: { message: string } }
> {
  if (getToken() === null) return { ok: false, error: { message: "未登录" } }
  const tokenGenerationAtRequest = captureTokenGeneration()
  const response = await fetchImpl(buildUrl(memberPath(memberId, "signature")), {
    method: "GET",
    headers: signatureAuthHeaders(),
  })
  if (!response.ok) {
    if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
    return { ok: false, error: { message: await signatureErrorMessage(response) } }
  }
  return { ok: true, data: { blob: await response.blob() } }
}

async function uploadMemberSignature(
  fetchImpl: FetchFn,
  memberId: string,
  file: File,
): Promise<
  { ok: true; data: CompanyMemberSignatureState } | { ok: false; error: { message: string } }
> {
  if (getToken() === null) return { ok: false, error: { message: "未登录" } }
  const tokenGenerationAtRequest = captureTokenGeneration()
  const body = new FormData()
  body.append("file", file)
  const response = await fetchImpl(buildUrl(memberPath(memberId, "signature")), {
    method: "PUT",
    headers: signatureAuthHeaders(),
    body,
  })
  if (!response.ok) {
    if (response.status === 401) notifyUnauthorizedForRequest(tokenGenerationAtRequest)
    return { ok: false, error: { message: await signatureErrorMessage(response) } }
  }
  return { ok: true, data: (await response.json()) as CompanyMemberSignatureState }
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createCompanyMembersApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
  fetchImpl: FetchFn = (input, init) => globalThis.fetch(input, init),
): CompanyMembersApi {
  return {
    listRoles: () => request<CompanyMembersRoles>("/company/members/roles"),
    list: (params) => request<CompanyMembersList>(buildListPath(params)),
    get: (memberId: string) => request<CompanyMemberDetail>(memberProfilePath(memberId)),
    updateProfile: (memberId: string, input: CompanyMemberProfileUpdateInput) =>
      request<CompanyMemberDetail>(memberProfilePath(memberId), { method: "PATCH", body: input }),
    create: (input: CompanyMemberCreateInput) =>
      request<CompanyMemberCreateResult>("/company/members", { method: "POST", body: input }),
    setRole: (memberId: string, roleCode: CompanyMemberRoleCode) =>
      request<CompanyMemberRow>(memberPath(memberId, "role"), {
        method: "PATCH",
        body: { roleCode },
      }),
    setActive: (memberId: string, active: boolean) =>
      request<CompanyMemberRow>(memberPath(memberId, active ? "activate" : "deactivate"), {
        method: "POST",
      }),
    resetPassword: (memberId: string) =>
      request<{ temporaryPassword: string }>(memberPath(memberId, "reset-password"), {
        method: "POST",
      }),
    remove: (memberId: string) =>
      request<CompanyMemberDeleteResult>(memberProfilePath(memberId), {
        method: "DELETE",
      }),
    batchDelete: (ids: string[]) =>
      request<CompanyMembersBatchDeleteResult>("/company/members/batch-delete", {
        method: "POST",
        body: { ids },
      }),
    uploadSignature: (memberId, file) => uploadMemberSignature(fetchImpl, memberId, file),
    removeSignature: (memberId) =>
      request<CompanyMemberSignatureState>(memberPath(memberId, "signature"), { method: "DELETE" }),
    getSignature: (memberId) => fetchSignatureBlob(fetchImpl, memberId),
  }
}
