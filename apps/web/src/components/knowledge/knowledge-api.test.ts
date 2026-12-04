import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  resetUnauthorizedNotificationForTests,
  setUnauthorizedHandler,
  type UnauthorizedNotification,
} from "@/lib/api/client"
import { clearToken, getToken, setToken } from "@/lib/api/token-store"

import { createKnowledgeApi } from "./knowledge-api"
import type { KnowledgeScope } from "./types"

const TOKEN = "test-knowledge-jwt-0123456789"
const OLD_TOKEN = "test-knowledge-jwt-old-0123456789"
const NEW_TOKEN = "test-knowledge-jwt-new-0123456789"
const FILE_ID = "11111111-2222-4333-8444-555555555555"
const COMPANY_SCOPE: KnowledgeScope = { kind: "company" }

function unauthorizedResponse(): Response {
  return new Response(
    JSON.stringify({
      code: "UNAUTHENTICATED",
      message: "登录已失效（测试）",
      requestId: "req-knowledge-401",
    }),
    { status: 401, headers: { "content-type": "application/json" } },
  )
}

function captureHandler(): ReturnType<typeof vi.fn<(notification: UnauthorizedNotification) => void>> {
  const handler = vi.fn<(notification: UnauthorizedNotification) => void>()
  setUnauthorizedHandler(handler)
  return handler
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearToken()
  resetUnauthorizedNotificationForTests()
  setUnauthorizedHandler(null)
})

afterEach(() => {
  vi.restoreAllMocks()
  clearToken()
  resetUnauthorizedNotificationForTests()
  setUnauthorizedHandler(null)
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe("knowledge-api 直连文件请求的 401 会话闭环", () => {
  it("上传 401：未授权回调调用一次且带 hadToken=true，仍返回原错误结构", async () => {
    setToken(TOKEN, false)
    const handler = captureHandler()
    const formData = new FormData()
    const fetchImpl = vi.fn().mockResolvedValue(unauthorizedResponse())
    const api = createKnowledgeApi({ fetchImpl })

    const result = await api.upload(COMPANY_SCOPE, formData)

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler.mock.calls[0]?.[0]).toEqual({ hadToken: true })
    expect(result).toEqual({ ok: false, error: { message: "登录已失效（测试）" } })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("/company/knowledge/files")
    expect(fetchImpl.mock.calls[0]?.[1]?.body).toBe(formData)
    expect(getToken()).toBeNull()
  })

  it("下载 401：未授权回调调用一次且带 hadToken=true，仍返回原错误结构", async () => {
    setToken(TOKEN, false)
    const handler = captureHandler()
    const fetchImpl = vi.fn().mockResolvedValue(unauthorizedResponse())
    const api = createKnowledgeApi({ fetchImpl })

    const result = await api.download(COMPANY_SCOPE, FILE_ID)

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler.mock.calls[0]?.[0]).toEqual({ hadToken: true })
    expect(result).toEqual({ ok: false, error: { message: "登录已失效（测试）" } })
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(`/files/${FILE_ID}/download`)
  })

  it("预览 401：未授权回调调用一次且带 hadToken=true，仍返回原错误结构", async () => {
    setToken(TOKEN, false)
    const handler = captureHandler()
    const fetchImpl = vi.fn().mockResolvedValue(unauthorizedResponse())
    const api = createKnowledgeApi({ fetchImpl })

    const result = await api.preview(COMPANY_SCOPE, FILE_ID)

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler.mock.calls[0]?.[0]).toEqual({ hadToken: true })
    expect(result).toEqual({ ok: false, error: { message: "登录已失效（测试）" } })
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(`/files/${FILE_ID}/preview`)
  })

  it("无令牌（未登录）时上传/下载/预览都不通知也不发请求", async () => {
    const handler = captureHandler()
    const fetchImpl = vi.fn()
    const api = createKnowledgeApi({ fetchImpl })

    const uploadResult = await api.upload(COMPANY_SCOPE, new FormData())
    const downloadResult = await api.download(COMPANY_SCOPE, FILE_ID)
    const previewResult = await api.preview(COMPANY_SCOPE, FILE_ID)

    expect(handler).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(uploadResult).toEqual({ ok: false, error: { message: "未登录" } })
    expect(downloadResult).toEqual({ ok: false, error: { message: "未登录" } })
    expect(previewResult).toEqual({ ok: false, error: { message: "未登录" } })
  })

  it("请求发出后令牌换代：旧代次 401 不清掉新令牌也不通知", async () => {
    setToken(OLD_TOKEN, false)
    const handler = captureHandler()
    let resolveResponse!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      resolveResponse = resolve
    })
    const fetchImpl = vi.fn().mockReturnValueOnce(pending)
    const api = createKnowledgeApi({ fetchImpl })

    const request = api.download(COMPANY_SCOPE, FILE_ID)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    setToken(NEW_TOKEN, false)
    resolveResponse(unauthorizedResponse())
    const result = await request

    expect(result.ok).toBe(false)
    expect(handler).not.toHaveBeenCalled()
    expect(getToken()).toBe(NEW_TOKEN)
  })

  it("上传/下载/删除失败且响应无服务端 message 时使用场景兜底文案", async () => {
    setToken(TOKEN, false)
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(null, { status: 500 }))
    const api = createKnowledgeApi({ fetchImpl })

    await expect(api.upload(COMPANY_SCOPE, new FormData())).resolves.toEqual({
      ok: false,
      error: { message: "上传失败" },
    })
    await expect(api.download(COMPANY_SCOPE, FILE_ID)).resolves.toEqual({
      ok: false,
      error: { message: "下载失败！" },
    })

    const request = vi.fn().mockResolvedValue({ ok: false, error: { message: "请求失败" } })
    const removeApi = createKnowledgeApi({ request })
    await expect(removeApi.remove(COMPANY_SCOPE, FILE_ID)).resolves.toEqual({
      ok: false,
      error: { message: "删除失败" },
    })
  })

  it("同一代次并发 401 只通知一次", async () => {
    setToken(TOKEN, false)
    const handler = captureHandler()
    const fetchImpl = vi.fn().mockImplementation(async () => unauthorizedResponse())
    const api = createKnowledgeApi({ fetchImpl })

    const results = await Promise.all([
      api.upload(COMPANY_SCOPE, new FormData()),
      api.download(COMPANY_SCOPE, FILE_ID),
      api.preview(COMPANY_SCOPE, FILE_ID),
    ])

    expect(results.every((result) => !result.ok)).toBe(true)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler.mock.calls[0]?.[0]).toEqual({ hadToken: true })
    expect(getToken()).toBeNull()
  })
})