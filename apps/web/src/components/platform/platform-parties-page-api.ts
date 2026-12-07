import { ApiError } from "@/lib/api/errors"
import { apiRequest, type ApiResult } from "@/lib/api/client"
import type { CompanyProjectOption } from "@/lib/api/company-project-options"
import type {
  OpenPartyContactResult,
  PartyAccount,
  PartyCreateResult,
  PartyDetail,
  PartyListItem,
  PartyListResponse,
  PartyRegionChildrenResponse,
  PartyRegionEntry,
  PartyType,
  PartyWritePayload,
} from "@/lib/api/parties"
import type {
  PartiesPageApi,
  PartiesPageCreatePayload,
  PartiesPageListParams,
} from "@/components/company/parties-page-api"

/** F-90-5 平台侧项目候选分页大小：与公司侧候选一致。 */
export const PLATFORM_PROJECT_OPTIONS_PAGE_SIZE = 50

/**
 * F-90-1 名册条目原始形状：平台后端只返回只读名册字段，不含公司侧资料字段。
 * 适配器在这里归一化为 `PartyListItem`，页面不感知平台与公司数据源的字段差异。
 */
interface PlatformPartyAccountRosterItem {
  readonly id: string
  readonly tenantId: string
  readonly tenantName: string
  readonly type: PartyType
  readonly name: string
  readonly isActive: boolean
  readonly accountStatus: "opened" | "unopened"
  readonly workerCount: number
  readonly regionCodes: readonly string[] | null
  readonly regionPath?: readonly PartyRegionEntry[] | null
  readonly level: 1 | 2 | 3 | null
  readonly projectCount: number
  readonly createdAt: string
  readonly creditCode?: string | null
  readonly region?: string | null
  readonly contactName?: string | null
  readonly contactPhone?: string | null
  readonly remark?: string | null
  readonly projectIds?: readonly string[]
}

