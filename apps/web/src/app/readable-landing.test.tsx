import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ArchiveApi } from "@/components/archive/types"
import type { EventsApi } from "@/components/events/types"
import type { ProjectHomeApi } from "@/components/project-home/types"
import type { ProjectSummary } from "@/lib/api/types"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "@/test/motion-env"
import { SessionProvider } from "@/lib/session/session-provider"

import type { AccessSource, DemoProject } from "./access-source"
import {
  createDemoAccessSource,
  DEMO_COMPANY_ADMIN,
  DEMO_EXT_OWNER,
  type DemoAccessFixture,
} from "./access-source-demo"
import { AppRouter } from "./app-router"

const PID = "demo-pid-001"
const PID_B = "demo-pid-002"

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })

const PROJECT_B: DemoProject = { id: PID_B, name: "测试-项目乙（演示）" }

/**
 * 只给指定项目权限的演示来源。演示 fixture 默认不同步 access 缓存，
 * 因此需要走“切换/选择”入口的用例显式把权限读取器挂到 workspace 上（生产由 session source 注入）。
 */
function readableFixture(
  permissionsByProject: Readonly<Record<string, readonly string[]>>,
  projects: readonly DemoProject[] = [{ id: PID, name: "测试-项目甲（演示）" }],
): DemoAccessFixture {
  const projectSummaries: ProjectSummary[] = projects.map((project) => ({
    projectId: project.id,
    tenantId: "demo-tenant-01",
    code: DEMO_EXT_OWNER.projectSummaries[0]?.code ?? "P-01",
    name: project.name,
    status: "in_progress",
    via: "member",
    role: null,
    position: null,
  }))
  return {
    ...DEMO_EXT_OWNER,
    landingPath: `/projects/${PID}/home`,
    projects,
    projectSummaries,
    projectPermissionsById: permissionsByProject,
  }
}

function withPermissionReader(source: AccessSource): AccessSource {
  const workspace = source.workspace
  if (workspace === null || workspace === undefined) return source
  return {
    ...source,
    workspace: {
      ...workspace,
      readProjectPermissions: (projectId) => source.projectPermissions(projectId),
    },
  }
}

function demoProjectHomeApi(getHome = vi.fn(async () => {
  throw new Error("用例不应请求项目首页")
})) {
  const notExpected = async () => {
    throw new Error("用例不应请求项目首页子接口")
  }
  const api = {
    getHome,
    getProfile: notExpected,
    saveProfile: notExpected,
    updateProgressRatio: notExpected,
    listWeather: notExpected,
    getTodayWeather: notExpected,
    createWeather: notExpected,
    updateWeather: notExpected,
    uploadPhoto: notExpected,
    loadPhoto: notExpected,
  }
  return api as unknown as ProjectHomeApi
}

/** 首页数据保持 pending，避免用例断言路径时触发真实请求或未处理异常。 */
function silentProjectHomeApi() {
  const pending = () => new Promise<never>(() => {})
  const api = {
    getHome: pending,
    getProfile: pending,
    saveProfile: pending,
    updateProgressRatio: pending,
    listWeather: pending,
    getTodayWeather: pending,
    createWeather: pending,
    updateWeather: pending,
    uploadPhoto: pending,
    loadPhoto: pending,
  }
  return api as unknown as ProjectHomeApi
}

function demoArchiveApi(): ArchiveApi {
  const notExpected = async () => {
    throw new Error("用例不应请求资料归档子接口")
  }
  return {
    listFolders: async () => ({ ok: true, data: { folders: [] } }),
    listFiles: async () => ({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    }),
    upload: notExpected,
    download: notExpected,
    preview: notExpected,
    batchDownload: notExpected,
    remove: notExpected,
  } as unknown as ArchiveApi
}

function demoEventsApi(): EventsApi {
  const notExpected = async () => {
    throw new Error("用例不应请求事件提醒子接口")
  }
  return {
    list: async () => ({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    }),
    get: notExpected,
    updateType: notExpected,
    handle: notExpected,
    uploadAttachment: notExpected,
    deleteAttachment: notExpected,
    downloadAttachment: notExpected,
    previewAttachment: notExpected,
  } as unknown as EventsApi
}

