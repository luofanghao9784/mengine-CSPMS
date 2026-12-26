import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppRouter } from "./app-router"
import {
  createDemoAccessSource,
  getDemoCurrentTenantId,
  DEMO_COMPANY_ADMIN,
  DEMO_COMPANY_USER,
  DEMO_EXT_CONTRACTOR,
  DEMO_EXT_OWNER,
  DEMO_MULTI_EXTERNAL_STAFF,
  resetDemoCurrentTenantId,
} from "./access-source-demo"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "@/test/motion-env"
import {
  bindProjectAccessFetcher,
  clearProjectCache,
  ensureProjectAccessLoaded,
  getProjectAccessCache,
} from "@/lib/api/project-access-cache"
import { registerBeforeLeaveProject } from "./before-leave-project"
import "@/lib/session/project-access-fetch"

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  resetDemoCurrentTenantId()
  window.localStorage.clear()
  stubMatchMedia(false)
  intersection = stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe("验收 1：AppShell sidebarHeader 与往返按钮", () => {
  it("正向：公司视角显示进入项目按钮", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    expect(within(rail()).getByRole("button", { name: "进入项目" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="shell-sidebar-header"]')).not.toBeNull()
  })

  it("正向：折叠后侧栏仍有切换器图标按钮", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(screen.getByRole("button", { name: "折叠侧栏" }))
    expect(within(rail()).getByRole("button", { name: "当前公司：测试-监理公司（演示），切换公司" })).toBeInTheDocument()
  })

  it("反向：外部联系人项目视角无返回公司按钮", () => {
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    expect(within(rail()).queryByRole("button", { name: "返回公司" })).not.toBeInTheDocument()
  })

  it("正向：公司成员在项目视角可见返回公司", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    expect(within(rail()).getByRole("button", { name: "返回公司" })).toBeInTheDocument()
  })
})

describe("验收 2：切换器只列可进入项目", () => {
  it("正向：公司管理员可见只读进入标记的非成员项目", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource({
      ...DEMO_COMPANY_ADMIN,
      companyPermissions: [...DEMO_COMPANY_ADMIN.companyPermissions, "company.project.manage"],
    })
    const refreshProjects = vi.fn(async () => {})
    const access = { ...source, workspace: { ...source.workspace!, refreshProjects } }
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={access} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    expect(refreshProjects).toHaveBeenCalledTimes(1)
    expect(screen.getByText("共 3 个项目 · 1 个已结束")).toBeInTheDocument()
    expect(screen.getAllByRole("option")).toHaveLength(2)
    expect(await screen.findByRole("option", { name: /测试-监理项目乙/u })).toBeInTheDocument()
    expect(screen.getByRole("option", { name: /测试-监理项目乙/u })).toHaveTextContent("只读进入")
    expect(screen.getByRole("button", { name: "新建项目" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "全部项目" })).not.toBeInTheDocument()
    const search = screen.getByRole("textbox", { name: "搜索项目" })
    await user.type(search, "项目乙")
    expect(screen.getAllByRole("option")).toHaveLength(1)
    expect(screen.getByRole("option", { name: /测试-监理项目乙/u })).toBeInTheDocument()
    await user.clear(search)
    expect(screen.getAllByRole("option")).toHaveLength(2)
  })

  it("反向：普通用户切换器不出现未授权项目", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    expect(screen.queryByRole("button", { name: "新建项目" })).not.toBeInTheDocument()
    expect(screen.queryByRole("option", { name: /测试-监理项目乙/u })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "全部项目" })).not.toBeInTheDocument()
    await user.type(screen.getByRole("textbox", { name: "搜索项目" }), "项目乙")
    expect(screen.queryByRole("option")).not.toBeInTheDocument()
  })
})

