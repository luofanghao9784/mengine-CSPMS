import type { Tone } from "@/lib/status-tones"

export type HazardStatus = 0 | 1 | 2

export const HAZARD_STATUS_META: Readonly<
  Record<HazardStatus, { readonly label: string; readonly tone: Tone }>
> = {
  0: { label: "未进行", tone: "gray" },
  1: { label: "进行中", tone: "sky" },
  2: { label: "已完成", tone: "emerald" },
}

export const HAZARD_STATUS_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: "0", label: HAZARD_STATUS_META[0].label },
  { value: "1", label: HAZARD_STATUS_META[1].label },
  { value: "2", label: HAZARD_STATUS_META[2].label },
]

export interface HazardCategoryItem {
  readonly content: string
  readonly isSuperDanger: boolean
}

export interface HazardCategory {
  readonly value: number
  readonly name: string
  readonly items: readonly HazardCategoryItem[]
}

export interface HazardTypeList {
  readonly categories: readonly HazardCategory[]
}

export interface HazardSummary {
  readonly id: string
  readonly index: number
  readonly category: number
  readonly categoryName: string
  readonly content: string
  readonly part: string
  readonly declarationDate: string
  readonly isSuperDanger: boolean
  readonly status: HazardStatus
}

export interface HazardList {
  readonly items: readonly HazardSummary[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface HazardAttachment {
  readonly uploadItem: string
  readonly fileId: string
  readonly fileName: string
  readonly originalName: string
  readonly extension: string
  readonly sizeBytes: number
  readonly uploadedAt: string
}

export interface HazardDetail {
  readonly id: string
  readonly category: number
  readonly categoryName: string
  readonly content: string
  readonly part: string
  readonly isSuperDanger: boolean
  readonly description: string | null
  readonly constructionPlanName: string | null
  readonly approvalUnit: string | null
  readonly approvalTime: string | null
  readonly reviewer: string | null
  readonly auditConclusion: string | null
  readonly argumentSituation: string | null
  readonly reviewStatus: string | null
  readonly declarationDate: string
  readonly isPass: boolean | null
  readonly passingTime: string | null
  readonly status: HazardStatus
  readonly attachments: readonly HazardAttachment[]
  readonly createdAt: string
  readonly updatedAt: string
}

export interface HazardAttachmentInput {
  readonly uploadItem: string
  readonly documentFileId: string
}

export interface HazardPayload {
  readonly category: number
  readonly content: string
  readonly part: string
  readonly isSuperDanger: boolean
  readonly description: string | null
  readonly constructionPlanName: string | null
  readonly approvalUnit: string | null
  readonly approvalTime: string | null
  readonly reviewer: string | null
  readonly auditConclusion: string | null
  readonly argumentSituation: string | null
  readonly reviewStatus: string | null
  readonly declarationDate: string
  readonly isPass: boolean | null
  readonly passingTime: string | null
  readonly status: HazardStatus
  readonly attachments: readonly HazardAttachmentInput[]
}

export interface HazardListParams {
  readonly projectId: string
  readonly category?: number
  readonly page: number
  readonly pageSize: number
  readonly signal?: AbortSignal
}

export type HazardResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

export interface HazardUploadedFile {
  readonly id: string
  readonly uploadItem: string
  readonly fileName: string
  readonly originalName: string
  readonly extension: string
  readonly sizeBytes: number
  readonly uploadedAt: string
}

export interface HazardsApi {
  listTypes(projectId: string, signal?: AbortSignal): Promise<HazardResult<HazardTypeList>>
  list(params: HazardListParams): Promise<HazardResult<HazardList>>
  detail(projectId: string, hazardId: string, signal?: AbortSignal): Promise<HazardResult<HazardDetail>>
  create(projectId: string, payload: HazardPayload): Promise<HazardResult<HazardDetail>>
  update(projectId: string, hazardId: string, payload: HazardPayload): Promise<HazardResult<HazardDetail>>
  updateStatus(
    projectId: string,
    hazardId: string,
    status: HazardStatus,
  ): Promise<HazardResult<HazardDetail>>
  uploadAttachment(
    projectId: string,
    uploadItem: string,
    file: File,
  ): Promise<HazardResult<HazardUploadedFile>>
  /** F-52：取消/关闭/替换时删除本次上传但未保存的暂存文件。 */
  deleteUpload(projectId: string, fileId: string): Promise<HazardResult<void>>
}

export interface HazardUploadItemDef {
  readonly key: string
  /** 立达弹窗上传项名称。 */
  readonly label: string
  /** 立达目录未获取时为 false，界面显示「待接入」并禁用。 */
  readonly enabled: boolean
}

/** 立达危大弹窗 7 个上传项（顺序同立达）。 */
export const HAZARD_UPLOAD_ITEMS: readonly HazardUploadItemDef[] = [
  { key: "construction_plan", label: "专项施工方案上传", enabled: true },
  { key: "supervision_implementation_rules", label: "监理实施细则上传", enabled: true },
  { key: "supervision_review_comments", label: "监理审核意见上传", enabled: true },
  { key: "super_danger_review_conclusion", label: "超危大审查结论上传", enabled: true },
  { key: "expert_review", label: "专家论证意见", enabled: true },
  { key: "owner_review", label: "业主审核上传", enabled: false },
  { key: "conclusion_of_the_critical_review", label: "危大工程结论", enabled: false },
]

export function hazardUploadItemLabel(key: string): string {
  return HAZARD_UPLOAD_ITEMS.find((item) => item.key === key)?.label ?? key
}