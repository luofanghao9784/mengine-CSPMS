import type { FormDialogValues } from "@/components/form-dialog"

import type {
  RecordFieldDef,
  RecordFieldType,
  RecordSubTypeDef,
  RecordTableColumnDef,
  RecordTableFieldDef,
} from "./catalog"
import { emptyChecklistValue, parseChecklistValue } from "./fields/checklist-field"

export type RecordTableRow = Readonly<Record<string, string>>
export type RecordTableRows = Readonly<Record<string, readonly RecordTableRow[]>>

export function isTableField(field: RecordFieldDef): field is RecordTableFieldDef {
  return field.type === "table"
}

export function createEmptyValues(subType: RecordSubTypeDef, recordDate: string): FormDialogValues {
  const values: FormDialogValues = { recordDate }
  for (const field of subType.fields) {
    if (field.type === "table") continue
    if (field.type === "checklist") {
      values[field.id] = emptyChecklistValue(field.items)
      continue
    }
    values[field.id] =
      field.type === "boolean" && field.required
        ? String(field.defaultBoolean ?? true)
        : ""
  }
  return values
}

export function createEmptyTableRows(subType: RecordSubTypeDef): Record<string, RecordTableRow[]> {
  const rows: Record<string, RecordTableRow[]> = {}
  for (const field of subType.fields) {
    if (field.type === "table") rows[field.id] = []
  }
  return rows
}

function cellString(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") return String(value)
  return typeof value === "string" ? value : ""
}

export function valuesFromContent(
  subType: RecordSubTypeDef,
  content: Readonly<Record<string, unknown>>,
): { values: FormDialogValues; arrays: Record<string, RecordTableRow[]> } {
  const values: FormDialogValues = {}
  for (const field of subType.fields) {
    if (field.type === "table") continue
    if (field.type === "checklist") {
      const raw = content[field.id]
      const selections = Array.isArray(raw)
        ? raw.map((item) => (typeof item === "string" ? item : null))
        : field.items.map(() => null)
      values[field.id] = JSON.stringify(selections)
      continue
    }
    values[field.id] = cellString(content[field.id])
  }
  const arrays: Record<string, RecordTableRow[]> = {}
  for (const field of subType.fields) {
    if (field.type !== "table") continue
    const raw = content[field.id]
    arrays[field.id] = Array.isArray(raw)
      ? raw.map((item) => {
        const row = typeof item === "object" && item !== null
          ? (item as Record<string, unknown>)
          : {}
        return Object.fromEntries(
          field.columns.map((column) => [column.id, cellString(row[column.id])]),
        )
      })
      : []
  }
  return { values, arrays }
}

function booleanFromValue(value: string | undefined): boolean | undefined {
  if (value === "true") return true
  if (value === "false") return false
  return undefined
}

function collectCell(column: RecordTableColumnDef, raw: string | undefined): unknown {
  const value = (raw ?? "").trim()
  if (column.type === "boolean") return booleanFromValue(value) ?? false
  if (column.type === "integer") return value.length === 0 ? 0 : Number(value)
  return value
}

/** 把表单值整理成提交给后端的 content：字符串 trim，布尔转 boolean，表格转对象数组。 */
export function collectRecordContent(
  subType: RecordSubTypeDef,
  values: FormDialogValues,
  arrays: RecordTableRows,
): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const field of subType.fields) {
    if (field.type === "table") {
      content[field.id] = (arrays[field.id] ?? []).map((row) =>
        Object.fromEntries(
          field.columns.map((column) => [column.id, collectCell(column, row[column.id])]),
        ),
      )
      continue
    }
    if (field.type === "boolean") {
      const parsed = booleanFromValue(values[field.id])
      if (parsed !== undefined) content[field.id] = parsed
      continue
    }
    if (field.type === "checklist") {
      content[field.id] = parseChecklistValue(values[field.id] ?? "", field.items)
      continue
    }
    const value = (values[field.id] ?? "").trim()
    if (value.length === 0 && !field.required) continue
    content[field.id] = field.type === "integer" && value.length > 0
      ? Number(value)
      : value
  }
  return content
}

function charLength(value: string): number {
  return [...value].length
}

const DECIMAL_PATTERN = /^\d{1,12}(\.\d{1,2})?$/u
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u

export function isValidRecordDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** 与后端一致：真实日期 + 00:00～23:59，按 UTC+8 本地时间理解，不做换算。 */
export function isValidRecordDateTime(value: string): boolean {
  if (!DATETIME_PATTERN.test(value)) return false
  const [datePart, timePart] = value.split("T")
  if (datePart === undefined || timePart === undefined) return false
  if (!isValidRecordDate(datePart)) return false
  const [hour, minute] = timePart.split(":").map(Number)
  return hour !== undefined && minute !== undefined
    && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59
}

