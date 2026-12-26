import { type Formatting } from "@/components/daily-records/rich-field"
import type { DailyRecordStatus } from "./catalog"

export interface DailyRecordItem {
  formatting?: Formatting
  readonly id: string
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
  /** 详情接口返回工程名称，用于联系单/通知单预览。 */
  readonly projectName?: string
  readonly content: Readonly<Record<string, unknown>>
  readonly summary: string
  readonly status: DailyRecordStatus
  readonly hasApprovedForm?: boolean
  readonly pendingChange?: "correct" | "void" | null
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
  /** F-65 记录尾部上传文件 / 图片；列表接口不返回，详情接口才有值。 */
  readonly files?: readonly NoticeContactFormImage[]
  readonly images?: readonly NoticeContactFormImage[]
  /** F-65 水印内容；列表接口不返回。 */
  readonly watermark?: string | null
  /** F-71 表单专用上传；列表接口不返回，详情接口按字段代码分组。 */
  readonly formUploads?: Readonly<Record<string, readonly NoticeContactFormImage[]>>
}

export type NoticeContactFormKind = "contact_form" | "notice"
export type NoticeContactFormApprovalStatus = "pending" | "approved" | "rejected"

export interface NoticeContactFormValues {
  formatting?: Formatting
  readonly processingTime: string
  readonly recipient: string | null
  readonly cc: string | null
  readonly reason: string
  readonly content: string | null
  readonly archive: boolean
  readonly isQuality: boolean
  readonly isSafety: boolean
}

/** F-64 保存时携带的图片 id（保存后该单据应有的全部图片）。 */
export interface NoticeContactFormWriteValues extends NoticeContactFormValues {
  readonly imageIds?: readonly string[]
}

/** F-64 详情里的已保存图片；按上传时间升序。 */
export interface NoticeContactFormImage {
  readonly id: string
  readonly fileName: string
  readonly sizeBytes: number
  readonly createdAt: string
  /** F-68 已归档的尾部文件带出归档目录名（如「记录类 / 见证取样资料 / 见证取样…」）。 */
  readonly archiveFolderName?: string | null
}

/** F-65 记录尾部槽位：上传文件、上传图片。 */
export type RecordTailAttachmentSlot = "record_file" | "record_image"

/** F-71 表单专用上传槽位：上传文件、上传图片。 */
export type RecordFormUploadSlot = "form_file" | "form_image"

export interface NoticeContactFormRecord extends NoticeContactFormValues {
  readonly id: string
  readonly approvalStatus: NoticeContactFormApprovalStatus
  /** 旧接口/旧用例没有该字段时按空数组处理。 */
  readonly images?: readonly NoticeContactFormImage[]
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
  readonly view?: "reported" | "mineReturned"
  readonly page: number
  readonly pageSize: number
}

export type DailyRecordAction = "draft" | "submit"

export interface DailyRecordWriteInput {
  readonly expectedUpdatedAt?: string
  formatting?: Formatting
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
  readonly content: Readonly<Record<string, unknown>>
  readonly action: DailyRecordAction
  /** F-56 公共尾部；null 表示不生成/删除，缺省表示修改时保持不变。 */
  readonly contactForm?: NoticeContactFormWriteValues | null
  readonly notice?: NoticeContactFormWriteValues | null
  /** F-65 记录尾部；保存后应有的全部文件 / 图片 id，缺省表示不动。 */
  readonly fileIds?: readonly string[]
  readonly imageIds?: readonly string[]
  /** F-65 水印内容；缺省表示不动，空串按未填写保存。 */
  readonly watermark?: string | null
  /** F-71 表单专用上传；每个字段提交完整 id 列表，缺省表示全部保持。 */
  readonly formUploads?: Readonly<Record<string, readonly string[]>>
}

export type DailyRecordsResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

/** 预览图片走带令牌的 fetch 取 blob。 */
export type DailyRecordsBlobResult =
  | { readonly ok: true; readonly blob: Blob }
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
  /** F-64 上传单据图片到暂存；旧调用方不实现时表单隐藏「+」。 */
  uploadRecordAttachment?(
    projectId: string,
    kind: NoticeContactFormKind,
    file: File,
  ): Promise<DailyRecordsResult<NoticeContactFormImage>>
  /** F-64 删除本次编辑里尚未保存的暂存图片。 */
  deleteRecordAttachment?(projectId: string, imageId: string): Promise<DailyRecordsResult<null>>
  /** F-64 缩略图/大图预览（带令牌取 blob）。 */
  previewRecordAttachment?(
    projectId: string,
    imageId: string,
  ): Promise<DailyRecordsBlobResult>
  /** F-65 上传记录尾部文件 / 图片到暂存；旧调用方不实现时隐藏上传按钮。 */
  uploadRecordTailAttachment?(
    projectId: string,
    slot: RecordTailAttachmentSlot,
    file: File,
  ): Promise<DailyRecordsResult<NoticeContactFormImage>>
  /** F-65 下载记录附件（带令牌取 blob）。 */
  downloadRecordAttachment?(
    projectId: string,
    attachmentId: string,
  ): Promise<DailyRecordsBlobResult>
  /** F-71 上传表单专用文件 / 图片到暂存；旧调用方不实现时隐藏上传按钮。 */
  uploadRecordFormUploadAttachment?(
    projectId: string,
    slot: RecordFormUploadSlot,
    file: File,
  ): Promise<DailyRecordsResult<NoticeContactFormImage>>
}

export interface HazardOption {
  readonly id: string
  readonly label: string
  readonly name: string
  readonly content: string
}
