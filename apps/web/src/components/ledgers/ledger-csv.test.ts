import { describe, expect, it } from "vitest"

import { buildLedgerCsv, escapeCsvCell } from "./ledger-csv"

describe("escapeCsvCell 公式注入防护", () => {
  it.each([
    "=1+1",
    "+1",
    "@SUM(A1)",
    "-cmd",
    "\t=1",
  ])("对以公式起始符开头的 %j 前置单引号", (value) => {
    expect(escapeCsvCell(value)).toBe(`'${value}`)
  })

  it.each([
    ["-3", "-3"],
    ["-12.50", "-12.50"],
    ["0", "0"],
    ["普通中文", "普通中文"],
  ])("纯数字与普通文本 %j 保持不变", (value, expected) => {
    expect(escapeCsvCell(value)).toBe(expected)
  })

  it("公式单元格含逗号和引号时，前缀后仍正确加引号并翻倍内部引号", () => {
    expect(escapeCsvCell('=1,"a"')).toBe(`"'=1,""a"""`)
  })

  it("表头同样经过公式注入防护", () => {
    const csv = buildLedgerCsv(["+恶意表头"], [["普通值"]])
    expect(csv).toBe("\uFEFF'+恶意表头\r\n普通值")
  })
})