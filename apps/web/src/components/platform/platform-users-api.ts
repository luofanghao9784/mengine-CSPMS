import { apiRequest, type ApiResult } from "@/lib/api/client"

import { createPlatformTenantsApi } from "./platform-tenant-accounts-api"

/**
 * F-91-7 平台级「全系统用户管理」数据源与类型。
 *
 * 一行是一个公司内部员工成员关系（`memberId`）；姓名、手机号、证件尾号属于全局账号，
 * 角色与成员状态只属于所属公司。所有写操作都由后端按平台管理员复核，
 * 前端只按响应里的 `capabilities` 决定展示哪些入口。
 */

export const PLATFORM_USER_PAGE_SIZE = 10
export const PLATFORM_USER_TENANT_PAGE_SIZE = 20

export type PlatformUserStatus = "active" | "inactive"

/** 本页可编辑的三档公司角色；公司管理员/主管理员不在新建和角色下拉里。 */
export type PlatformUserRoleCode = "company_special" | "company_user" | "company_readonly"

export interface PlatformUserCapabilities {
  canEdit: boolean
  canEditGlobalProfile: boolean
  canToggle: boolean
  canDelete: boolean
  canResetPassword: boolean
}

export interface PlatformUserRow {
  memberId: string
  tenantId: string
  tenantName: string
  name: string
  phoneMasked: string
  roleCode: string
  roleName: string
  isOwner: boolean
  status: PlatformUserStatus
  createdAt: string
  capabilities: PlatformUserCapabilities
}

/** 详情：在列表字段上增加证件尾号、用户资料版本与公司关系数。 */
export interface PlatformUserDetail extends PlatformUserRow {
  /**
   * 本公司成员关系是否启用（只读）。与合成 `status` 不同：
   * 公司停用但关系仍启用时为 `true`，编辑弹窗的「启用状态」以它为准。
   */
  memberActive: boolean
  idCardLast6: string | null
  updatedAt: string
  companyCount: number
  /** 启停/编辑响应额外返回；普通 GET 详情没有该字段。 */
  accountDisabled?: boolean
}

export interface PlatformUserListParams {
  page: number
  pageSize: number
  name?: string
}

export interface PlatformUserList {
  items: PlatformUserRow[]
  total: number
  page: number
  pageSize: number
}

export interface PlatformUserCreateInput {
  tenantId: string
  phone: string
  name: string
  roleCode: PlatformUserRoleCode
  idCardLast6?: string | null
  active: boolean
}

export interface PlatformUserCreateResult {
  member: PlatformUserDetail
  /** 只在创建成功响应里出现一次；关闭弹窗后无法再次获取。 */
  temporaryPassword: string
}

/** 编辑只提交真正变化的字段；`updatedAt` 与 `rowSnapshot` 必带。 */
export interface PlatformUserUpdateInput {
  name?: string
  phone?: string
  idCardLast6?: string | null
  roleCode?: PlatformUserRoleCode
  active?: boolean
  acknowledgeGlobalEffect?: boolean
  updatedAt: string
  /** 当前角色与整体可用状态（`status === 'active'`）。 */
  rowSnapshot: { roleCode: string; active: boolean }
}

export interface PlatformUserResetResult {
  temporaryPassword: string
  affectsOtherCompanies: boolean
}

export interface PlatformUserBatchDeleteItem {
  memberId: string
  ok: boolean
  code?: string
  message?: string
}

export interface PlatformUserBatchDeleteResult {
  results: PlatformUserBatchDeleteItem[]
}

/** 公司候选：只取启用公司，翻页拉全，不默认第一项。 */
export interface PlatformUserTenantCandidate {
  id: string
  name: string
  isActive: boolean
}

export interface PlatformUserTenantCandidatePage {
  items: PlatformUserTenantCandidate[]
  total: number
  page: number
  pageSize: number
}

export interface PlatformUserTenantCandidateParams {
  page: number
  pageSize: number
}

export interface PlatformUsersApi {
  list(params: PlatformUserListParams): Promise<ApiResult<PlatformUserList>>
  detail(memberId: string): Promise<ApiResult<PlatformUserDetail>>
  create(input: PlatformUserCreateInput): Promise<ApiResult<PlatformUserCreateResult>>
  update(memberId: string, input: PlatformUserUpdateInput): Promise<ApiResult<PlatformUserDetail>>
  activate(
    memberId: string,
    input?: { confirmEnableAccount?: boolean },
  ): Promise<ApiResult<PlatformUserDetail>>
  deactivate(memberId: string): Promise<ApiResult<PlatformUserDetail>>
  remove(memberId: string): Promise<ApiResult<void>>
  resetPassword(memberId: string): Promise<ApiResult<PlatformUserResetResult>>
  batchDelete(memberIds: string[]): Promise<ApiResult<PlatformUserBatchDeleteResult>>
  listTenantCandidates(
    params: PlatformUserTenantCandidateParams,
  ): Promise<ApiResult<PlatformUserTenantCandidatePage>>
}

function memberPath(memberId: string): string {
  return `/platform/users/${encodeURIComponent(memberId)}`
}

function buildListPath(params: PlatformUserListParams): string {
  const search = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  const name = params.name?.trim() ?? ""
  if (name.length > 0) search.set("name", name)
  return `/platform/users?${search.toString()}`
}

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown },
) => Promise<ApiResult<T>>

/**
 * 真实接口适配器。公司候选直接复用 F-88 的分页公司接口，
 * 页面用例通过 props 注入假实现，不发请求。
 */
export function createPlatformUsersApi(request: RequestFn = apiRequest): PlatformUsersApi {
  const tenantsApi = createPlatformTenantsApi(request)
  return {
    list: (params) => request<PlatformUserList>(buildListPath(params)),
    detail: (memberId) => request<PlatformUserDetail>(memberPath(memberId)),
    create: (input) =>
      request<PlatformUserCreateResult>("/platform/users", { method: "POST", body: input }),
    update: (memberId, input) =>
      request<PlatformUserDetail>(memberPath(memberId), { method: "PATCH", body: input }),
    activate: (memberId, input) =>
      request<PlatformUserDetail>(`${memberPath(memberId)}/activate`, {
        method: "POST",
        body: input ?? {},
      }),
    deactivate: (memberId) =>
      request<PlatformUserDetail>(`${memberPath(memberId)}/deactivate`, { method: "POST" }),
    remove: (memberId) => request<void>(memberPath(memberId), { method: "DELETE" }),
    resetPassword: (memberId) =>
      request<PlatformUserResetResult>(`${memberPath(memberId)}/reset-password`, {
        method: "POST",
      }),
    batchDelete: (memberIds) =>
      request<PlatformUserBatchDeleteResult>("/platform/users/batch-delete", {
        method: "POST",
        body: { memberIds },
      }),
    listTenantCandidates: async (params) => {
      const result = await tenantsApi.list(params)
      if (!result.ok) return result
      return {
        ok: true,
        data: {
          items: result.data.items.map((tenant) => ({
            id: tenant.id,
            name: tenant.name,
            isActive: tenant.isActive,
          })),
          total: result.data.total,
          page: result.data.page,
          pageSize: result.data.pageSize,
        },
      }
    },
  }
}