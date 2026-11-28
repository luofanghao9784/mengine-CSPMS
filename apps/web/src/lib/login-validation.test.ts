import { describe, expect, it } from "vitest"

import {
  PASSWORD_MIN_LENGTH,
  PHONE_MAX_LENGTH,
  PHONE_MIN_LENGTH,
  validateLogin,
  validateLoginField,
  validatePassword,
  validatePhone,
} from "./login-validation"

describe("电话号校验", () => {
  it("正向：3 位、20 位两个边界都通过，中间长度也通过", () => {
    expect(validatePhone("000")).toBeUndefined()
    expect(validatePhone("00000000001")).toBeUndefined()
    expect(validatePhone("0".repeat(PHONE_MIN_LENGTH))).toBeUndefined()
    expect(validatePhone("0".repeat(PHONE_MAX_LENGTH))).toBeUndefined()
  })

  it("反向：空值、2 位、21 位分别给出对应提示", () => {
    expect(validatePhone("")).toBe("请输入电话号（3–20 位，不能含空格）")
    expect(validatePhone("00")).toBe("电话号至少 3 位")
    expect(validatePhone("0".repeat(PHONE_MAX_LENGTH + 1))).toBe("电话号最多 20 位")
  })

  it("反向：含空格（含全角空格与制表符）一律拒绝", () => {
    expect(validatePhone("000 000")).toBe("电话号不能包含空格")
    expect(validatePhone("000\u3000000")).toBe("电话号不能包含空格")
    expect(validatePhone("000\t000")).toBe("电话号不能包含空格")
  })

  it("反向：不按手机号规则收紧，座机号这类短号也合法", () => {
    expect(validatePhone("0100")).toBeUndefined()
  })
})

describe("密码校验", () => {
  it("正向：6 位边界通过，更长的也通过", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(6)
    expect(validatePassword("test12")).toBeUndefined()
    expect(validatePassword("test-1234")).toBeUndefined()
  })

  it("反向：空值与 5 位分别给出对应提示", () => {
    expect(validatePassword("")).toBe("请输入密码（至少 6 位）")
    expect(validatePassword("test1")).toBe("密码至少 6 位")
  })
})

describe("组合校验", () => {
  it("正向：两个字段都合法时返回空对象", () => {
    expect(validateLogin({ phone: "00000000001", password: "test-1234" })).toEqual({})
  })

  it("反向：两个字段都非法时同时返回两条提示，只针对具体字段", () => {
    expect(validateLogin({ phone: "", password: "" })).toEqual({
      phone: "请输入电话号（3–20 位，不能含空格）",
      password: "请输入密码（至少 6 位）",
    })
  })

  it("反向：单个字段校验按字段名分派，不会串用规则", () => {
    expect(validateLoginField("phone", "00")).toBe("电话号至少 3 位")
    expect(validateLoginField("password", "00")).toBe("密码至少 6 位")
    expect(validateLoginField("phone", "000")).toBeUndefined()
    expect(validateLoginField("password", "000")).toBe("密码至少 6 位")
    expect(validateLoginField("password", "000000")).toBeUndefined()
  })
})
