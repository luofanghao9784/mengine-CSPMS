import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  resetUnauthorizedNotificationForTests,
  setUnauthorizedHandler,
  type UnauthorizedNotification,
} from "@/lib/api/client"
import { clearToken, getToken, setToken } from "@/lib/api/token-store"

import {
  createPlatformKnowledgeApi,
  parsePlatformKnowledgeFileName,
} from "./platform-knowledge-api"

const TOKEN = "test-platform-knowledge-jwt-0123456789"
const FILE_ID = "11111111-2222-4333-8444-555555555555"

function unauthorizedResponse(): Response {
  return new Response(
    JSON.stringify({
      code: "UNAUTHENTICATED",
      message: "登录已失效（测试）",
      requestId: "req-platform-knowledge-401",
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

describe("platform-knowledge-api", () => {
  it("列表请求走 /platform/knowledge 且不带 X-Tenant-Id，筛选参数完整", async () => {
    setToken(TOKEN, false)
    const request = vi.fn().mockResolvedValue({
      ok: true,
      data: { items: [], total: 0, page: 2, pageSize: 10 },
    })
    const api = createPlatformKnowledgeApi({ request })

    await api.listFiles({
      folder: "kb270",
      from: "2026-03-01",
      to: "2026-03-02",
      keyword: " 国标 ",
      page: 2,
      pageSize: 10,
    })

    expect(request).toHaveBeenCalledTimes(1)
    const [path, init] = request.mock.calls[0] as [string, { signal?: AbortSignal }]
    expect(path).toContain("/platform/knowledge/files?")
    expect(path).toContain("folder=kb270")
    expect(path).toContain("from=2026-03-01")
    expect(path).toContain("to=2026-03-02")
    expect(path).toContain("keyword=%E5%9B%BD%E6%A0%87")
    expect(path).toContain("page=2")
    expect(path).toContain("pageSize=10")
    expect(init.signal).toBeUndefined()
  })

  it("上传 401：未授权回调一次，仍返回原错误结构，请求不带租户头", async () => {
    setToken(TOKEN, false)
    const handler = captureHandler()
    const fetchImpl = vi.fn().mockResolvedValue(unauthorizedResponse())
    const api = createPlatformKnowledgeApi({ fetchImpl })
    const formData = new FormData()

    const result = await api.upload(formData)

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler.mock.calls[0]?.[0]).toEqual({ hadToken: true })
    expect(result).toEqual({ ok: false, error: { message: "登录已失效（测试）" } })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("/platform/knowledge/files")
    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(headers["X-Tenant-Id"]).toBeUndefined()
    expect(getToken()).toBeNull()
  })

  it("下载 401：未授权回调一次，仍返回原错误结构", async () => {
    setToken(TOKEN, false)
    const handler = captureHandler()
    const fetchImpl = vi.fn().mockResolvedValue(unauthorizedResponse())
    const api = createPlatformKnowledgeApi({ fetchImpl })

    const result = await api.download(FILE_ID)

    expect(handler).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ ok: false, error: { message: "登录已失效（测试）" } })
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(
      `/platform/knowledge/files/${FILE_ID}/download`,
    )
    expect(getToken()).toBeNull()
  })

  it("上传/下载/删除失败且响应无服务端 message 时使用场景兜底文案", async () => {
    setToken(TOKEN, false)
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(null, { status: 500 }))
    const api = createPlatformKnowledgeApi({ fetchImpl })

    await expect(api.upload(new FormData())).resolves.toEqual({
      ok: false,
      error: { message: "上传失败" },
    })
    await expect(api.download(FILE_ID)).resolves.toEqual({
      ok: false,
      error: { message: "下载失败！" },
    })

    const request = vi.fn().mockResolvedValue({ ok: false, error: { message: "请求失败" } })
    const removeApi = createPlatformKnowledgeApi({ request })
    await expect(removeApi.remove(FILE_ID)).resolves.toEqual({
      ok: false,
      error: { message: "删除失败" },
    })
  })

  it("Content-Disposition 文件名解析支持 RFC 5987 与 ASCII 回退", () => {
    expect(
      parsePlatformKnowledgeFileName("attachment; filename=\"demo.pdf\"; filename*=UTF-8''%E5%9B%BD%E6%A0%87.pdf"),
    ).toBe("国标.pdf")
    expect(parsePlatformKnowledgeFileName("attachment; filename=\"demo.pdf\"")).toBe("demo.pdf")
    expect(parsePlatformKnowledgeFileName(null)).toBeUndefined()
  })
})