describe("验收 4：两个独立渲染根互不影响", () => {
  it("正向：不同 URL 下各自菜单数量与标题独立", () => {
    const admin = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    const ext = createDemoAccessSource(DEMO_EXT_CONTRACTOR)

    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    const first = render(<AppRouter accessSource={admin} initialPathname="/projects/demo-pid-001/home" />)
    expect(within(rail()).getAllByRole("link")).toHaveLength(9)

    first.unmount()
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={ext} initialPathname="/projects/demo-pid-001/home" />)
    expect(within(rail()).getAllByRole("link")).toHaveLength(1)
  })
})

describe("验收 5：切换项目后清理离开项目的缓存", () => {
  it("正向：从项目 A 切到 B 后 A 的缓存被清除", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    clearProjectCache()
    bindProjectAccessFetcher(async (projectId) => ({
      projectId,
      tenantId: "demo-tenant-01",
      via: "member",
      role: "chief",
      position: null,
      permissions: ["project.home.view"],
    }))
    await ensureProjectAccessLoaded("demo-pid-001")
    expect(getProjectAccessCache("demo-pid-001")?.status).toBe("ready")

    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    act(() => intersection.intersectAll())

    await user.click(within(rail()).getByRole("button", { name: /测试-监理项目甲/u }))
    await user.click(await screen.findByRole("option", { name: /测试-监理项目乙/u }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-002/home")
    })
    expect(getProjectAccessCache("demo-pid-001")).toBeUndefined()
  })
})

describe("验收 6：⌘K 切换项目", () => {
  it("正向：顶栏宽搜索框保留命令面板触发器与快捷键标记，点击可打开面板", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)

    const trigger = screen.getByRole("button", { name: "搜索与切换" })
    expect(trigger).toHaveTextContent("搜索项目、切换项目…")
    expect(trigger).toHaveTextContent("⌘K")
    expect(trigger).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K")

    await user.click(trigger)
    expect(await screen.findByRole("dialog", { name: "命令面板" })).toBeInTheDocument()
  })
  it("正向：搜索项目名后跳转到对应 home", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.keyboard("{Control>}k{/Control}")
    const input = await screen.findByRole("searchbox")
    await user.type(input, "项目甲")
    await user.keyboard("{Enter}")
    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-001/home")
    })
  })

  it("反向：外部联系人命令列表无返回公司总览", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    await user.keyboard("{Control>}k{/Control}")
    const dialog = await screen.findByRole("dialog", { name: "命令面板" })
    expect(within(dialog).queryByText("返回公司总览")).not.toBeInTheDocument()
  })
})

describe("验收 N-P2：窄屏抽屉与返回公司租户", () => {
  it("正向：抽屉内点进入项目仅出现一个工作区 listbox", async () => {
    const user = userEvent.setup()
    stubMatchMedia(false, false)
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)

    await user.click(screen.getByRole("button", { name: "打开导航" }))
    const dialog = screen.getByRole("dialog", { name: "侧边导航" })
    await user.click(within(dialog).getByRole("button", { name: "进入项目" }))

    expect(screen.getAllByRole("listbox", { name: "项目" })).toHaveLength(1)
  })

  it("正向：双员工公司账号在乙公司项目点返回公司设为乙公司租户", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-tenant-b/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-tenant-b/home" />)

    expect(getDemoCurrentTenantId()).toBe("demo-tenant-01")

    await user.click(within(rail()).getByRole("button", { name: "返回公司" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    expect(getDemoCurrentTenantId()).toBe("demo-tenant-02")
  })
})

describe("验收 P2：切换后面板关闭", () => {
  it("正向：跳转项目后工作区 listbox 关闭", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    expect(screen.getByRole("listbox", { name: "项目" })).toBeInTheDocument()
    await user.click(await screen.findByRole("option", { name: /测试-监理项目甲/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-001/home")
    })
    expect(screen.queryByRole("listbox", { name: "项目" })).not.toBeInTheDocument()
  })
})

describe("验收 P2：外部联系人与 /projects", () => {
  it("正向：员工在 /projects 无进入项目按钮，切换器无外部公司层", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_MULTI_EXTERNAL_STAFF)
    window.history.pushState({}, "", "/projects")
    render(<AppRouter accessSource={source} initialPathname="/projects" />)
    expect(within(rail()).queryByRole("button", { name: "进入项目" })).not.toBeInTheDocument()
    await user.click(within(rail()).getByRole("button", { name: /测试-第二公司/u }))
    expect(screen.queryByRole("option", { name: /外部挂靠公司/u })).not.toBeInTheDocument()
  })

  it("反向：纯外部联系人在 /projects 不出现公司往返且不落到 403", () => {
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects")
    render(<AppRouter accessSource={source} initialPathname="/projects" />)
    expect(within(rail()).queryByRole("button", { name: "进入项目" })).not.toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: "没有访问权限" })).not.toBeInTheDocument()
  })
})