beforeEach(() => {
  window.localStorage.clear()
  stubMatchMedia(false)
  stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe("外部账号入口：选择器 / 顶部切换 / 命令面板", () => {
  it("选择器点只开归档的项目落到资料归档", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(
      readableFixture({ [PID]: ["project.archive.view"] }),
    )
    window.history.pushState({}, "", "/projects")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects"
        archiveApi={demoArchiveApi()}
      />,
    )

    await user.click(screen.getByRole("button", { name: /项目甲/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/archive`)
    })
    expect(await screen.findByRole("link", { name: "资料归档" })).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "资料归档" })).toBeInTheDocument()
  })

  it("顶部切换只开事件的项目落到事件提醒", async () => {
    const user = userEvent.setup()
    const base = createDemoAccessSource(
      readableFixture(
        {
          [PID]: ["project.archive.view"],
          [PID_B]: ["project.event.view"],
        },
        [
          { id: PID, name: "测试-项目甲（演示）" },
          PROJECT_B,
        ],
      ),
    )
    const source = withPermissionReader(base)
    window.history.pushState({}, "", `/projects/${PID}/archive`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}/archive`}
        archiveApi={demoArchiveApi()}
        eventsApi={demoEventsApi()}
      />,
    )

    await user.click(within(rail()).getByRole("button", { name: /项目甲/u }))
    await user.click(await screen.findByRole("option", { name: /测试-项目乙/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID_B}/events`)
    })
    expect(await screen.findByRole("link", { name: "事件提醒" })).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "事件提醒" })).toBeInTheDocument()
  })

  it("命令面板切换只开归档的项目落到资料归档", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(
      readableFixture(
        {
          [PID]: ["project.home.view"],
          [PID_B]: ["project.archive.view"],
        },
        [
          { id: PID, name: "测试-项目甲（演示）" },
          PROJECT_B,
        ],
      ),
    )
    window.history.pushState({}, "", `/projects/${PID}/home`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}/home`}
        archiveApi={demoArchiveApi()}
      />,
    )

    await user.keyboard("{Control>}k{/Control}")
    const input = await screen.findByRole("searchbox")
    await user.type(input, "项目乙")
    await user.keyboard("{Enter}")
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID_B}/archive`)
    })
    expect(await screen.findByRole("link", { name: "资料归档" })).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "资料归档" })).toBeInTheDocument()
  })

  it("加载失败或无入口时不跳转并给出提示", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(readableFixture({ [PID]: [] }))
    window.history.pushState({}, "", "/projects")
    render(<AppRouter accessSource={source} initialPathname="/projects" />)

    await user.click(screen.getByRole("button", { name: /项目甲/u }))
    expect(
      await screen.findByText("当前账号在该项目暂无可访问的内容，请联系管理员。"),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe("/projects")
  })

  it("顶部切换到无入口的项目：保留在当前项目并给出提示", async () => {
    const user = userEvent.setup()
    const base = createDemoAccessSource(
      readableFixture(
        {
          [PID]: ["project.archive.view"],
          [PID_B]: [],
        },
        [
          { id: PID, name: "测试-项目甲（演示）" },
          PROJECT_B,
        ],
      ),
    )
    const source = withPermissionReader(base)
    window.history.pushState({}, "", `/projects/${PID}/archive`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}/archive`}
        archiveApi={demoArchiveApi()}
      />,
    )

    await user.click(within(rail()).getByRole("button", { name: /项目甲/u }))
    await user.click(await screen.findByRole("option", { name: /测试-项目乙/u }))
    expect(
      await screen.findByText("当前账号在该项目暂无可访问的内容，请联系管理员。"),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe(`/projects/${PID}/archive`)
  })
})