interface ScalarRule {
  readonly type: RecordFieldType
  readonly label: string
  readonly required: boolean
  readonly maxLength?: number
  readonly options?: readonly { readonly value: string }[]
  readonly min?: number
  readonly max?: number
}

function validateScalar(rule: ScalarRule, raw: string): string | null {
  const value = raw.trim()
  if (rule.required && value.length === 0) return `${rule.label}不能为空`
  if (value.length === 0) return null
  if (rule.maxLength !== undefined && charLength(value) > rule.maxLength) {
    return `${rule.label}不能超过 ${rule.maxLength} 字`
  }
  switch (rule.type) {
    case "boolean":
      return value === "true" || value === "false" ? null : `请选择${rule.label}`
    case "select":
      return rule.options?.some((option) => option.value === value) === true
        ? null
        : `请选择${rule.label}`
    case "date":
      return isValidRecordDate(value) ? null : `${rule.label}不合法`
    case "datetime":
      return isValidRecordDateTime(value) ? null : `${rule.label}不合法`
    case "integer": {
      const number = Number(value)
      const min = rule.min ?? 0
      const max = rule.max ?? 999999
      return Number.isInteger(number) && number >= min && number <= max
        ? null
        : `${rule.label}须为 ${min}～${max} 的整数`
    }
    case "decimal":
      return DECIMAL_PATTERN.test(value) ? null : `${rule.label}须为非负数，最多 2 位小数`
    case "percent": {
      const number = Number(value)
      return DECIMAL_PATTERN.test(value) && number <= 100
        ? null
        : `${rule.label}须在 0～100 之间`
    }
    default:
      return null
  }
}

function validateTable(field: RecordTableFieldDef, content: Readonly<Record<string, unknown>>): string | null {
  const raw = content[field.id]
  if (raw === undefined) return field.required ? `${field.label}不能为空` : null
  if (!Array.isArray(raw)) return `${field.label}格式不正确`
  const maxRows = field.maxRows ?? 20
  if (raw.length > maxRows) return `${field.label}最多 ${maxRows} 行`
  if (field.required && raw.length === 0) return `${field.label}不能为空`
  for (const [index, item] of raw.entries()) {
    const row = typeof item === "object" && item !== null
      ? (item as Record<string, unknown>)
      : {}
    for (const column of field.columns) {
      const value = cellString(row[column.id])
      const error = validateScalar(
        {
          type: column.type,
          label: `${field.label}第 ${index + 1} 行${column.label}`,
          required: column.required === true,
          maxLength: column.maxLength,
          options: column.options,
          min: column.min ?? 0,
          max: column.max ?? 999999,
        },
        value,
      )
      if (error !== null) return error
    }
  }
  return null
}

function validateChecklist(
  field: Extract<RecordFieldDef, { type: "checklist" }>,
  content: Readonly<Record<string, unknown>>,
): string | null {
  const raw = content[field.id]
  if (raw === undefined) return field.required ? `${field.label}不能为空` : null
  if (!Array.isArray(raw) || raw.length !== field.items.length) {
    return `${field.label}须包含 ${field.items.length} 项`
  }
  for (const [index, item] of field.items.entries()) {
    const selected = raw[index]
    if (selected === null) continue
    if (typeof selected !== "string" || !item.options.includes(selected)) {
      return `${field.label}第 ${index + 1} 项选项不合法`
    }
  }
  return null
}

/** 与后端一致的前端校验；返回第一条错误文案，null 表示通过。 */
export function validateRecordContent(
  subType: RecordSubTypeDef,
  content: Readonly<Record<string, unknown>>,
): string | null {
  for (const field of subType.fields) {
    if (field.type === "table") {
      const error = validateTable(field, content)
      if (error !== null) return error
      continue
    }
    if (field.type === "checklist") {
      const error = validateChecklist(field, content)
      if (error !== null) return error
      continue
    }
    const error = validateScalar(
      {
        type: field.type,
        label: field.label,
        required: field.required,
        maxLength: "maxLength" in field ? field.maxLength : undefined,
        options: "options" in field ? field.options : undefined,
        min: field.type === "integer" ? field.min ?? 0 : undefined,
        max: field.type === "integer" ? field.max ?? 999999 : undefined,
      },
      cellString(content[field.id]),
    )
    if (error !== null) return error
  }
  return subType.validate?.(content) ?? null
}