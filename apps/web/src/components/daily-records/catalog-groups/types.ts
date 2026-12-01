/**
 * F-40 每日记录前端字段与分组类型（判别联合，按字段类型通用处理）。
 *
 * 与 `apps/api/src/data/daily-record-groups/` 的字段口径一致；
 * 后端仍按自己的 zod schema 独立校验。
 */

export type RecordFieldType =
  | "text"
  | "textarea"
  | "boolean"
  | "select"
  | "date"
  | "datetime"
  | "integer"
  | "decimal"
  | "percent"
  | "table"
  | "hazard"
  | "checklist"

export interface RecordSelectOption {
  readonly value: string
  readonly label: string
}

export interface RecordTableColumnDef {
  readonly id: string
  readonly label: string
  readonly type: Exclude<RecordFieldType, "table" | "hazard" | "checklist">
  readonly required?: boolean
  readonly maxLength?: number
  readonly options?: readonly RecordSelectOption[]
  readonly min?: number
  readonly max?: number
}

interface RecordFieldBase {
  readonly id: string
  readonly label: string
  readonly required: boolean
  readonly placeholder?: string
}

export interface RecordTextFieldDef extends RecordFieldBase {
  readonly type: "text"
  readonly maxLength?: number
}

export interface RecordTextareaFieldDef extends RecordFieldBase {
  readonly type: "textarea"
  readonly maxLength?: number
}

export interface RecordBooleanFieldDef extends RecordFieldBase {
  readonly type: "boolean"
  readonly defaultBoolean?: boolean
}

export interface RecordSelectFieldDef extends RecordFieldBase {
  readonly type: "select"
  readonly options: readonly RecordSelectOption[]
}

export interface RecordDateFieldDef extends RecordFieldBase {
  readonly type: "date"
}

export interface RecordDatetimeFieldDef extends RecordFieldBase {
  readonly type: "datetime"
}

export interface RecordIntegerFieldDef extends RecordFieldBase {
  readonly type: "integer"
  readonly min?: number
  readonly max?: number
}

export interface RecordDecimalFieldDef extends RecordFieldBase {
  readonly type: "decimal"
  /** 金额字段在控件后显示「元」。 */
  readonly currency?: boolean
}

export interface RecordPercentFieldDef extends RecordFieldBase {
  readonly type: "percent"
}

export interface RecordTableFieldDef extends RecordFieldBase {
  readonly type: "table"
  readonly columns: readonly RecordTableColumnDef[]
  readonly maxRows?: number
  readonly addLabel?: string
}

/** 危大工程下拉：选中后只读显示名称与内容，快照由服务端写入 content.hazardLabel。 */
export interface RecordHazardFieldDef extends RecordFieldBase {
  readonly type: "hazard"
}

export interface RecordChecklistItemDef {
  readonly title: string
  readonly options: readonly string[]
}

/** 固定题目、每题单选的检查清单；content 中按题目顺序存字符串或 null。 */
export interface RecordChecklistFieldDef extends RecordFieldBase {
  readonly type: "checklist"
  readonly items: readonly RecordChecklistItemDef[]
}

export type RecordFieldDef =
  | RecordTextFieldDef
  | RecordTextareaFieldDef
  | RecordBooleanFieldDef
  | RecordSelectFieldDef
  | RecordDateFieldDef
  | RecordDatetimeFieldDef
  | RecordIntegerFieldDef
  | RecordDecimalFieldDef
  | RecordPercentFieldDef
  | RecordTableFieldDef
  | RecordHazardFieldDef
  | RecordChecklistFieldDef

/**
 * F-70 记录公共尾部能力，与 `apps/api/src/data/daily-record-groups/types.ts` 同名同义。
 * `noticeForm` 同时控制工作联系单与通知单；未配置的子表单默认四项全有。
 */
export interface RecordTailCapability {
  readonly noticeForm: boolean
  readonly files: boolean
  readonly images: boolean
  readonly watermark: boolean
}

/**
 * F-71 子表单自带的命名上传框，与后端 `DailyRecordUploadField` 同名同义。
 * 每个框按钮文字都是「上传文件」，单框最多 3 个；前端不需要归档目录 id。
 */
export interface RecordUploadFieldDef {
  readonly code: string
  readonly label: string
  readonly kind: "file" | "image"
  readonly max: number
}

export interface RecordSubTypeDef {
  readonly code: string
  readonly label: string
  readonly fields: readonly RecordFieldDef[]
  /** 跨字段规则（如送样时间不得早于取样时间），与后端 superRefine 同步。 */
  readonly validate?: (content: Readonly<Record<string, unknown>>) => string | null
  /** F-70 尾部能力例外；缺省表示四项全有。 */
  readonly tail?: RecordTailCapability
  /** F-71 专用上传字段；缺省表示该子表单没有专用上传。 */
  readonly uploads?: readonly RecordUploadFieldDef[]
}

export interface RecordPendingSubTypeDef {
  readonly label: string
}

/** 不按通用记录表单渲染的独立页签（如「施工人员管理」）。 */
export interface RecordSpecialTabDef {
  readonly code: string
  readonly label: string
  /** 在该子类型页签之后插入；不填则排在全部记录子类型之后。 */
  readonly afterSubType?: string
}

export interface RecordGroupDef {
  readonly code: string
  readonly label: string
  readonly enabled: boolean
  readonly subTypes: readonly RecordSubTypeDef[]
  /** 独立页签，与记录子类型一起按顺序展示。 */
  readonly specialTabs?: readonly RecordSpecialTabDef[]
  /** 子类型页签末尾显示为禁用并标「待接入」。 */
  readonly pendingSubTypes?: readonly RecordPendingSubTypeDef[]
}