import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useMemo } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ArchiveApi } from "@/components/archive/types"
import type { EventsApi } from "@/components/events/types"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "@/test/motion-env"
import { clearProjectCache, ensureProjectAccessLoaded } from "@/lib/api/project-access-cache"
import { clearToken, setToken } from "@/lib/api/token-store"
import type { MeSuccessBody, ProjectAccessBody, ProjectSummary } from "@/lib/api/types"
import { SessionProvider } from "@/lib/session/session-provider"

import { AppRouter } from "./app-router"
import { useSessionAccessSource } from "./create-session-access-source"

const PID = "demo-pid-001"
const PID_B = "demo-pid-002"
const TOKEN = "test-readable-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })

function projectSummary(projectId: string, name: string): ProjectSummary {
  return {
    projectId,
    tenantId: "demo-tenant-01",
    code: projectId === PID ? "P-01" : "P-02",
    name,
    status: "in_progress",
    via: "member",
    role: "chief",
    position: null,
  }
}

function meBody(landingPath: string, projects: readonly ProjectSummary[]): MeSuccessBody {
  return {
    user: {
      id: "测试-用户-01",
      displayName: "测试-外部联系人（演示）",
      phoneMasked: "000****0001",
      isPlatformAdmin: false,
    },
    tenants: [],
    projects,
    landing: { path: landingPath },
  }
}

