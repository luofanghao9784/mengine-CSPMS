import { afterEach, describe, expect, it, vi } from "vitest"

import { consumeLoginNotice, LOGIN_NOTICE_STORAGE_KEY, persistLoginNotice } from "./login-notice"

describe("login-notice", () => {
  afterEach(() => {
    window.sessionStorage.clear()
    vi.restoreAllMocks()
  })

  it("正向：写入后可读出并清除", () => {
    persistLoginNotice("测试-提示（演示）")
    expect(consumeLoginNotice()).toBe("测试-提示（演示）")
    expect(window.sessionStorage.getItem(LOGIN_NOTICE_STORAGE_KEY)).toBeNull()
  })

  it("反向：读取失败时上报且不抛出", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("SecurityError")
    })
    expect(consumeLoginNotice()).toBeUndefined()
    expect(errorSpy).toHaveBeenCalled()
  })
})