interface PlatformPartyAccountRosterResponse {
  readonly items: readonly PlatformPartyAccountRosterItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

/** 名册条目缺省字段按空值补齐；后端已返回的地区路径与计数原样保留。 */
function normalizeRosterItem(item: PlatformPartyAccountRosterItem): PartyListItem {
  return {
    id: item.id,
    type: item.type,
    tenantId: item.tenantId,
    tenantName: item.tenantName,
    name: item.name,
    creditCode: item.creditCode ?? null,
    region: item.region ?? null,
    regionCodes: item.regionCodes,
    regionPath: item.regionPath ?? null,
    level: item.level,
    contactName: item.contactName ?? null,
    contactPhone: item.contactPhone ?? null,
    remark: item.remark ?? null,
    isActive: item.isActive,
    projectIds: item.projectIds ?? [],
    projectCount: item.projectCount,
    workerCount: item.workerCount,
  }
}

function tenantQuery(tenantId: string | undefined): string {
  return tenantId === undefined ? "" : `?tenantId=${encodeURIComponent(tenantId)}`
}

function typeAndTenantQuery(type: PartyType, tenantId: string | undefined): string {
  const params = new URLSearchParams({ type })
  if (tenantId !== undefined) params.set("tenantId", tenantId)
  return params.toString()
}

function missingTargetTenant(): ApiResult<never> {
  return {
    ok: false,
    error: new ApiError("缺少目标公司", {
      code: "INVALID_REQUEST",
      status: 400,
      requestId: "platform-parties-page",
    }),
  }
}

/** 平台侧目标公司的全量项目候选：按 pageSize=50 翻页，任一分页失败即整体失败。 */
async function listPlatformProjectOptions(
  tenantId: string | undefined,
): Promise<ApiResult<readonly CompanyProjectOption[]>> {
  if (tenantId === undefined) return { ok: true, data: [] }
  const projects: CompanyProjectOption[] = []
  let total = 0
  let page = 1
  for (;;) {
    const query = new URLSearchParams({
      tenantId,
      page: String(page),
      pageSize: String(PLATFORM_PROJECT_OPTIONS_PAGE_SIZE),
    })
    const result = await apiRequest<{
      readonly items: readonly CompanyProjectOption[]
      readonly total: number
    }>(`/platform/project-options?${query.toString()}`)
    if (!result.ok) return result
    total = result.data.total
    projects.push(...result.data.items)
    if (result.data.items.length === 0 || projects.length >= total) break
    page += 1
  }
  return { ok: true, data: projects }
}

/**
 * 平台主管部门页适配器：只调用 F-90-1～F-90-5 已提供的 `/platform/*` 只读/写接口。
 * 目标公司一律取调用方传入的显式 `tenantId`，不使用平台管理员自己的租户头。
 */
export function createPlatformPartiesPageApi(): PartiesPageApi {
  return {
    list: (params: PartiesPageListParams): Promise<ApiResult<PartyListResponse>> => {
      const query = new URLSearchParams({
        type: params.type,
        page: String(params.page),
        pageSize: String(params.pageSize),
      })
      if (params.name !== undefined && params.name.length > 0) {
        query.set("name", params.name)
      }
      if (params.level !== undefined) {
        query.set("level", String(params.level))
      }
      if (params.tenantId !== undefined) {
        query.set("tenantId", params.tenantId)
      }
      return apiRequest<PlatformPartyAccountRosterResponse>(
        `/platform/party-accounts?${query.toString()}`,
        { signal: params.signal },
      ).then((result): ApiResult<PartyListResponse> => {
        if (!result.ok) return result
        return {
          ok: true,
          data: {
            items: result.data.items.map(normalizeRosterItem),
            total: result.data.total,
            page: result.data.page,
            pageSize: result.data.pageSize,
          },
        }
      })
    },
    detail: (partyId, type, tenantId) =>
      apiRequest<PartyDetail>(
        `/platform/parties/${partyId}?${typeAndTenantQuery(type, tenantId)}`,
      ),
    create: (payload: PartiesPageCreatePayload, tenantId) =>
      apiRequest<PartyCreateResult>(`/platform/parties${tenantQuery(tenantId)}`, {
        method: "POST",
        body: payload,
      }),
    update: (partyId, type, payload: Partial<PartyWritePayload>, tenantId) => {
      if (!tenantId) return Promise.resolve(missingTargetTenant())
      const statusOnly = Object.keys(payload).length === 1 && payload.isActive !== undefined
      const suffix = statusOnly ? "/status" : ""
      return apiRequest<PartyListItem>(
        `/platform/parties/${partyId}${suffix}?${typeAndTenantQuery(type, tenantId)}`,
        { method: "PATCH", body: payload },
      )
    },
    delete: (partyId, type, tenantId) =>
      apiRequest<undefined>(
        `/platform/parties/${partyId}?${typeAndTenantQuery(type, tenantId)}`,
        { method: "DELETE" },
      ),
    openContact: (partyId, type, body, tenantId) =>
      apiRequest<OpenPartyContactResult>(
        `/platform/parties/${partyId}/contacts?${typeAndTenantQuery(type, tenantId)}`,
        { method: "POST", body },
      ),
    updateContact: (partyId, type, memberId, body, tenantId) =>
      apiRequest<{ readonly account: PartyAccount }>(
        `/platform/parties/${partyId}/contacts/${memberId}?${typeAndTenantQuery(type, tenantId)}`,
        { method: "PATCH", body },
      ),
    resetPassword: (partyId, type, memberId, tenantId) => {
      if (!tenantId) return Promise.resolve(missingTargetTenant())
      return apiRequest<{ readonly temporaryPassword: string }>(
        `/platform/parties/${partyId}/contacts/${memberId}/reset-password?${typeAndTenantQuery(type, tenantId)}`,
        { method: "POST" },
      )
    },
    setContactActive: (partyId, type, memberId, isActive, tenantId) =>
      apiRequest<{ readonly account: PartyAccount }>(
        `/platform/parties/${partyId}/contacts/${memberId}/status?${typeAndTenantQuery(
          type,
          tenantId,
        )}`,
        { method: "PATCH", body: { isActive } },
      ),
    deleteContact: (partyId, type, memberId, tenantId) =>
      apiRequest<undefined>(
        `/platform/parties/${partyId}/contacts/${memberId}?${typeAndTenantQuery(type, tenantId)}`,
        { method: "DELETE" },
      ),
    listProjectOptions: (tenantId) => listPlatformProjectOptions(tenantId),
    listRegions: (parent, signal) => {
      const query = parent === undefined ? "" : `?parent=${encodeURIComponent(parent)}`
      return apiRequest<PartyRegionChildrenResponse>(`/platform/party-regions${query}`, { signal })
    },
  }
}
