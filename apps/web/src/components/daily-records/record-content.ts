import type { FormDialogValues } from "@/components/form-dialog"

import type { RecordRowArrayDef, RecordSubTypeDef } from "./catalog"

export interface RecordArrayRow {
  readonly type: string
  readonly count: string
}

export type RecordArrayRows = Readonly<Record<string, readonly RecordArrayRow[]>>

export function createEmptyValues(subType: RecordSubTypeDef, recordDate: string): FormDialogValues {
  const values: FormDialogValues = { recordDate }
  for (const field of subType.fields) {
    values[field.id] =
      field.type === "boolean" ? String(field.defaultBoolean ?? true) : ""
  }
  return values
}

export function createEmptyArrayRows(
  subType: RecordSubTypeDef,
): Record<string, RecordArrayRow[]> {
  const rows: Record<string, RecordArrayRow[]> = {}
  for (const definition of subType.rowArrays ?? []) {
    rows[definition.id] = []
  }
  return rows
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : ""
}

export function valuesFromContent(
  subType: RecordSubTypeDef,
  content: Readonly<Record<string, unknown>>,
): { values: FormDialogValues; arrays: Record<string, RecordArrayRow[]> } {
  const values: FormDialogValues = {}
  for (const field of subType.fields) {
    if (field.type === "boolean") {
      values[field.id] = content[field.id] === true ? "true" : "false"
    } else {
      values[field.id] = stringOf(content[field.id])
    }
  }
  const arrays: Record<string, RecordArrayRow[]> = {}
  for (const definition of subType.rowArrays ?? []) {
    const raw = content[definition.id]
    arrays[definition.id] = Array.isArray(raw)
      ? raw.map((item) => {
        const row = typeof item === "object" && item !== null
          ? (item as Record<string, unknown>)
          : {}
        return {
          type: stringOf(row["type"]),
          count: typeof row["count"] === "number" ? String(row["count"]) : "",
        }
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

/** 把表单值整理成提交给后端的 content：字符串 trim，布尔转 boolean。 */
export function collectRecordContent(
  subType: RecordSubTypeDef,
  values: FormDialogValues,
  arrays: RecordArrayRows,
): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const field of subType.fields) {
    if (field.type === "boolean") {
      const parsed = booleanFromValue(values[field.id])
      if (parsed !== undefined) content[field.id] = parsed
      continue
    }
    const value = (values[field.id] ?? "").trim()
    if (value.length > 0 || field.required) {
      content[field.id] = value
    }
  }
  for (const definition of subType.rowArrays ?? []) {
    content[definition.id] = (arrays[definition.id] ?? []).map((row) => ({
      type: row.type.trim(),
      count: row.count.trim() === "" ? 0 : Number(row.count),
    }))
  }
  return content
}

function charLength(value: string): number {
  return [...value].length
}

function validateRows(
  definition: RecordRowArrayDef,
  content: Record<string, unknown>,
): string | null {
  const raw = content[definition.id]
  if (raw === undefined) return null
  if (!Array.isArray(raw)) return `${definition.label}格式不正确`
  if (raw.length > definition.maxRows) {
    return `${definition.label}最多 ${definition.maxRows} 行`
  }
  for (const item of raw) {
    const row = typeof item === "object" && item !== null
      ? (item as Record<string, unknown>)
      : {};
    const type = typeof row["type"] === "string" ? row["type"].trim() : ""
    if (type.length === 0) return `${definition.label}的${definition.typeLabel}不能为空`
    if (charLength(type) > 500) return `${definition.label}的${definition.typeLabel}不能超过 500 字`
    const count = row["count"]
    if (
      typeof count !== "number"
      || !Number.isInteger(count)
      || count < 0
      || count > 9999
    ) {
      return `${definition.label}的${definition.countLabel}须为 0～9999 的整数`
    }
  }
  return null
}

/** 与后端一致的前端校验；返回第一条错误文案，空字符串表示通过。 */
export function validateRecordContent(
  subType: RecordSubTypeDef,
  content: Readonly<Record<string, unknown>>,
): string | null {
  for (const field of subType.fields) {
    if (field.type === "boolean") {
      if (typeof content[field.id] !== "boolean") {
        return `请选择${field.label}`
      }
      continue
    }
    const value = stringOf(content[field.id]).trim()
    if (field.required && value.length === 0) {
      return `${field.label}不能为空`
    }
    if (field.maxLength !== undefined && charLength(value) > field.maxLength) {
      return `${field.label}不能超过 ${field.maxLength} 字`
    }
  }
  if (
    subType.code === "environment"
    && content["weatherOk"] === false
    && stringOf(content["impactReason"]).trim().length === 0
  ) {
    return "天气影响施工时必须填写影响原因"
  }
  for (const definition of subType.rowArrays ?? []) {
    const error = validateRows(definition, content)
    if (error !== null) return error
  }
  return null
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

export function isValidRecordDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}