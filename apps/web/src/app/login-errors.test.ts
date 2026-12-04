import { describe, expect, it } from "vitest"

import { ApiError, NetworkError } from "@/lib/api/errors"

import { formatLoginErrorMessage } from "./login-errors"

describe("登录错误文案", () => {
  it("401 → 未能获取您的权限信息，请确认用户名或密码是否正确", () => {
    const error = new ApiError("x", { code: "INVALID_CREDENTIALS", status: 401, requestId: "r1" })
    expect(formatLoginErrorMessage(error)).toBe("未能获取您的权限信息，请确认用户名或密码是否正确")
  })

  it("403 → 账号已停用", () => {
    const error = new ApiError("x", { code: "ACCOUNT_DISABLED", status: 403, requestId: "r2" })
    expect(formatLoginErrorMessage(error)).toBe("账号已停用，请联系公司管理员")
  })

  it("403 NO_WORKSPACE → 未关联公司或项目", () => {
    const error = new ApiError("x", { code: "NO_WORKSPACE", status: 403, requestId: "r2b" })
    expect(formatLoginErrorMessage(error)).toBe("当前账号未关联公司或项目，无法登录，请联系管理员")
  })

  it("429：分钟数由 Retry-After 换算", () => {
    const error = new ApiError("x", {
      code: "LOGIN_RATE_LIMITED",
      status: 429,
      requestId: "r3",
      retryAfterSeconds: 150,
    })
    expect(formatLoginErrorMessage(error)).toBe("尝试次数过多，请 3 分钟后再试")
  })

  it("网络错误", () => {
    expect(formatLoginErrorMessage(new NetworkError("网络不可用", "offline"))).toBe("网络异常，请稍后重试")
  })
})