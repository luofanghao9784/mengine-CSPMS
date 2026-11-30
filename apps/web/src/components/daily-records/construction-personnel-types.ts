/** F-58 审查审核「施工人员管理」前端类型。 */

export interface ConstructionPersonnelItem {
  readonly id: string
  readonly sourceRecordId: string | null
  readonly position: string | null
  readonly name: string
  readonly phone: string | null
  readonly idCard: string | null
  readonly certName: string | null
  readonly certNo: string | null
  readonly validUntil: string | null
  readonly handlingStatus: string | null
  readonly leaveTime: string | null
  readonly canEdit: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ConstructionPersonnelList {
  readonly items: ConstructionPersonnelItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface ConstructionPersonnelListParams {
  readonly page: number
  readonly pageSize: number
}

export interface ConstructionPersonnelWriteInput {
  readonly position: string | null
  readonly name: string
  readonly phone: string | null
  readonly idCard: string | null
  readonly certName: string | null
  readonly certNo: string | null
  readonly validUntil: string | null
  readonly handlingStatus: string | null
  readonly leaveTime: string | null
}

export type ConstructionPersonnelResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface ConstructionPersonnelApi {
  list(
    projectId: string,
    params: ConstructionPersonnelListParams,
  ): Promise<ConstructionPersonnelResult<ConstructionPersonnelList>>
  update(
    projectId: string,
    personnelId: string,
    input: ConstructionPersonnelWriteInput,
  ): Promise<ConstructionPersonnelResult<ConstructionPersonnelItem>>
  batchDelete(
    projectId: string,
    ids: readonly string[],
  ): Promise<ConstructionPersonnelResult<{ readonly deleted: number }>>
}