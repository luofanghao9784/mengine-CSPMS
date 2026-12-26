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
