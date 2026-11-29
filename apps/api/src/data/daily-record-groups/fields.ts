/**
 * F-40 每日记录字段类型的 zod 构造函数。
 *
 * 前后端口径见任务说明第 5 节：字段名、长度、必填与校验规则必须一致。
 * 后端始终按本文件独立校验，不信任前端。
 */

import { z } from 'zod';

export const TEXT_MAX_LENGTH = 500;
export const LONG_TEXT_MAX_LENGTH = 2000;
export const DEFAULT_TABLE_MAX_ROWS = 20;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/u;
const DECIMAL_PATTERN = /^\d{1,12}(\.\d{1,2})?$/u;

/** 真实日历日期；拒绝 2026-02-30 之类。 */
export function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * 真实日期 + 00:00～23:59，格式固定 `YYYY-MM-DDTHH:mm`。
 * 按 UTC+8 本地时间理解，不带时区、不做换算。
 */
export function isLocalDateTime(value: string): boolean {
  const match = DATETIME_PATTERN.exec(value);
  if (match === null) return false;
  const datePart = `${match[1]}-${match[2]}-${match[3]}`;
  if (!isCalendarDate(datePart)) return false;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

export function textField(options: { readonly maxLength?: number } = {}) {
  return z.string().trim().min(1).max(options.maxLength ?? TEXT_MAX_LENGTH);
}

export function optionalTextField(options: { readonly maxLength?: number } = {}) {
  return z.string().trim().max(options.maxLength ?? TEXT_MAX_LENGTH).optional();
}

export function longTextField() {
  return textField({ maxLength: LONG_TEXT_MAX_LENGTH });
}

export function optionalLongTextField() {
  return optionalTextField({ maxLength: LONG_TEXT_MAX_LENGTH });
}

export function booleanField(options: { readonly optional?: boolean } = {}) {
  return options.optional === true ? z.boolean().optional() : z.boolean();
}

export function selectField<const T extends readonly string[]>(values: T) {
  return z.enum(values);
}

export function dateField() {
  return z
    .string()
    .regex(DATE_PATTERN, '日期格式应为 YYYY-MM-DD')
    .refine(isCalendarDate, '日期不存在');
}

export function optionalDateField() {
  return dateField().optional();
}

export function datetimeField() {
  return z
    .string()
    .regex(DATETIME_PATTERN, '日期时间格式应为 YYYY-MM-DDTHH:mm')
    .refine(isLocalDateTime, '日期时间不存在');
}

export function optionalDatetimeField() {
  return datetimeField().optional();
}

export function integerField(
  options: { readonly min?: number; readonly max?: number } = {},
) {
  return z
    .number()
    .int()
    .min(options.min ?? 0)
    .max(options.max ?? 999_999);
}

export function decimalField() {
  return z.string().regex(DECIMAL_PATTERN, '金额须为非负数，最多 12 位整数与 2 位小数');
}

export function percentField() {
  return z
    .string()
    .regex(DECIMAL_PATTERN, '百分比须为非负数，最多 12 位整数与 2 位小数')
    .refine((value) => Number(value) <= 100, '百分比须在 0～100 之间');
}

export interface TableColumnModule {
  readonly id: string;
  readonly label: string;
  readonly schema: z.ZodType;
}

/**
 * 通用可加行表格：每行 strict 对象，按列定义校验；默认最多 20 行。
 * `required: false` 时整个数组可省略，等价于 F-37 的 labor / machines 写法。
 */
export function tableField(
  columns: readonly TableColumnModule[],
  options: { readonly maxRows?: number; readonly required?: boolean } = {},
) {
  const shape = Object.fromEntries(columns.map((column) => [column.id, column.schema]));
  const rowSchema = z.object(shape).strict();
  const rowArraySchema = z.array(rowSchema).max(options.maxRows ?? DEFAULT_TABLE_MAX_ROWS);
  return options.required === false ? rowArraySchema.optional() : rowArraySchema.min(1);
}