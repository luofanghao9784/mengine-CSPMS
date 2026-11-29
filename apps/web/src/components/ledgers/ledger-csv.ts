/** 台账 CSV 导出（我方口径，立达导出格式未获取）。 */

const BOM = "\uFEFF"

/** 含逗号、引号或换行的单元格用双引号包裹，内部双引号翻倍。 */
export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/u.test(value)) {
    return `"${value.replace(/"/gu, '""')}"`
  }
  return value
}

export function buildLedgerCsv(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const lines = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(","))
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