describe("判别力：过滤与搜索变异", () => {
  it("反向：默认列表不含已结束项目（切换器）", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    expect(screen.queryByRole("option", { name: /已结束项目/u })).not.toBeInTheDocument()
    await user.click(screen.getByRole("switch", { name: "显示已结束项目" }))
    expect(screen.getByRole("option", { name: /已结束项目/u })).toBeInTheDocument()
    expect(screen.getByText("共 3 个项目 · 1 个已结束")).toBeInTheDocument()
    expect(screen.getAllByRole("option")).toHaveLength(3)
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog", { name: "切换项目" })).not.toBeInTheDocument()
    expect(within(rail()).getByRole("button", { name: /当前公司/u })).toHaveFocus()
  })

  it("反向：⌘K 默认不含已结束项目", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.keyboard("{Control>}k{/Control}")
    const dialog = await screen.findByRole("dialog", { name: "命令面板" })
    expect(within(dialog).queryByText(/已结束项目/u)).not.toBeInTheDocument()
  })

  it("反向：公司视角项目层不列出其它租户项目", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    expect(screen.queryByRole("option", { name: /乙公司专属项目/u })).not.toBeInTheDocument()
  })

  it("反向：无效搜索词无匹配项目选项", async () => {
    const user = userEvent.setup()
    // 原生切换器在可见项目超过六个时展示搜索框。
    const extraProjects = Array.from({ length: 5 }, (_, index) => ({
      ...DEMO_COMPANY_ADMIN.projectSummaries[0]!,
      projectId: `test-extra-${index}`,
      name: `测试-监理项目补充${index}`,
    }))
    const source = createDemoAccessSource({
      ...DEMO_COMPANY_ADMIN,
      projectSummaries: [...DEMO_COMPANY_ADMIN.projectSummaries, ...extraProjects],
    })
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    const search = screen.getByRole("textbox", { name: "搜索项目" })
    await user.type(search, "zzzz-无匹配")
    expect(screen.queryByRole("option", { name: /测试-监理项目/u })).not.toBeInTheDocument()
    expect(screen.getByText("没有名称含「zzzz-无匹配」的项目")).toBeInTheDocument()
  })
})

describe("双向权限：切换器与深链", () => {
  it("正向：可进入项目出现在切换器并能跳转", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    await user.click(await screen.findByRole("option", { name: /项目甲/u }))
    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-001/home")
    })
  })

  it("反向：不可进入项目不在切换器；手输地址为 403", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/projects/demo-pid-002/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-002/home" />)
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="shell-sidebar-header"]')).toBeNull()

    window.history.pushState({}, "", "/company/overview")
    const allowed = render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    await user.click(within(rail()).getByRole("button", { name: "进入项目" }))
    expect(screen.queryByRole("option", { name: /项目乙/u })).not.toBeInTheDocument()
    allowed.unmount()
  })
})

describe("验收 4：beforeLeaveProject 用例", () => {
  it("正向：钩子返回 false 时阻止离开项目", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    const unregister = registerBeforeLeaveProject(() => false)
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    await user.click(within(rail()).getByRole("button", { name: /测试-监理项目甲/u }))
    await user.click(await screen.findByRole("option", { name: /项目乙/u }))
    expect(window.location.pathname).toBe("/projects/demo-pid-001/home")
    unregister()
  })
})
