import type { DailyRecordStatus } from "./catalog"

export interface DailyRecordItem {
  readonly id: string
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
  readonly content: Readonly<Record<string, unknown>>
  readonly summary: string
  readonly status: DailyRecordStatus
  readonly createdByUserId: string
  readonly createdByName: string
  readonly createdByMe: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly submittedAt: string | null
  readonly decidedAt: string | null
  readonly decidedByUserId: string | null
  readonly returnReason: string | null
}

export interface DailyRecordsList {
  readonly items: DailyRecordItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface DailyRecordsListParams {
  readonly projectId: string
  readonly groupCode: string
  readonly subType?: string
  readonly from?: string
  readonly to?: string
  readonly status?: DailyRecordStatus
  readonly page: number
  readonly pageSize: number
}

export type DailyRecordAction = "draft" | "submit"

export interface DailyRecordWriteInput {
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
  readonly content: Readonly<Record<string, unknown>>
  readonly action: DailyRecordAction
}

export type DailyRecordsResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface DailyRecordsApi {
  list(params: DailyRecordsListParams): Promise<DailyRecordsResult<DailyRecordsList>>
  create(projectId: string, input: DailyRecordWriteInput): Promise<DailyRecordsResult<DailyRecordItem>>
  update(
    projectId: string,
    recordId: string,
    input: DailyRecordWriteInput,
  ): Promise<DailyRecordsResult<DailyRecordItem>>
  batchDelete(projectId: string, ids: readonly string[]): Promise<DailyRecordsResult<null>>
  /** F-53 危大工程下拉；旧调用方不实现时页面按「暂无危大工程」处理。 */
  hazardOptions?(projectId: string): Promise<DailyRecordsResult<readonly HazardOption[]>>
  /** F-53 本项目施工单位建议名称；旧调用方不实现时不显示建议。 */
  contractorOptions?(projectId: string): Promise<DailyRecordsResult<readonly string[]>>
}

export interface HazardOption {
  readonly id: string
  readonly label: string
  readonly name: string
  readonly content: string
}