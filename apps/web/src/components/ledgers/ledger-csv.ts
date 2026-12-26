/** 台账 CSV 导出（我方口径，立达导出格式未获取）。 */

const BOM = "\uFEFF"

const FORMULA_PREFIX = /^[=+\-@\t\r]/u
const NUMERIC = /^-?\d+(\.\d+)?$/u

/**
 * 含逗号、引号或换行的单元格用双引号包裹，内部双引号翻倍。
 * 以公式起始符开头的文本前置单引号，避免 Excel/WPS 当公式执行（CSV 公式注入）；
 * 纯数字（含负数、小数）不加前缀，保持负数金额原样。
 */
export function escapeCsvCell(value: string): string {
  const safeValue =
    FORMULA_PREFIX.test(value) && !NUMERIC.test(value) ? `'${value}` : value
  if (/[",\r\n]/u.test(safeValue)) {
    return `"${safeValue.replace(/"/gu, '""')}"`
  }
  return safeValue
}

export function buildLedgerCsv(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const lines = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(","))
  return BOM + lines.join("\r\n")
}

/**
 * F-62 表格型台账：前两行对齐立达 xlsx（标题行、工程名称行），
 * 第三行为逐字列名，其后为明细行；所有单元格沿用同一套防公式注入。
 */
export function buildLedgerTableCsv(
  title: string,
  projectName: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  projectLabel = "工程名称",
): string {
  const lines = [[title], [projectLabel, projectName], columns, ...rows].map((row, index) =>
    row.filter((_, col) => index < 2 || columns[col] !== "通知单编号").map(escapeCsvCell).join(","),
  )
  return BOM + lines.join("\r\n")
}

export function ledgerCsvFileName(name: string, now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  const date = shifted.toISOString().slice(0, 10).replace(/-/gu, "")
  const safeName = name.replace(/[\\/:*?"<>|]/gu, "_")
  return `${safeName}-${date}.csv`
}

/** 浏览器保存：令牌不参与，CSV 内容由已鉴权接口取回后在内存生成。 */
export function saveCsvFile(content: string, fileName: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.rel = "noopener"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}