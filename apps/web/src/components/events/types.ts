/** F-59 事件提醒前端类型与接口适配器。 */

export type EventNoticeContactFormKind = "notice" | "contact_form"

export type EventSourceKind =
  | EventNoticeContactFormKind
  | "inspection_quality"
  | "inspection_safety"
  | "acceptance_inspection_lot"
  | "acceptance_safety"
  | "check_external"

/** 立达口径：0 未处理、1 已完成、2 未通过。 */
export type ProjectEventStatus = 0 | 1 | 2

export type ProjectEventFilter = "all" | "pending" | "handled" | "open" | "overdue" | "waiting" | "review" | "direct" | "dispatch" | "monitor"

export interface EventSourceForm {
  readonly kind: EventNoticeContactFormKind
  readonly processingTime: string
  readonly recipient: string | null
  readonly cc: string | null
  readonly reason: string
  readonly content: string | null
  readonly archive: boolean
  readonly isQuality: boolean
  readonly isSafety: boolean
}

/** 记录来源只回定位信息，不返回整条记录内容。 */
export interface EventSourceRecord {
  readonly kind: "record"
  readonly groupCode: string
  readonly subType: string
  readonly recordDate: string
}

export type EventSource = EventSourceForm | EventSourceRecord

export type EventAttachmentKind = "reply_file" | "image"

/** 列表「回复文件」列只回 id 与文件名。 */
export interface EventReplyFileItem {
  readonly id: string
  readonly fileName: string
}

export interface EventImageItem {
  readonly id: string
  readonly fileName: string
  readonly sizeBytes: number
  readonly mimeType: string
  readonly uploadedAt: string
}

export interface EventAttachmentItem {
  readonly id: string
  readonly kind: EventAttachmentKind
  readonly fileName: string
  readonly sizeBytes: number
  readonly mimeType: string
  readonly uploadedAt: string
}

export interface RectificationReply {
  readonly id: string
  readonly author: string
  readonly at: string
  readonly content: string
  readonly passed: boolean | null
  readonly reviewer: string | null
  readonly reviewedAt: string | null
  readonly review: string | null
}

export interface ContractorNotice {
  readonly assignedBy?: string | null
  readonly id: string
  readonly reason: string
  readonly content: string | null
  readonly assignedAt: string
  readonly dueAt: string
  readonly overdue: boolean
  readonly status: ProjectEventStatus
  readonly replies: readonly RectificationReply[]
}

export interface ProjectEventItem {
  readonly originator?: string | null
  readonly supervisor?: string | null
  readonly completedBy?: string | null
  readonly approvedBy?: string | null
  readonly approvedAt?: string | null
  readonly recordId?: string | null
  readonly contractor?: string | null
  readonly assignedBy?: string | null
  readonly assignedAt?: string | null
  readonly awaitingReview?: boolean
  readonly overdue?: boolean
  readonly hazardPart?: string | null
  readonly id: string
  readonly name: string
  readonly content: string | null
  readonly isQuality: boolean
  readonly isSafety: boolean
  readonly status: ProjectEventStatus
  readonly sourceKind: EventSourceKind
  readonly sourceId: string
  readonly draftConclusion: string | null
  readonly completedAt: string | null
  readonly createdAt: string
  readonly submittedAt: string
  readonly dueAt: string
  readonly projectName: string
  readonly source: EventSource
  /** F-63 回复文件（列表列与详情回显）。 */
  readonly replyFiles: EventReplyFileItem[]
}

export interface ProjectEventRecordItem {
  readonly id: string
  readonly conclusion: string
  readonly passed: boolean
  readonly handledByUserId: string
  readonly handledByName: string
  readonly handledAt: string
}

export interface ProjectEventDetail extends ProjectEventItem {
  readonly records: ProjectEventRecordItem[]
  readonly replies?: readonly RectificationReply[]
  readonly recipients?: readonly { id: string; name: string }[]
  readonly currentUserName: string
  /** F-63 图片卡片墙：带 id、文件名、大小、上传时间。 */
  readonly images: EventImageItem[]
}

export interface ProjectEventList {
  readonly items: ProjectEventItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface ProjectEventListParams {
  readonly date?: string
  readonly filter: ProjectEventFilter
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export interface HandleEventPayload {
  readonly replyId?: string
  readonly conclusion: string
  readonly passed?: boolean
  readonly draft: boolean
}

export type EventsResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export type EventsBlobResult =
  | { readonly ok: true; readonly blob: Blob }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface EventsApi {
  list(projectId: string, params: ProjectEventListParams): Promise<EventsResult<ProjectEventList>>
  get(projectId: string, eventId: string): Promise<EventsResult<ProjectEventDetail>>
  updateType(
    projectId: string,
    eventId: string,
    payload: { readonly isQuality: boolean; readonly isSafety: boolean },
  ): Promise<EventsResult<ProjectEventItem>>
  handle(
    projectId: string,
    eventId: string,
    payload: HandleEventPayload,
  ): Promise<EventsResult<{ readonly id: string; readonly status: ProjectEventStatus }>>
  uploadAttachment(
    projectId: string,
    eventId: string,
    kind: EventAttachmentKind,
    file: File,
  ): Promise<EventsResult<EventAttachmentItem>>
  deleteAttachment(
    projectId: string,
    eventId: string,
    attachmentId: string,
  ): Promise<EventsResult<null>>
  downloadAttachment(
    projectId: string,
    eventId: string,
    attachmentId: string,
  ): Promise<EventsBlobResult>
  previewAttachment(
    projectId: string,
    eventId: string,
    attachmentId: string,
  ): Promise<EventsBlobResult>
}