function accessBody(projectId: string, permissions: readonly string[]): ProjectAccessBody {
  return {
    projectId,
    tenantId: "demo-tenant-01",
    via: "member",
    role: null,
    position: null,
    permissions,
  }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function notExpected() {
  return async () => {
    throw new Error("用例不应请求未授权/未使用的接口")
  }
}

function demoArchiveApi(): ArchiveApi {
  return {
    listFolders: async () => ({ ok: true, data: { folders: [] } }),
    listFiles: async () => ({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    }),
    upload: notExpected(),
    download: notExpected(),
    preview: notExpected(),
    batchDownload: notExpected(),
    remove: notExpected(),
  } as unknown as ArchiveApi
}

function demoEventsApi(): EventsApi {
  return {
    list: async () => ({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    }),
    get: notExpected(),
    updateType: notExpected(),
    handle: notExpected(),
    uploadAttachment: notExpected(),
    deleteAttachment: notExpected(),
    downloadAttachment: notExpected(),
    previewAttachment: notExpected(),
  } as unknown as EventsApi
}

function RoutedApp({
  initialPathname,
  archiveApi,
  eventsApi,
}: {
  readonly initialPathname: string
  readonly archiveApi?: ArchiveApi
  readonly eventsApi?: EventsApi
}) {
  const callbacks = useMemo(() => ({ onLoginSuccess: () => {} }), [])
  const accessSource = useSessionAccessSource(callbacks)
  return (
    <AppRouter
      accessSource={accessSource}
      initialPathname={initialPathname}
      archiveApi={archiveApi}
      eventsApi={eventsApi}
    />
  )
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearToken()
  clearProjectCache()
  stubMatchMedia(false)
  stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearToken()
  clearProjectCache()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe("真实会话 + access 缓存下的外部账号落点", () => {
  it("只开归档：登录后按 landing.path 落到资料归档，侧栏只有一项", async () => {
    const user = userEvent.setup()
    const accessCalls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/login")) {
          return Promise.resolve(
            jsonResponse({
              token: TOKEN,
              expiresAt: "2099-01-01T00:00:00.000Z",
              user: { id: "测试-用户-01", displayName: "测试-外部联系人（演示）" },
            }),
          )
        }
        if (url.includes("/auth/me")) {
          return Promise.resolve(
            jsonResponse(meBody(`/projects/${PID}/archive`, [projectSummary(PID, "测试-项目甲（演示）")])),
          )
        }
        if (url.includes(`/projects/${PID}/access`)) {
          accessCalls.push(url)
          return Promise.resolve(jsonResponse(accessBody(PID, ["project.archive.view"])))
        }
        return Promise.resolve(jsonResponse({ code: "NOT_FOUND", message: "测试-未知请求" }, 404))
      }),
    )

    window.history.pushState({}, "", "/login")
    render(
      <SessionProvider>
        <RoutedApp initialPathname="/login" archiveApi={demoArchiveApi()} />
      </SessionProvider>,
    )

    await user.type(screen.getByLabelText("电话号"), "00000000001")
    await user.type(screen.getByLabelText("密码"), "test-1234")
    await user.click(screen.getByRole("button", { name: /^登录$/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/archive`)
    })
    expect(await screen.findByRole("heading", { level: 2, name: "资料归档" })).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "资料归档" })).toBeInTheDocument()
    expect(accessCalls.length).toBeGreaterThanOrEqual(1)
  })

  it("只开事件：刷新直达项目根路径，等缓存后落到事件提醒", async () => {
    const accessCalls: string[] = []
    setToken(TOKEN, false)
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/me")) {
          return Promise.resolve(
            jsonResponse(meBody(`/projects/${PID}/events`, [projectSummary(PID, "测试-项目甲（演示）")])),
          )
        }
        if (url.includes(`/projects/${PID}/access`)) {
          accessCalls.push(url)
          return Promise.resolve(jsonResponse(accessBody(PID, ["project.event.view"])))
        }
        return Promise.resolve(jsonResponse({ code: "NOT_FOUND", message: "测试-未知请求" }, 404))
      }),
    )

    window.history.pushState({}, "", `/projects/${PID}`)
    render(
      <SessionProvider>
        <RoutedApp initialPathname={`/projects/${PID}`} eventsApi={demoEventsApi()} />
      </SessionProvider>,
    )

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/events`)
    })
    expect(await screen.findByRole("heading", { level: 2, name: "事件提醒" })).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "事件提醒" })).toBeInTheDocument()
    expect(accessCalls).toHaveLength(1)
  })

  it("选择器点击时权限仍在加载：先不跳首页，缓存到达后跳到归档", async () => {
    const user = userEvent.setup()
    setToken(TOKEN, false)
    let resolveAccess: ((response: Response) => void) | null = null
    const accessGate = new Promise<Response>((resolve) => {
      resolveAccess = resolve
    })
    const accessCalls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/me")) {
          return Promise.resolve(
            jsonResponse(meBody("/projects", [projectSummary(PID, "测试-项目甲（演示）")])),
          )
        }
        if (url.includes(`/projects/${PID}/access`)) {
          accessCalls.push(url)
          return accessGate
        }
        return Promise.resolve(jsonResponse({ code: "NOT_FOUND", message: "测试-未知请求" }, 404))
      }),
    )

    window.history.pushState({}, "", "/projects")
    render(
      <SessionProvider>
        <RoutedApp initialPathname="/projects" archiveApi={demoArchiveApi()} />
      </SessionProvider>,
    )

    expect(await screen.findByRole("heading", { level: 1, name: "选择项目" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /测试-项目甲/u }))

    await waitFor(() => {
      expect(accessCalls).toHaveLength(1)
    })
    // 加载中不得误跳 `/home`，仍停在选择器。
    expect(window.location.pathname).toBe("/projects")

    await act(async () => {
      resolveAccess?.(jsonResponse(accessBody(PID, ["project.archive.view"])))
    })
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/archive`)
    })
    expect(within(rail()).getByRole("link", { name: "资料归档" })).toBeInTheDocument()
  })

  it("顶部切换项目：按缓存里的有效权限落到事件提醒", async () => {
    const user = userEvent.setup()
    setToken(TOKEN, false)
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/me")) {
          return Promise.resolve(
            jsonResponse(
              meBody(`/projects/${PID}/archive`, [
                projectSummary(PID, "测试-项目甲（演示）"),
                projectSummary(PID_B, "测试-项目乙（演示）"),
              ]),
            ),
          )
        }
        if (url.includes(`/projects/${PID}/access`)) {
          return Promise.resolve(jsonResponse(accessBody(PID, ["project.archive.view"])))
        }
        if (url.includes(`/projects/${PID_B}/access`)) {
          return Promise.resolve(jsonResponse(accessBody(PID_B, ["project.event.view"])))
        }
        return Promise.resolve(jsonResponse({ code: "NOT_FOUND", message: "测试-未知请求" }, 404))
      }),
    )

    window.history.pushState({}, "", `/projects/${PID}/archive`)
    render(
      <SessionProvider>
        <RoutedApp
          initialPathname={`/projects/${PID}/archive`}
          archiveApi={demoArchiveApi()}
          eventsApi={demoEventsApi()}
        />
      </SessionProvider>,
    )

    expect(await screen.findByRole("heading", { level: 2, name: "资料归档" })).toBeInTheDocument()
    await user.click(within(rail()).getByRole("button", { name: /测试-项目甲/u }))
    await user.click(await screen.findByRole("option", { name: /测试-项目乙/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID_B}/events`)
    })
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "事件提醒" })).toBeInTheDocument()
  })

  it("缓存拉取失败：选择器停留不动并提示，不误跳首页，也不重复拉取", async () => {
    const user = userEvent.setup()
    setToken(TOKEN, false)
    const accessCalls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/me")) {
          return Promise.resolve(
            jsonResponse(meBody("/projects", [projectSummary(PID, "测试-项目甲（演示）")])),
          )
        }
        if (url.includes(`/projects/${PID}/access`)) {
          accessCalls.push(url)
          return Promise.resolve(
            jsonResponse({ code: "INTERNAL_ERROR", message: "测试-加载失败" }, 500),
          )
        }
        return Promise.resolve(jsonResponse({ code: "NOT_FOUND", message: "测试-未知请求" }, 404))
      }),
    )

    window.history.pushState({}, "", "/projects")
    render(
      <SessionProvider>
        <RoutedApp initialPathname="/projects" />
      </SessionProvider>,
    )

    expect(await screen.findByRole("heading", { level: 1, name: "选择项目" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /测试-项目甲/u }))
    expect(
      await screen.findByText("项目权限加载失败，请稍后重试。"),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe("/projects")
    expect(accessCalls).toHaveLength(1)
    // 缓存已记住失败结果，不应循环重试。
    await ensureProjectAccessLoaded(PID)
    expect(accessCalls).toHaveLength(1)
  })
})