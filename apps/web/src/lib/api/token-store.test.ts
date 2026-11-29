import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  SESSION_TOKEN_STORAGE_KEY,
  TOKEN_STORAGE_KEY,
  bootstrapTokenFromStorage,
  clearToken,
  getRememberPersistHint,
  getToken,
  hasLocalStoredToken,
  hasSessionStoredToken,
  setToken,
} from "./token-store"

const DEMO_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"
const FAKE_PASSWORD = "test-password-123"

/** 遍历两种存储，确认没有任何键值包含口令。 */
function expectNoPasswordStored(): void {
  for (const storage of [localStorage, sessionStorage]) {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key === null) continue
      expect(storage.getItem(key)).not.toBe(FAKE_PASSWORD)
      expect(storage.getItem(key)).not.toContain(FAKE_PASSWORD)
    }
  }
}

describe("token-store：记住登录与存储位置", () => {
  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    clearToken()
  })

  afterEach(() => {
    clearToken()
    sessionStorage.clear()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it("不勾选：令牌写入 sessionStorage，localStorage 无令牌", () => {
    const outcome = setToken(DEMO_TOKEN, false)
    expect(outcome.persisted).toBe(true)
    expect(outcome.storage).toBe("session")
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(hasSessionStoredToken()).toBe(true)
    expect(hasLocalStoredToken()).toBe(false)
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()

    clearToken()
    expect(getToken()).toBeNull()
  })

  it("勾选：写入 localStorage，sessionStorage 无令牌", () => {
    const outcome = setToken(DEMO_TOKEN, true)
    expect(outcome.persisted).toBe(true)
    expect(outcome.storage).toBe("local")
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(hasLocalStoredToken()).toBe(true)
    expect(hasSessionStoredToken()).toBe(false)
  })

  it("存储里只有令牌，不存任何密码", () => {
    setToken(DEMO_TOKEN, true)
    expectNoPasswordStored()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)

    localStorage.clear()
    setToken(DEMO_TOKEN, false)
    expectNoPasswordStored()
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
  })

  it("模块重建：从 localStorage 恢复记住登录的令牌", async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, DEMO_TOKEN)
    vi.resetModules()
    const reloaded = await import("./token-store")
    // 模块加载时已自动恢复；显式再调用一次也必须保持同一结果。
    bootstrapTokenFromStorage()
    expect(reloaded.getToken()).toBe(DEMO_TOKEN)
    vi.resetModules()
    await import("./token-store")
  })

  it("模块重建：不勾选时从 sessionStorage 恢复令牌", async () => {
    const outcome = setToken(DEMO_TOKEN, false)
    expect(outcome.storage).toBe("session")
    vi.resetModules()
    const reloaded = await import("./token-store")
    bootstrapTokenFromStorage()
    expect(reloaded.getToken()).toBe(DEMO_TOKEN)
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    vi.resetModules()
    await import("./token-store")
  })

  it("模块重建：兼容旧版 sessionStorage 里的令牌", async () => {
    sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, DEMO_TOKEN)
    vi.resetModules()
    const reloaded = await import("./token-store")
    expect(reloaded.getToken()).toBe(DEMO_TOKEN)
    vi.resetModules()
    await import("./token-store")
  })

  it("clearToken 同时清空 localStorage 与 sessionStorage", () => {
    setToken(DEMO_TOKEN, true)
    sessionStorage.setItem(TOKEN_STORAGE_KEY, DEMO_TOKEN)

    const outcome = clearToken()

    expect(outcome.cleared).toBe(true)
    expect(getToken()).toBeNull()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })

  it("getItem 失败：返回不可用且两种存储的探测都为 false", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("SecurityError")
    })
    expect(hasLocalStoredToken()).toBe(false)
    expect(hasSessionStoredToken()).toBe(false)
  })

  it("localStorage 写入失败：记住登录退化为 sessionStorage 并暴露提示状态", () => {
    const originalSetItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (this === localStorage) {
        throw new DOMException("QuotaExceededError")
      }
      originalSetItem.call(this, key, value)
    })
    const outcome = setToken(DEMO_TOKEN, true)
    expect(outcome.persisted).toBe(true)
    expect(outcome.storage).toBe("session")
    expect(outcome.storageIssue).toBe("local_write_failed")
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(getRememberPersistHint()?.kind).toBe("remember_not_persisted")
  })

  it("两种存储都写入失败：记住登录只放内存并暴露提示状态", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })
    const outcome = setToken(DEMO_TOKEN, true)
    expect(outcome.persisted).toBe(false)
    expect(outcome.storage).toBe("memory")
    expect(outcome.storageIssue).toBe("session_write_failed")
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(getRememberPersistHint()?.kind).toBe("remember_not_persisted")
  })

  it("不勾选且 sessionStorage 写入失败：只放内存并暴露提示状态", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })
    const outcome = setToken(DEMO_TOKEN, false)
    expect(outcome.persisted).toBe(false)
    expect(outcome.storage).toBe("memory")
    expect(outcome.storageIssue).toBe("session_write_failed")
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(getRememberPersistHint()?.kind).toBe("remember_not_persisted")
  })

  it("removeItem 失败：内存仍清空并返回 storageIssue", () => {
    setToken(DEMO_TOKEN, true)
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })
    const outcome = clearToken()
    expect(getToken()).toBeNull()
    expect(outcome.cleared).toBe(false)
    expect(outcome.storageIssue).toBe("local_remove_failed")
  })

  it("存储写满导致写入失败后，登出仍清空内存", () => {
    setToken(DEMO_TOKEN, true)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })
    clearToken()
    expect(getToken()).toBeNull()
  })
})