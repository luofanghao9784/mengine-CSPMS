import type { ApiResult } from "@/lib/api/client"
import { listAllCompanyProjectOptions, type CompanyProjectOption } from "@/lib/api/company-project-options"
import {
  createCompanyParty,
  deleteCompanyParty,
  deletePartyContact,
  getCompanyPartyDetail,
  listCompanyPartyRegions,
  listCompanyParties,
  openPartyContact,
  resetPartyContactPassword,
  setPartyContactActive,
  updateCompanyParty,
  updatePartyContact,
  type OpenPartyContactResult,
  type PartyAccount,
  type PartyCreateResult,
  type PartyDetail,
  type PartyFirstContactPayload,
  type PartyListItem,
  type PartyListResponse,
  type PartyRegionChildrenResponse,
  type PartyType,
  type PartyWritePayload,
  type PartyContactPayload,
} from "@/lib/api/parties"

/**
 * F-90-5 参建单位页 API 适配层。
 *
 * 公司侧默认实现就是现有的 `/company/parties*` 调用，字段、分页与错误口径不变；
 * 平台侧只在 `parties-page.tsx` 注入另一个适配器，不复制第二套业务组件。
 */

export interface PartiesPageTenantOption {
  readonly id: string
  readonly name: string
}

export interface PartiesPageListParams {
  readonly type: PartyType
  readonly search: string
  /** 平台只读名册按单位名称筛选；公司侧适配器忽略该字段。 */
  readonly name?: string
  /** 平台主管部门固定级别；公司侧适配器忽略该字段。 */
  readonly level?: 1 | 2 | 3
  /** 平台显式目标公司；公司侧适配器忽略该字段。 */
  readonly tenantId?: string
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export interface PartiesPageCreatePayload extends PartyWritePayload {
  readonly firstContact?: PartyFirstContactPayload
}

export interface PartiesPageApi extends PartyAccountOperations {
  list(params: PartiesPageListParams): Promise<ApiResult<PartyListResponse>>
  detail(partyId: string, type: PartyType, tenantId?: string): Promise<ApiResult<PartyDetail>>
  create(payload: PartiesPageCreatePayload, tenantId?: string): Promise<ApiResult<PartyCreateResult>>
  /** 公司侧可编辑单位资料；平台侧未提供该接口，页面按能力开关隐藏。 */
  update?(
    partyId: string,
    type: PartyType,
    payload: Partial<PartyWritePayload>,
    tenantId?: string,
  ): Promise<ApiResult<PartyListItem>>
  delete(partyId: string, type: PartyType, tenantId?: string): Promise<ApiResult<undefined>>
}

/** 联系人操作与项目候选：联系人面板和弹窗按此接口复用公司/平台两套调用。 */
export interface PartyAccountOperations {
  openContact(
    partyId: string,
    type: PartyType,
    body: PartyContactPayload & { readonly name: string; readonly phone: string },
    tenantId?: string,
  ): Promise<ApiResult<OpenPartyContactResult>>
  updateContact(
    partyId: string,
    type: PartyType,
    memberId: string,
    body: PartyContactPayload,
    tenantId?: string,
  ): Promise<ApiResult<{ readonly account: PartyAccount }>>
  setContactActive(
    partyId: string,
    type: PartyType,
    memberId: string,
    isActive: boolean,
    tenantId?: string,
  ): Promise<ApiResult<{ readonly account: PartyAccount }>>
  deleteContact(
    partyId: string,
    type: PartyType,
    memberId: string,
    tenantId?: string,
  ): Promise<ApiResult<undefined>>
  /** 平台侧不提供重置口令（随 F-90-3b）；页面按能力开关隐藏。 */
  resetPassword?(
    partyId: string,
    type: PartyType,
    memberId: string,
    tenantId?: string,
  ): Promise<ApiResult<{ readonly temporaryPassword: string }>>
  /** 表单项目候选：公司侧取当前公司全量项目；平台侧按显式目标公司取。 */
  listProjectOptions(tenantId?: string): Promise<ApiResult<readonly CompanyProjectOption[]>>
  /** 地区级联选项：公司侧取 `/company/party-regions`；平台侧取 `/platform/party-regions`。 */
  listRegions(
    parent?: string,
    signal?: AbortSignal,
  ): Promise<ApiResult<PartyRegionChildrenResponse>>
}

/** 公司侧默认适配器：与改造前的直接调用完全一致。 */
export function createCompanyPartiesPageApi(): PartiesPageApi {
  return {
    list: (params) =>
      listCompanyParties({
        type: params.type,
        search: params.search,
        page: params.page,
        pageSize: params.pageSize,
        ...(params.signal === undefined ? {} : { signal: params.signal }),
      }),
    detail: (partyId, type) => getCompanyPartyDetail(partyId, type),
    create: (payload) => createCompanyParty(payload),
    update: (partyId, type, payload) => updateCompanyParty(partyId, type, payload),
    delete: (partyId, type) => deleteCompanyParty(partyId, type),
    openContact: (partyId, type, body) => openPartyContact(partyId, type, body),
    updateContact: (partyId, type, memberId, body) =>
      updatePartyContact(partyId, type, memberId, body),
    setContactActive: (partyId, type, memberId, isActive) =>
      setPartyContactActive(partyId, type, memberId, isActive),
    deleteContact: (partyId, type, memberId) => deletePartyContact(partyId, type, memberId),
    resetPassword: (partyId, type, memberId) =>
      resetPartyContactPassword(partyId, type, memberId),
    listProjectOptions: () => listAllCompanyProjectOptions(),
    listRegions: (parent, signal) => listCompanyPartyRegions(parent, signal),
  }
}