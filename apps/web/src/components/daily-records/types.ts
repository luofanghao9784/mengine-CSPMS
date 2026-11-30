import type { DailyRecordStatus } from "./catalog"

export interface DailyRecordItem {
  readonly id: string
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
  /** 详情接口返回工程名称，用于联系单/通知单预览。 */
  readonly projectName?: string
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
  /** F-56 公共尾部；列表接口不返回，详情接口才有值。 */
  readonly contactForm?: NoticeContactFormRecord | null
  readonly notice?: NoticeContactFormRecord | null
}

export type NoticeContactFormKind = "contact_form" | "notice"
export type NoticeContactFormApprovalStatus = "pending" | "approved" | "rejected"

export interface NoticeContactFormValues {
  readonly processingTime: string
  readonly recipient: string | null
  readonly cc: string | null
  readonly reason: string
  readonly content: string | null
  readonly archive: boolean
  readonly isQuality: boolean
  readonly isSafety: boolean
}

export interface NoticeContactFormRecord extends NoticeContactFormValues {
  readonly id: string
  readonly approvalStatus: NoticeContactFormApprovalStatus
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
  /** F-56 公共尾部；null 表示不生成/删除，缺省表示修改时保持不变。 */
  readonly contactForm?: NoticeContactFormValues | null
  readonly notice?: NoticeContactFormValues | null
}

export type DailyRecordsResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface DailyRecordsApi {
  list(params: DailyRecordsListParams): Promise<DailyRecordsResult<DailyRecordsList>>
  /** F-56 编辑/查看前读取记录详情（含联系单/通知单）；旧调用方不实现时沿用列表行。 */
  get?(projectId: string, recordId: string): Promise<DailyRecordsResult<DailyRecordItem>>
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
  /** F-56 本项目参建单位名称，供联系单/通知单的发文对象与抄送单位建议。 */
  unitOptions?(projectId: string): Promise<DailyRecordsResult<readonly string[]>>
}

export interface HazardOption {
  readonly id: string
  readonly label: string
  readonly name: string
  readonly content: string
}