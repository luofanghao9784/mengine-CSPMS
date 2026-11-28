import { act, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppRouter } from "./app-router"
import {
  createDemoAccessSource,
  DEMO_COMPANY_ADMIN,
  DEMO_COMPANY_USER,
  DEMO_EXT_CONTRACTOR,
  DEMO_EXT_OWNER,
} from "./access-source-demo"
import { PERMISSION } from "./permission-codes"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "../test/motion-env"

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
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

describe("匿名访问来源", () => {
  it("受保护路径落到登录页并显示系统标题", async () => {
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter initialPathname="/company/overview" />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(screen.getByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
  })

  it("根路径重定向到登录", async () => {
    window.history.pushState({}, "", "/")
    render(<AppRouter initialPathname="/" />)
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
  })
})

describe("公司管理员（演示）", () => {
  const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)

  it("深链公司成员页渲染占位标题", () => {
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)
    expect(screen.getByRole("status")).toHaveTextContent("公司成员")
    expect(screen.getByText("本页面将在后续批次实现（演示）。")).toBeInTheDocument()
  })

  it("侧栏 6 项可见", () => {
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(6)
  })
})

describe("普通用户（演示）", () => {
  const source = createDemoAccessSource(DEMO_COMPANY_USER)

  it("侧栏仅 3 项", () => {
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(3)
  })

  it("手输无权路径显示 403", () => {
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(screen.getByText("403")).toBeInTheDocument()
  })
})

describe("外部联系人（演示）", () => {
  it("建设单位仅 3 项项目菜单", () => {
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(3)
  })

  it("施工单位仅项目首页", () => {
    const source = createDemoAccessSource(DEMO_EXT_CONTRACTOR)
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(1)
    expect(within(rail()).getByRole("link", { name: "项目首页" })).toBeInTheDocument()
  })

  it("无 project.approval.view 时深链审批页为 403", () => {
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects/demo-pid-001/approvals")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/approvals" />)
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
  })

  it("未授权 pid 为 403", () => {
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects/demo-pid-999/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-999/home" />)
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
  })
})

describe("双向权限：company.member.view", () => {
  it("有权限：菜单可见且可打开", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)
    expect(within(rail()).getByRole("link", { name: "公司成员" })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("公司成员")
    expect(source.companyPermissions().has(PERMISSION.companyMemberView)).toBe(true)
  })

  it("无权限：菜单不可见且深链 403", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)
    expect(within(rail()).queryByRole("link", { name: "公司成员" })).not.toBeInTheDocument()
    expect(source.companyPermissions().has(PERMISSION.companyMemberView)).toBe(false)
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
  })
})

describe("双向权限：project.approval.view", () => {
  it("有权限：菜单可见", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-001/home")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/home" />)
    expect(within(rail()).getByRole("link", { name: "总监审批" })).toBeInTheDocument()
    const perms = source.projectPermissions("demo-pid-001")
    expect(perms !== "loading" && perms !== "forbidden" && perms.has(PERMISSION.projectApprovalView)).toBe(true)
  })

  it("无权限：菜单不可见且深链 403", async () => {
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects/demo-pid-001/approvals")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/approvals" />)
    expect(within(rail()).queryByRole("link", { name: "总监审批" })).not.toBeInTheDocument()
    const perms = source.projectPermissions("demo-pid-001")
    expect(perms !== "loading" && perms !== "forbidden" && perms.has(PERMISSION.projectApprovalView)).toBe(false)
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
  })
})

describe("404 与重定向", () => {
  const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)

  it("未知路径 404", () => {
    window.history.pushState({}, "", "/nope")
    render(<AppRouter accessSource={source} initialPathname="/nope" />)
    expect(screen.getByRole("heading", { level: 2, name: "页面不存在" })).toBeInTheDocument()
  })

  it("/company 重定向到 overview", async () => {
    window.history.pushState({}, "", "/company")
    render(<AppRouter accessSource={source} initialPathname="/company" />)
    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
  })
})

describe("深链项目 records", () => {
  it("直接打开 records 渲染每日记录占位", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-001/records")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/records" />)
    expect(screen.getByRole("status")).toHaveTextContent("每日记录")
  })
})

describe("403 返回按钮可聚焦", () => {
  it("403 页有返回按钮", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)
    expect(screen.getByRole("button", { name: /返回/u })).toBeInTheDocument()
  })
})