describe("项目根路径 /projects/<pid>", () => {
  it("只开归档：根路径按权限跳到资料归档，不经过首页", async () => {
    const source = createDemoAccessSource(
      readableFixture({ [PID]: ["project.archive.view"] }),
    )
    window.history.pushState({}, "", `/projects/${PID}`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}`}
        archiveApi={demoArchiveApi()}
      />,
    )

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/archive`)
    })
    expect(
      await screen.findByRole("link", { name: "资料归档" }),
    ).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
  })

  it("只开事件：根路径按权限跳到事件提醒", async () => {
    const source = createDemoAccessSource(
      readableFixture({ [PID]: ["project.event.view"] }),
    )
    window.history.pushState({}, "", `/projects/${PID}`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}`}
        eventsApi={demoEventsApi()}
      />,
    )

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/events`)
    })
    expect(
      await screen.findByRole("link", { name: "事件提醒" }),
    ).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "事件提醒" })).toBeInTheDocument()
  })

  it("有项目但零可读菜单：显示可退出空态，不判 403", async () => {
    const source = createDemoAccessSource(readableFixture({ [PID]: [] }))
    window.history.pushState({}, "", `/projects/${PID}`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}`}
        headerActions={<button type="button">测试-退出登录</button>}
      />,
    )

    expect(await screen.findByText("暂无可访问的内容")).toBeInTheDocument()
    expect(
      screen.getByText("当前账号在该项目暂无可访问的菜单，请联系管理员。"),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "返回项目选择" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "测试-退出登录" })).toBeInTheDocument()
    expect(screen.queryByText("403")).not.toBeInTheDocument()
    expect(window.location.pathname).toBe(`/projects/${PID}`)
  })
})

describe("显式直达未授权页：无权页、不发请求、返回不循环", () => {
  it("只开归档的账号直达首页：显示 403、不请求首页数据，返回到归档", async () => {
    const user = userEvent.setup()
    const getHome = vi.fn(async () => {
      throw new Error("用例不应请求项目首页")
    })
    const source = createDemoAccessSource(
      readableFixture({ [PID]: ["project.archive.view"] }),
    )
    window.history.pushState({}, "", `/projects/${PID}/home`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}/home`}
        projectHomeApi={demoProjectHomeApi(getHome)}
        archiveApi={demoArchiveApi()}
      />,
    )

    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(getHome).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: /返回/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/archive`)
    })
    expect(screen.queryByText("403")).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "资料归档" })).toBeInTheDocument()
    expect(getHome).not.toHaveBeenCalled()
  })

  it("没有任何可读菜单时返回目标退回项目选择，不回到同一无权页", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(readableFixture({ [PID]: [] }))
    window.history.pushState({}, "", `/projects/${PID}/home`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}/home`}
        projectHomeApi={demoProjectHomeApi()}
      />,
    )

    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /返回/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects")
    })
    expect(screen.queryByText("403")).not.toBeInTheDocument()
  })
})

describe("空项目与既有账号行为", () => {
  it("零项目：选择页空态可退出", () => {
    const source = createDemoAccessSource({
      ...DEMO_EXT_OWNER,
      projects: [],
      projectSummaries: [],
      projectPermissionsById: {},
    })
    window.history.pushState({}, "", "/projects")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects"
        headerActions={<button type="button">测试-退出登录</button>}
      />,
    )

    expect(screen.getByText("暂无可进入的项目")).toBeInTheDocument()
    expect(screen.getByText("当前账号暂无可访问的内容，请联系管理员。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "测试-退出登录" })).toBeInTheDocument()
  })

  it("只有首页权：选择器仍直达项目首页", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource({
      ...DEMO_EXT_OWNER,
      projectPermissionsById: { [PID]: ["project.home.view"] },
    })
    window.history.pushState({}, "", "/projects")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects"
        projectHomeApi={silentProjectHomeApi()}
      />,
    )

    await user.click(screen.getByRole("button", { name: /项目甲/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/projects/${PID}/home`)
    })
    expect(await screen.findByRole("link", { name: "项目首页" })).toBeInTheDocument()
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "项目首页" })).toBeInTheDocument()
  })

  it("有首页权的员工账号：选择器仍进首页（行为不变）", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects"
        projectHomeApi={silentProjectHomeApi()}
      />,
    )

    await user.click(screen.getByRole("button", { name: /测试-监理项目甲/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-001/home")
    })
  })
})

describe("强制改密优先于业务落点与 returnTo", () => {
  it("已认证且需改密时，即使 returnTo 指向可读页也只渲染改密页", () => {
    const source = {
      ...createDemoAccessSource(readableFixture({ [PID]: ["project.archive.view"] })),
      mustChangePassword: true,
    }
    window.history.pushState({}, "", `/login?returnTo=%2Fprojects%2F${PID}%2Farchive`)
    render(
      <SessionProvider>
        <AppRouter
          accessSource={source}
          initialPathname="/login"
          archiveApi={demoArchiveApi()}
        />
      </SessionProvider>,
    )

    expect(screen.getByRole("heading", { level: 1, name: "修改密码" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: "登录" })).not.toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: "资料归档" })).not.toBeInTheDocument()
  })
})

describe("侧栏只显示有效权限勾选项", () => {
  it("只有归档权限：侧栏只出现资料归档", () => {
    const source = createDemoAccessSource(
      readableFixture({ [PID]: ["project.archive.view"] }),
    )
    window.history.pushState({}, "", `/projects/${PID}/archive`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}/archive`}
        archiveApi={demoArchiveApi()}
      />,
    )

    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveTextContent("资料归档")
  })

  it("只有事件权限：侧栏只出现事件提醒", () => {
    const source = createDemoAccessSource(
      readableFixture({ [PID]: ["project.event.view"] }),
    )
    window.history.pushState({}, "", `/projects/${PID}/events`)
    render(
      <AppRouter
        accessSource={source}
        initialPathname={`/projects/${PID}/events`}
        eventsApi={demoEventsApi()}
      />,
    )

    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveTextContent("事件提醒")
  })
})