import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  SESSION_TOKEN_STORAGE_KEY,
  bootstrapTokenFromSession,
  clearToken,
  getToken,
  hasSessionStoredToken,
  setToken,
} from "./token-store"

const DEMO_TOKEN = "test-demo-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

describe("token-store：记住我与存储位置", () => {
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

  it("记住我关：仅内存，refresh 后 clear 丢失", () => {
    setToken(DEMO_TOKEN, false)
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(hasSessionStoredToken()).toBe(false)
    expect(sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull()

    clearToken()
    expect(getToken()).toBeNull()
  })

  it("记住我开：写入 sessionStorage，localStorage 无令牌", () => {
    setToken(DEMO_TOKEN, true)
    expect(getToken()).toBe(DEMO_TOKEN)
    expect(sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBe(DEMO_TOKEN)
    expect(localStorage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull()
    expect([...Array(localStorage.length)].every((_, index) => {
      const key = localStorage.key(index)
      return key === null || localStorage.getItem(key) !== DEMO_TOKEN
    })).toBe(true)
  })

  it("模块重建：bootstrap 从 sessionStorage 恢复", async () => {
    sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, DEMO_TOKEN)
    vi.resetModules()
    const reloaded = await import("./token-store")
    bootstrapTokenFromSession()
    expect(reloaded.getToken()).toBe(DEMO_TOKEN)
    vi.resetModules()
    await import("./token-store")
  })

  it("removeItem 抛异常时 clearToken 仍清空内存", () => {
    setToken(DEMO_TOKEN, true)
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })
    clearToken()
    expect(getToken()).toBeNull()
  })

  it("存储写满时 setItem 失败，登出仍清空内存", () => {
    setToken(DEMO_TOKEN, true)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError")
    })
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY)
    })
    clearToken()
    expect(getToken()).toBeNull()
  })
})