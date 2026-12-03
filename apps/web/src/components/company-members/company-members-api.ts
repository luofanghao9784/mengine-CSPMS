import { apiRequest, type ApiResult } from "@/lib/api/client"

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

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createCompanyMembersApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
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
  }
}
