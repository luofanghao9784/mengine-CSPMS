import { describe, expect, it } from "vitest"

import {
  buildLoginPathWithReturnTo,
  isSafeReturnToPath,
  readReturnToFromSearch,
  sanitizeReturnToPath,
} from "./return-to"

describe("returnTo 开放重定向防护", () => {
  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
  ])("反向：非法 returnTo %s 被拒绝", (value) => {
    expect(isSafeReturnToPath(value)).toBe(false)
    expect(sanitizeReturnToPath(value)).toBeNull()
    expect(readReturnToFromSearch(`?returnTo=${encodeURIComponent(value)}`)).toBeNull()
  })

  it("正向：合法站内路径 /projects/demo-pid-001/records 被接受", () => {
    const path = "/projects/demo-pid-001/records"
    expect(sanitizeReturnToPath(path)).toBe(path)
    expect(readReturnToFromSearch(`?returnTo=${encodeURIComponent(path)}`)).toBe(path)
  })

  it("受保护路径跳转登录时附带 returnTo", () => {
    expect(buildLoginPathWithReturnTo("/projects/demo-pid-001/records")).toBe(
      "/login?returnTo=%2Fprojects%2Fdemo-pid-001%2Frecords",
    )
  })
})