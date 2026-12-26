import { describe, expect, it } from "vitest"

import {
  formatSupervisionFeeProgress,
  parseSupervisionFeeProgressInput,
  supervisionFeeProgressEquals,
  supervisionFeeProgressInputValue,
} from "./supervision-fee-progress"

describe("监理费进度款：显示与输入换算（十进制字符串）", () => {
  it("金额显示人民币符号、千分位与两位小数，空值显示破折号", () => {
    expect(formatSupervisionFeeProgress("1234567.5")).toBe("¥1,234,567.50")
    expect(formatSupervisionFeeProgress("1234.50")).toBe("¥1,234.50")
    expect(formatSupervisionFeeProgress("1234567.50")).toBe("¥1,234,567.50")
    expect(formatSupervisionFeeProgress("1234567.00")).toBe("¥1,234,567.00")
    expect(formatSupervisionFeeProgress("0.00")).toBe("¥0.00")
    expect(formatSupervisionFeeProgress("0.50")).toBe("¥0.50")
    expect(formatSupervisionFeeProgress("999999999999.99")).toBe("¥999,999,999,999.99")
    expect(formatSupervisionFeeProgress(null)).toBe("—")
  })

  it("输入框规范化文本：不带千分位，去掉多余末尾 0", () => {
    expect(supervisionFeeProgressInputValue("1234567.50")).toBe("1234567.5")
    expect(supervisionFeeProgressInputValue("0.00")).toBe("0")
    expect(supervisionFeeProgressInputValue("000123.40")).toBe("123.4")
    expect(supervisionFeeProgressInputValue(null)).toBe("0")
  })

  it("解析合法输入：空串按 0，去掉前导/末尾 0", () => {
    expect(parseSupervisionFeeProgressInput("")).toEqual({ ok: true, value: "0" })
    expect(parseSupervisionFeeProgressInput("0")).toEqual({ ok: true, value: "0" })
    expect(parseSupervisionFeeProgressInput("1234567.5")).toEqual({
      ok: true,
      value: "1234567.5",
    })
    expect(parseSupervisionFeeProgressInput("1234.50")).toEqual({ ok: true, value: "1234.5" })
    expect(parseSupervisionFeeProgressInput("00012.30")).toEqual({ ok: true, value: "12.3" })
    expect(parseSupervisionFeeProgressInput("999999999999.99")).toEqual({
      ok: true,
      value: "999999999999.99",
    })
  })

  it("拒绝非法输入：负数、超过 2 位小数、.5、5.、空白、指数、超上限", () => {
    for (const invalid of ["1.234", "-1", "abc", ".5", "5.", "1e3", "   ", "1000000000000"]) {
      expect(parseSupervisionFeeProgressInput(invalid).ok).toBe(false)
    }
  })

  it("等价判断：null 与 0 / 0.00 都视为 0", () => {
    expect(supervisionFeeProgressEquals(null, "0")).toBe(true)
    expect(supervisionFeeProgressEquals("0.00", "0")).toBe(true)
    expect(supervisionFeeProgressEquals("1234.50", "1234.5")).toBe(true)
    expect(supervisionFeeProgressEquals("1234.50", "1234.6")).toBe(false)
  })
})