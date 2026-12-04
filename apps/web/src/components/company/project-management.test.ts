import { describe, expect, it } from "vitest"

import {
  PROJECT_COST_MAX_CENTS,
  formatProjectCostCents,
  parseProjectCostInput,
} from "./project-management"

describe("公司项目使用费用：元与整数分换算", () => {
  it("按元输入换算成整数分，不经过浮点", () => {
    expect(parseProjectCostInput("0.29")).toEqual({ ok: true, cents: 29 })
    expect(parseProjectCostInput("1234.5")).toEqual({ ok: true, cents: 123450 })
    expect(parseProjectCostInput("1234.50")).toEqual({ ok: true, cents: 123450 })
    expect(parseProjectCostInput("0")).toEqual({ ok: true, cents: 0 })
    expect(parseProjectCostInput("000.05")).toEqual({ ok: true, cents: 5 })
    expect(parseProjectCostInput("9999999999.99")).toEqual({
      ok: true,
      cents: PROJECT_COST_MAX_CENTS,
    })
  })

  it("空输入表示不填", () => {
    expect(parseProjectCostInput("")).toEqual({ ok: true, cents: null })
    expect(parseProjectCostInput("   ")).toEqual({ ok: true, cents: null })
  })

  it("负数、非数字、超过 2 位小数、超上限都拒绝", () => {
    expect(parseProjectCostInput("-1")).toMatchObject({ ok: false })
    expect(parseProjectCostInput("abc")).toMatchObject({ ok: false })
    expect(parseProjectCostInput("1.234")).toMatchObject({ ok: false })
    expect(parseProjectCostInput("1e3")).toMatchObject({ ok: false })
    expect(parseProjectCostInput("10000000000")).toMatchObject({ ok: false })
    expect(parseProjectCostInput("9999999999.999")).toMatchObject({ ok: false })
  })

  it("整数分回显为元：123450 显示 1234.5", () => {
    expect(formatProjectCostCents(123450)).toBe("1234.5")
    expect(formatProjectCostCents(29)).toBe("0.29")
    expect(formatProjectCostCents(0)).toBe("0")
    expect(formatProjectCostCents(100)).toBe("1")
    expect(formatProjectCostCents(5)).toBe("0.05")
    expect(formatProjectCostCents(PROJECT_COST_MAX_CENTS)).toBe("9999999999.99")
  })
})