import { apiRequest, type ApiResult } from "@/lib/api/client"

/** F-88 平台级监理公司（租户）账户设置的数据源与类型。 */

export const PLATFORM_TENANT_PAGE_SIZE = 10

export const CUSTOMER_STAGES = {
  activation: "管理员待激活", project: "待建项", record: "待首项业务", using: "已使用", paused: "已暂停", ended: "已终止",
}
export type CustomerStage = keyof typeof CUSTOMER_STAGES

export interface PlatformTenantRow {
  stage?: CustomerStage
  canDelete?: boolean
  serviceUntil?: string | null
  id: string
  name: string
  contactName: string
  contactPhoneMasked: string
  remark: string | null
  projectCount: number
  totalFee: string | null
  isActive: boolean
  createdAt: string
}

/** 编辑弹窗用：平台管理员可拿到完整联系人电话回填。 */
export interface PlatformTenantDetail extends PlatformTenantRow {
  contactPhone: string
}

export interface PlatformTenantList {
  items: PlatformTenantRow[]
  total: number
  page: number
  pageSize: number
}

export interface PlatformTenantListParams {
  state?: "active" | "inactive"
  stage?: CustomerStage
  lifecycle?: boolean
  q?: string
  page: number
  pageSize: number
}

export interface PlatformTenantInput {
  name: string
  contactName: string
  contactPhone: string
  remark: string
  isActive: boolean
}

export interface PlatformTenantCreateResult {
  tenant: PlatformTenantRow
  /** 仅在开通响应里出现一次；关闭弹窗后无法再次获取。 */
  initialPassword: string
}

export interface PlatformTenantsApi {
  list(params: PlatformTenantListParams): Promise<ApiResult<PlatformTenantList>>
  detail(tenantId: string): Promise<ApiResult<PlatformTenantDetail>>
  create(input: PlatformTenantInput): Promise<ApiResult<PlatformTenantCreateResult>>
  update(tenantId: string, input: PlatformTenantInput): Promise<ApiResult<PlatformTenantRow>>
  setActive(tenantId: string, active: boolean): Promise<ApiResult<PlatformTenantRow>>
  remove(tenantId: string): Promise<ApiResult<void>>
}

function tenantPath(tenantId: string): string {
  return `/platform/tenants/${encodeURIComponent(tenantId)}`
}

/** 真实接口适配器；页面用例通过 props 注入假实现，不发请求。 */
export function createPlatformTenantsApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
): PlatformTenantsApi {
  return {
    list: (params) => {
      const query = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) })
      if (params.lifecycle) query.set("lifecycle", "1")
      if (params.state) query.set("state", params.state)
      if (params.stage) query.set("stage", params.stage)
      if (params.q) query.set("q", params.q)
      return request<PlatformTenantList>(`/platform/tenants?${query}`)
    },
    detail: (tenantId) => request<PlatformTenantDetail>(tenantPath(tenantId)),
    create: (input) =>
      request<PlatformTenantCreateResult>("/platform/tenants", { method: "POST", body: input }),
    update: (tenantId, input) =>
      request<PlatformTenantRow>(tenantPath(tenantId), { method: "PATCH", body: { ...input, profileOnly: true } }),
    setActive: (tenantId, active) =>
      request<PlatformTenantRow>(`${tenantPath(tenantId)}/${active ? "activate" : "deactivate"}`, {
        method: "POST",
      }),
    remove: (tenantId) => request<void>(tenantPath(tenantId), { method: "DELETE" }),
  }
}