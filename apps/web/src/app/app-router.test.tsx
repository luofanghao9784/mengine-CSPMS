import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useMemo, useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { unknownAccessSource } from "./access-source"
import { AppRouter } from "./app-router"
import { useSessionAccessSource } from "./create-session-access-source"
import { LOGIN_NOTICE_STORAGE_KEY } from "./login-notice"
import { navigateTo } from "@/components/shell/shell-state"
import { SessionProvider } from "@/lib/session/session-provider"
import { clearToken, getToken, hasLocalStoredToken, setToken } from "@/lib/api/token-store"
import type { MeSuccessBody } from "@/lib/api/types"
import { listCompanyProjects, type CompanyProject } from "@/lib/api/company-projects"
import { getApiActiveTenantId, setApiActiveTenantId } from "@/lib/api/session-tenant"
import {
  createDemoAccessSource,
  DEMO_COMPANY_ADMIN,
  DEMO_COMPANY_USER,
  DEMO_EXT_CONTRACTOR,
  DEMO_EXT_OWNER,
  DEMO_PLATFORM_ADMIN,
} from "./access-source-demo"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "../test/motion-env"
import type { CompanyMembersApi } from "@/components/company-members/types"
import type { CompanyOverviewPageApi } from "@/components/company/company-overview-page"
import type { PlatformUserStatsApi } from "@/components/platform/platform-user-stats-page"
import type { PlatformPriceStatsApi } from "@/components/platform/platform-price-stats-page"
import type { PlatformUsersApi } from "@/components/platform/platform-users-api"
import type { ApprovalsApi } from "@/components/approvals/types"
import type { DailyRecordsApi } from "@/components/daily-records/types"
import type { HazardsApi } from "@/components/hazards/types"
import type { MonthlyReportsApi } from "@/components/monthly-reports/types"
import type { WeeklyReportsApi } from "@/components/weekly-reports/types"
import { OVERVIEW_METRIC_KEYS, type CompanyOverview } from "@/lib/api/company-overview"
import type { ApiResult } from "@/lib/api/client"

vi.mock("@/lib/api/company-projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/company-projects")>()
  return { ...actual, listCompanyProjects: vi.fn() }
})

type DemoOverviewOverrides = {
  tenantId?: string
  tenantName?: string
  projectId?: string
  projectName?: string
  supervisionFeeProgress?: string | null
}

function demoOverviewResult(overrides: DemoOverviewOverrides = {}): ApiResult<CompanyOverview> {
  return {
    ok: true,
    data: {
      tenant: {
        id: overrides.tenantId ?? "demo-tenant-01",
        name: overrides.tenantName ?? "测试-监理公司（演示）",
      },
      counts: { inProgress: 2, closing: 0, total: 2 },
      trend: {
        points: [
          {
            date: "2026-07-01",
            inProgress: 1,
            closing: 0,
            total: 1,
          },
          {
            date: "2026-07-08",
            inProgress: 2,
            closing: 0,
            total: 2,
          },
        ],
        delta: { inProgress: 1, closing: 0, total: 1 },
      },
      projects: [
        {
          id: overrides.projectId ?? "demo-pid-001",
          code: "P-01",
          name: overrides.projectName ?? "测试-监理项目甲（演示）",
          status: "in_progress",
          startDate: "2026-01-01",
          endDate: null,
          daysSinceStart: 12,
          memberCount: 2,
          chiefSupervisor: {
            memberId: "demo-member-01",
            displayName: "测试-总监（演示）",
          },
          positions: [{ position: "chief_supervisor", displayName: "测试-总监（演示）" }],
          partyCount: 1,
          pendingMetrics: [...OVERVIEW_METRIC_KEYS],
          recordTotal: 0,
          siteLocation: null,
          constructionProgress: null,
          investmentProgress: null,
          hazards: { total: 0, active: 0 },
          events: { handled: 0, pending: 0 },
          workers: {
            count: 0,
            trend: Array.from({ length: 12 }, () => 0),
          },
          supervisionLog: 0,
          safetyLog: 0,
          contractAmount: null,
          supervisionFeeProgress:
            overrides.supervisionFeeProgress === undefined
              ? null
              : overrides.supervisionFeeProgress,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 10,
    },
  }
}

function demoOverviewApi(overrides: DemoOverviewOverrides = {}): CompanyOverviewPageApi {
  return {
    listCompanyOverview: async () => demoOverviewResult(overrides),
  }
}

/**
 * 用状态模拟会话里的当前公司：切公司只更新 AccessSource，路径仍是 /company/overview。
 * 甲公司的权限额外带 company.project.manage（可编辑），乙公司没有（只读）。
 */
function TenantSwitchingOverviewApp({
  overviewApi,
  onTenantChange,
}: {
  overviewApi: CompanyOverviewPageApi
  onTenantChange: (tenantId: string) => void
}) {
  const [tenantId, setTenantId] = useState<string>("demo-tenant-01")
  const accessSource = useMemo(() => {
    const manage = tenantId === "demo-tenant-01"
    const base = createDemoAccessSource({
      ...DEMO_COMPANY_ADMIN,
      currentTenantId: tenantId,
      companyPermissions: manage
        ? [...DEMO_COMPANY_ADMIN.companyPermissions, "company.project.manage"]
        : ["company.overview.view", "company.project.view"],
    })
    const workspace = base.workspace
    return {
      ...base,
      workspace:
        workspace === null || workspace === undefined
          ? workspace
          : {
              ...workspace,
              setCurrentTenantId: (next: string) => {
                onTenantChange(next)
                setTenantId(next)
              },
            },
    }
  }, [onTenantChange, tenantId])

  return (
    <AppRouter
      accessSource={accessSource}
      initialPathname="/company/overview"
      companyOverviewApi={overviewApi}
    />
  )
}

/**
 * 多公司账号在参建单位页切换公司：两家公司都带参建单位权限，
 * 甲、乙公司各有专属项目（演示数据里乙公司项目只属于 demo-tenant-02）。
 */
function demoProjectFixture(id: string, name: string, code: string): CompanyProject {
  return {
    id,
    code,
    name,
    status: "in_progress",
    startDate: "2026-01-01",
    endDate: null,
    memberCount: 0,
    workerCount: 0,
    chiefSupervisor: null,
    hasSeal: false,
    canClose: false,
    canDelete: false,
  }
}

function TenantSwitchingPartiesApp() {
  const [tenantId, setTenantId] = useState("demo-tenant-01")
  const accessSource = useMemo(() => {
    const tenantA = DEMO_COMPANY_ADMIN.tenants[0]!
    const tenantB = DEMO_COMPANY_ADMIN.tenants[1]!
    const base = createDemoAccessSource({
      ...DEMO_COMPANY_ADMIN,
      currentTenantId: tenantId,
      tenants: [
        tenantA,
        { ...tenantB, permissions: [...DEMO_COMPANY_ADMIN.companyPermissions] },
      ],
    })
    const workspace = base.workspace
    return {
      ...base,
      workspace:
        workspace === null || workspace === undefined
          ? workspace
          : {
              ...workspace,
              setCurrentTenantId: (next: string) => {
                setApiActiveTenantId(next)
                setTenantId(next)
              },
            },
    }
  }, [tenantId])

  return <AppRouter accessSource={accessSource} initialPathname="/company/parties" />
}

function demoPlatformUsersApi(): PlatformUserStatsApi {
  return {
    getPlatformUserStats: async () => ({
      ok: true,
      data: {
        accountCounts: {
          total: 6,
          supervisionCompany: 3,
          ownerUnit: 1,
          contractorUnit: 1,
          authorityUnit: 1,
        },
        usage: {
          totalUserCount: 14,
          activeUserCount: 12,
          byTenant: [
            {
              tenantId: "demo-tenant-01",
              name: "测试-监理公司（演示）",
              userCount: 5,
              activeUserCount: 5,
            },
          ],
        },
        customerTop: [
          {
            tenantId: "demo-tenant-01",
            name: "测试-监理公司（演示）",
            userCount: 5,
            activeUserCount: 5,
          },
        ],
      },
    }),
  }
}

function demoPlatformPricesApi(): PlatformPriceStatsApi {
  return {
    getPlatformPriceStats: async () => ({
      ok: true,
      data: {
        summary: {
          totalProjectCount: 1,
          totalUserCount: 14,
          totalCost: null,
          totalAllCost: null,
        },
        items: [
          {
            id: "demo-pid-001",
            code: "P-01",
            name: "测试-监理项目甲（演示）",
            startDate: "2026-01-01",
            endDate: null,
            memberCount: 2,
            feePerDay: null,
            totalFee: null,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 10,
      },
    }),
  }
}

function demoDailyRecordsApi(): DailyRecordsApi {
  return {
    list: async () => ({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    }),
    create: async () => ({ ok: false, error: { message: "用例未实现创建" } }),
    update: async () => ({ ok: false, error: { message: "用例未实现修改" } }),
    batchDelete: async () => ({ ok: false, error: { message: "用例未实现删除" } }),
  }
}

function demoMembersApi(): CompanyMembersApi {
  const row = {
    id: "demo-member-01",
    employeeCode: "YG0001",
    name: "测试-成员（演示）",
    roleCode: "company_user",
    roleName: "普通用户",
    phoneMasked: "199****0001",
    isOwner: false,
    status: "active" as const,
    isSelf: false,
    canDelete: false,
    createdAt: "2026-01-01T08:00:00.000Z",
  }
  return {
    listRoles: async () => ({
      ok: true,
      data: {
        roles: [
          { code: "company_special", name: "特殊用户", assignable: false },
          { code: "company_user", name: "普通用户", assignable: false },
          { code: "company_readonly", name: "只读用户", assignable: false },
        ],
      },
    }),
    list: async () => ({
      ok: true,
      data: { items: [row], total: 1, page: 1, pageSize: 10, viewer: { isOwner: false, canManage: false } },
    }),
    get: async () => ({
      ok: true,
      data: { ...row, idCardLast6: "123456", updatedAt: "2026-01-01T08:00:00.000Z", hasSignature: false, canEditProfile: true },
    }),
    updateProfile: async () => ({
      ok: true,
      data: { ...row, idCardLast6: "123456", updatedAt: "2026-01-01T08:00:00.000Z", hasSignature: false, canEditProfile: true },
    }),
    create: async () => ({ ok: true, data: row }),
    setRole: async () => ({ ok: true, data: row }),
    setActive: async () => ({ ok: true, data: row }),
    resetPassword: async () => ({ ok: true, data: { temporaryPassword: "测试-临时口令-ABCD" } }),
    remove: async () => ({ ok: true, data: { id: row.id, ok: true } }),
    batchDelete: async (ids: string[]) => ({
      ok: true,
      data: { results: ids.map((id) => ({ id, ok: true })) },
    }),
    uploadSignature: async () => ({ ok: true, data: { hasSignature: true } }),
    removeSignature: async () => ({ ok: true, data: { hasSignature: false } }),
    getSignature: async () => ({ ok: true, data: { blob: new Blob([]) } }),
  }
}

function demoWeeklyReportsApi(): WeeklyReportsApi {
  return {
    list: async () => ({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 10 } }),
    detail: async () => {
      throw new Error("用例不需要查看周报详情")
    },
    create: async () => {
      throw new Error("用例不需要创建周报")
    },
    update: async () => {
      throw new Error("用例不需要修改周报")
    },
    batchDelete: async () => ({ ok: true, data: undefined }),
  }
}

function demoMonthlyReportsApi(): MonthlyReportsApi {
  return {
    list: async () => ({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 10 } }),
    detail: async () => {
      throw new Error("用例不需要查看月报详情")
    },
    create: async () => {
      throw new Error("用例不需要创建月报")
    },
    update: async () => {
      throw new Error("用例不需要修改月报")
    },
    batchDelete: async () => ({ ok: true, data: undefined }),
  }
}

function demoHazardsApi(): HazardsApi {
  return {
    listTypes: async () => ({
      ok: true,
      data: {
        categories: [
          {
            value: 0,
            name: "基坑工程",
            items: [
              {
                content: "开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。",
                isSuperDanger: false,
              },
            ],
          },
        ],
      },
    }),
    list: async () => ({
      ok: true,
      data: {
        items: [
          {
            id: "demo-hazard-01",
            index: 1,
            category: 0,
            categoryName: "基坑工程",
            content: "开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。",
            part: "演示-基坑东侧（测试）",
            declarationDate: "2026-03-01",
            isSuperDanger: false,
            status: 0 as const,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 10,
      },
    }),
    detail: async () => {
      throw new Error("用例不需要查看危大工程详情")
    },
    create: async () => {
      throw new Error("用例不需要新增危大工程")
    },
    update: async () => {
      throw new Error("用例不需要修改危大工程")
    },
    updateStatus: async () => {
      throw new Error("用例不需要切换危大工程状态")
    },
    uploadAttachment: async () => {
      throw new Error("用例不需要上传危大工程附件")
    },
    deleteUpload: async () => {
      throw new Error("用例不需要清理危大工程暂存附件")
    },
  }
}

function demoApprovalsApi(): ApprovalsApi {
  return {
    listPending: async () => ({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 10 } }),
    approve: async () => {
      throw new Error("用例不需要审批通过")
    },
    returnPending: async () => {
      throw new Error("用例不需要审批退回")
    },
    listLogs: async () => ({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 10 } }),
  }
}

const FORCED_OLD_TOKEN = "test-forced-old-jwt-0123456789abcdefghijklmnopqrstuvwxyz"
const FORCED_NEW_TOKEN = "test-forced-new-jwt-0123456789abcdefghijklmnopqrstuvwxyz"

const FORCED_ME_BEFORE: MeSuccessBody = {
  user: {
    id: "测试-用户-01",
    displayName: "演示用户（演示）",
    phoneMasked: "000****0001",
    isPlatformAdmin: false,
    mustChangePassword: true,
  },
  tenants: [],
  projects: [],
  landing: { path: "/projects" },
}

const FORCED_ME_AFTER: MeSuccessBody = {
  ...FORCED_ME_BEFORE,
  user: { ...FORCED_ME_BEFORE.user, mustChangePassword: false },
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

const platformPartyRoutes = [
  { path: "/platform/construction/accounts", label: "建设单位", type: "owner" },
  { path: "/platform/build/accounts", label: "施工单位", type: "contractor" },
]

function SessionRoutedApp({ initialPathname }: { readonly initialPathname: string }) {
  const accessSource = useSessionAccessSource()
  return <AppRouter accessSource={accessSource} initialPathname={initialPathname} />
}

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  clearToken()
  window.localStorage.clear()
  window.sessionStorage.clear()
  stubMatchMedia(false)
  intersection = stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearToken()
  window.localStorage.clear()
  window.sessionStorage.clear()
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

  it("匿名直达平台统计页回到登录并带 returnTo", async () => {
    window.history.pushState({}, "", "/platform/home/prices")
    render(<AppRouter initialPathname="/platform/home/prices" />)
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    const params = new URLSearchParams(window.location.search)
    expect(params.get("returnTo")).toBe("/platform/home/prices")
  })

  it.each([
    "/platform/authority/province",
    "/platform/authority/city",
    "/platform/authority/district",
  ])("匿名直达平台主管部门 %s 回到登录并带 returnTo", async (path) => {
    window.history.pushState({}, "", path)
    render(<AppRouter initialPathname={path} />)
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    const params = new URLSearchParams(window.location.search)
    expect(params.get("returnTo")).toBe(path)
  })

  it.each(platformPartyRoutes)("匿名直达 $path 回到登录并带 returnTo", async ({ path }) => {
    window.history.pushState({}, "", path)
    render(<AppRouter initialPathname={path} />)

    expect(await screen.findByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
    expect(window.location.pathname).toBe("/login")
    expect(new URLSearchParams(window.location.search).get("returnTo")).toBe(path)
  })

  it.each(["/projects/demo-pid-001", "/projects/demo-pid-001/"])(
    "匿名直达项目根路径 %s：returnTo 保留项目根而不是首页",
    async (rootPath) => {
      window.history.pushState({}, "", rootPath)
      render(<AppRouter initialPathname={rootPath} />)
      await waitFor(() => {
        expect(window.location.pathname).toBe("/login")
      })
      const params = new URLSearchParams(window.location.search)
      // 根路径（含尾斜杠）归一后写入 returnTo，留给渲染层按权限选入口，不能写死成首页。
      expect(params.get("returnTo")).toBe("/projects/demo-pid-001")
      expect(params.get("returnTo")).not.toBe("/projects/demo-pid-001/home")
    },
  )

  it("匿名访问其它 redirect 仍按既有契约写 returnTo", async () => {
    window.history.pushState({}, "", "/company")
    render(<AppRouter initialPathname="/company" />)
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    const params = new URLSearchParams(window.location.search)
    expect(params.get("returnTo")).toBe("/company/overview")
  })

  it("登录页恢复忘记密码入口，仍不提供未登录改密入口", async () => {
    const user = userEvent.setup()
    window.history.pushState({}, "", "/login")
    render(<AppRouter initialPathname="/login" />)
    act(() => intersection.intersectAll())

    expect(screen.queryByRole("button", { name: "修改密码" })).not.toBeInTheDocument()
    expect(screen.getByText("忘记密码？")).toBeInTheDocument()
    const reset = screen.getByRole("button", { name: "重置密码" })
    expect(reset).toHaveAttribute("type", "button")
    expect(
      screen.queryByText(
        "忘记密码？请联系公司管理员重置密码；公司管理员请联系平台管理员。",
      ),
    ).not.toBeInTheDocument()

    await user.click(reset)
    expect(screen.getByRole("status").textContent).toBe("请联系管理员重置密码")
  })

  it("改密成功返回登录页按普通提示展示，点击重置密码后同一提示位显示联系管理员", async () => {
    const user = userEvent.setup()
    window.sessionStorage.setItem(LOGIN_NOTICE_STORAGE_KEY, "密码修改成功")
    window.history.pushState({}, "", "/login")
    render(<AppRouter initialPathname="/login" />)
    act(() => intersection.intersectAll())

    const status = await screen.findByRole("status")
    expect(status).toHaveTextContent("密码修改成功")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByText("未能获取您的权限信息，请确认用户名或密码是否正确")).not.toBeInTheDocument()
    // 一次性通知已被消费，刷新登录页不会重复展示。
    expect(window.sessionStorage.getItem(LOGIN_NOTICE_STORAGE_KEY)).toBeNull()

    await user.click(screen.getByRole("button", { name: "重置密码" }))
    expect(screen.getByRole("status")).toHaveTextContent("请联系管理员重置密码")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByText("未能获取您的权限信息，请确认用户名或密码是否正确")).not.toBeInTheDocument()
  })

  it("一次性改密提示会清掉残留登录失败，提示与重置指引都不落错误位", async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          { code: "INVALID_CREDENTIALS", message: "服务端（演示）", requestId: "req-login-401" },
          401,
        ),
      ),
    )
    window.history.pushState({}, "", "/login")
    render(
      <SessionProvider>
        <SessionRoutedApp initialPathname="/login" />
      </SessionProvider>,
    )
    act(() => intersection.intersectAll())

    await user.type(screen.getByLabelText("电话号"), "00000000001")
    await user.type(screen.getByLabelText("密码"), "test-1234")
    await user.click(screen.getByRole("button", { name: /^登录$/u }))
    expect(await screen.findByRole("alert")).toHaveTextContent("未能获取您的权限信息，请确认用户名或密码是否正确")

    // 模拟改密成功回登录页：写入一次性提示并重新进入登录路由，残留错误不得盖住普通提示。
    window.sessionStorage.setItem(LOGIN_NOTICE_STORAGE_KEY, "密码修改成功")
    act(() => navigateTo("/nope"))
    act(() => navigateTo("/login"))

    const status = await screen.findByRole("status")
    expect(status).toHaveTextContent("密码修改成功")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByText("未能获取您的权限信息，请确认用户名或密码是否正确")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "重置密码" }))
    expect(screen.getByRole("status")).toHaveTextContent("请联系管理员重置密码")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("强制改密标志为 true 时只渲染改密页，不渲染公司业务壳", () => {
    window.history.pushState({}, "", "/company/overview")
    const source = { ...createDemoAccessSource(DEMO_COMPANY_ADMIN), mustChangePassword: true }
    render(
      <SessionProvider>
        <AppRouter accessSource={source} initialPathname="/company/overview" />
      </SessionProvider>,
    )

    expect(screen.getByRole("heading", { level: 1, name: "修改密码" })).toBeInTheDocument()
    expect(screen.queryByText("测试-监理公司（演示）")).not.toBeInTheDocument()
    expect(screen.queryByRole("complementary", { name: "侧边导航" })).not.toBeInTheDocument()
  })

  it("强制改密成功返回新令牌：替换令牌、重新取 me 并进入落点，不回登录页", async () => {
    const user = userEvent.setup()
    window.history.pushState({}, "", "/projects")
    setToken(FORCED_OLD_TOKEN, true)
    let changed = false
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/auth/change_password")) {
        changed = true
        return Promise.resolve(
          jsonResponse({
            token: FORCED_NEW_TOKEN,
            expiresAt: "2026-12-31T00:00:00.000Z",
            mustChangePassword: false,
            user: { id: "测试-用户-01", displayName: "演示用户（演示）" },
          }),
        )
      }
      if (url.includes("/auth/me")) {
        return Promise.resolve(jsonResponse(changed ? FORCED_ME_AFTER : FORCED_ME_BEFORE))
      }
      return Promise.resolve(
        jsonResponse({ code: "NOT_FOUND", message: "测试-未知请求", requestId: "测试-请求" }, 404),
      )
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <SessionProvider>
        <SessionRoutedApp initialPathname="/projects" />
      </SessionProvider>,
    )

    expect(await screen.findByRole("heading", { level: 1, name: "修改密码" })).toBeInTheDocument()

    await user.type(screen.getByLabelText("原密码"), "测试-临时口令-旧")
    await user.type(screen.getByLabelText("新密码"), "测试-新口令-甲乙")
    await user.type(screen.getByLabelText("确认新密码"), "测试-新口令-甲乙")
    await user.click(screen.getByRole("button", { name: "修改密码" }))

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "选择项目" })).toBeInTheDocument()
    })
    expect(screen.queryByRole("heading", { level: 1, name: "修改密码" })).not.toBeInTheDocument()
    expect(window.location.pathname).toBe("/projects")
    expect(getToken()).toBe(FORCED_NEW_TOKEN)
    expect(hasLocalStoredToken()).toBe(true)

    const meCalls = fetchMock.mock.calls.filter(([input]) => String(input).includes("/auth/me"))
    expect(meCalls.length).toBeGreaterThanOrEqual(2)
  })

  it("短 pid 项目路径同样落到登录", async () => {
    window.history.pushState({}, "", "/projects/x/home")
    render(<AppRouter initialPathname="/projects/x/home" />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(screen.getByRole("heading", { level: 2, name: "登录" })).toBeInTheDocument()
  })

  it("守卫重定向使用 replace 且不增加历史深度", async () => {
    window.history.pushState({}, "", "/marker-before-login")
    window.history.pushState({}, "", "/company/overview")
    const depthAtCompany = window.history.length
    const replaceSpy = vi.spyOn(window.history, "replaceState")
    render(<AppRouter initialPathname="/company/overview" />)
    act(() => intersection.intersectAll())
    await waitFor(() => {
      expect(window.location.pathname).toBe("/login")
    })
    expect(
      replaceSpy.mock.calls.some(
        (call) => typeof call[2] === "string" && call[2].startsWith("/login?returnTo="),
      ),
    ).toBe(true)
    expect(window.history.length).toBe(depthAtCompany)
    replaceSpy.mockRestore()
  })
})

describe("unknown 访问来源", () => {
  it.each(["/company/overview", "/company/members", "/platform/projects", "/projects/demo-001/records"])("恢复会话时 %s 仅显示加载标志", (path) => {
    window.history.pushState({}, "", path)
    render(<AppRouter accessSource={unknownAccessSource} initialPathname={path} />)
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(screen.getByRole("status", { name: "加载中" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="table-skeleton"], .ly-skeleton')).toBeNull()
    expect(screen.queryByText("403")).not.toBeInTheDocument()
  })
})

describe("公司管理员（演示）", () => {
  const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)

  it("深链公司成员页渲染成员管理页面", async () => {
    window.history.pushState({}, "", "/company/members")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/company/members"
        companyMembersApi={demoMembersApi()}
      />,
    )
    expect(await screen.findByRole("heading", { level: 2, name: "公司成员" })).toBeInTheDocument()
    expect(screen.getByLabelText("员工姓名")).toBeInTheDocument()
  })

  it("侧栏 8 项可见", () => {
    window.history.pushState({}, "", "/company/overview")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/company/overview"
        companyOverviewApi={demoOverviewApi()}
      />,
    )
    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(8)
  })

  it("顶栏面包屑取页面配置标题，角色徽标取当前公司真实角色", async () => {
    window.history.pushState({}, "", "/company/overview")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/company/overview"
        companyOverviewApi={demoOverviewApi()}
      />,
    )

    const breadcrumb = screen.getByRole("navigation", { name: "面包屑" })
    expect(breadcrumb).toHaveTextContent("工作台 / 项目总览")
    expect(await screen.findByText("公司管理员")).toBeInTheDocument()
    expect(document.querySelector('[data-slot="shell-role-badge"]')).not.toBeNull()
  })

  it("已登录访问 /login 跳到落点", async () => {
    window.history.pushState({}, "", "/login")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/login"
        companyOverviewApi={demoOverviewApi()}
      />,
    )
    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    expect(await screen.findByRole("heading", { level: 2, name: "项目总览" })).toBeInTheDocument()
    expect(within(rail()).getByRole("button", { name: "当前公司：测试-监理公司（演示），切换公司" })).toBeInTheDocument()
    expect(within(screen.getByRole("main")).queryByText("测试-监理公司（演示）")).not.toBeInTheDocument()
  })

  it("同路径切换公司：卡片、监理费进度款与编辑入口一起切换", async () => {
    const user = userEvent.setup()
    const TENANT_A_ID = "demo-tenant-01"
    const TENANT_B_ID = "demo-tenant-02"
    let activeTenantId = TENANT_A_ID
    const list = vi.fn(async () =>
      activeTenantId === TENANT_A_ID
        ? demoOverviewResult({
            tenantId: TENANT_A_ID,
            tenantName: "测试-监理公司（演示）",
            projectId: "demo-pid-a",
            projectName: "测试-甲公司项目（演示）",
            supervisionFeeProgress: "1234567.5",
          })
        : demoOverviewResult({
            tenantId: TENANT_B_ID,
            tenantName: "测试-第二公司（演示）",
            projectId: "demo-pid-b",
            projectName: "测试-乙公司项目（演示）",
            supervisionFeeProgress: "7654321.5",
          }),
    )

    window.history.pushState({}, "", "/company/overview")
    render(
      <TenantSwitchingOverviewApp
        overviewApi={{ listCompanyOverview: list }}
        onTenantChange={(tenantId) => {
          activeTenantId = tenantId
        }}
      />,
    )

    expect(await screen.findByText("测试-甲公司项目（演示）")).toBeInTheDocument()
    expect(screen.getByText("¥1,234,567.50")).toBeInTheDocument()
    expect(screen.getByText("点击修改")).toBeInTheDocument()

    // 甲 → 乙：路径仍是 /company/overview。
    await user.click(within(rail()).getByRole("button", { name: "当前公司：测试-监理公司（演示），切换公司" }))
    await user.click(await screen.findByRole("option", { name: "测试-第二公司（演示）" }))

    expect(await screen.findByText("测试-乙公司项目（演示）")).toBeInTheDocument()
    expect(window.location.pathname).toBe("/company/overview")
    expect(screen.queryByText("测试-甲公司项目（演示）")).not.toBeInTheDocument()
    expect(screen.getByText("¥7,654,321.50")).toBeInTheDocument()
    // 乙公司没有 company.project.manage：数据与权限必须同时切到乙。
    expect(screen.queryByText("点击修改")).not.toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)

    // 再切回甲：反向用例，编辑入口随甲公司的权限恢复。
    await user.click(within(rail()).getByRole("button", { name: "当前公司：测试-第二公司（演示），切换公司" }))
    await user.click(await screen.findByRole("option", { name: "测试-监理公司（演示）" }))

    expect(await screen.findByText("测试-甲公司项目（演示）")).toBeInTheDocument()
    expect(window.location.pathname).toBe("/company/overview")
    expect(screen.queryByText("测试-乙公司项目（演示）")).not.toBeInTheDocument()
    expect(screen.getByText("¥1,234,567.50")).toBeInTheDocument()
    expect(screen.getByText("点击修改")).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(3)
  })
})

describe("平台管理员（演示）", () => {
  const source = createDemoAccessSource(DEMO_PLATFORM_ADMIN)

  it("平台侧栏收敛为六个入口，概览可下钻，用户统计和三级主管部门保留在用户与组织", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/platform/home/overview")) {
        return jsonResponse({
          asOf: "2026-03-05 10:00", page: 1, pageSize: 5, companies: 2, projects: 3, review: 1, overdue: 1, missing: 0, pending: 1,
          customerTotal: 2,
          usage: { active: 1, projects: 2, users: 4, new: 2, activated: 1, open: 1, review: 0, unactivated: 1 },
          overdueAmount: "200.10", trend: [{ month: "2026-03", approved: "0", net: "0" }], customers: [],
        })
      }
      return jsonResponse({ items: [], total: 0, page: 1, pageSize: 10 })
    })
    vi.stubGlobal("fetch", fetchMock)
    setToken("test-platform-overview", false)
    const user = userEvent.setup()
    window.history.pushState({}, "", "/platform/home/users")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/platform/home/users"
        platformHomeUsersApi={demoPlatformUsersApi()}
      />,
    )

    expect(await screen.findByRole("heading", { level: 2, name: "平台概览" })).toBeInTheDocument()
    const links = within(rail()).getAllByRole("link")
    expect(links.map((link) => link.textContent)).toEqual([
      "平台概览", "监理公司", "用户与组织", "收费概览", "项目收费", "知识库",
    ])
    expect(within(rail()).queryByRole("link", { name: "新增项目申请" })).not.toBeInTheDocument()
    const approvalLinks = links
      .map((link) => link.getAttribute("href"))
      .filter((href) => href?.startsWith("/platform/approvals/"))
    expect(approvalLinks).toEqual([])
    expect(within(rail()).queryByText("待审核项目")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "通知" })).not.toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "项目收费" })).toHaveAttribute("href", "/platform/projects")
    expect(within(rail()).getByRole("link", { name: "平台概览" })).toHaveAttribute(
      "href",
      "/platform/home/users",
    )
    expect(within(rail()).getByRole("link", { name: "用户与组织" })).toHaveAttribute("href", "/platform/users")
    expect(await screen.findByText("¥200.10")).toBeInTheDocument()
    expect(screen.getByText("新客激活率")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /待跟进客户/u }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("view=open"))).toBe(true))
    await user.click(screen.getByRole("button", { name: /待核价项目/u }))
    await waitFor(() => expect(window.location.search).toBe("?billing=review"))
    await user.click(within(rail()).getByRole("link", { name: "用户与组织" }))
    await user.click(await screen.findByRole("tab", { name: "主管部门" }))
    expect(window.location.pathname).toBe("/platform/users/authority/province")
    await user.click(await screen.findByLabelText("部门级别"))
    for (const label of ["省级", "市级", "区级"]) {
      expect(await screen.findByRole("option", { name: label })).toBeInTheDocument()
    }
    await user.click(screen.getByRole("option", { name: "区级" }))
    expect(window.location.pathname).toBe("/platform/users/authority/district")
    await user.click(screen.getByRole("tab", { name: "用户统计" }))
    expect(await screen.findByRole("heading", { level: 2, name: "用户信息统计" })).toBeInTheDocument()
    expect(within(rail()).getByText("岚云监理管理系统")).toBeInTheDocument()
    expect(within(rail()).getByText("Lanyun CSPMS")).toBeInTheDocument()
    expect(rail().style.width).toBe("232px")
    expect(document.querySelector('.ly-brand__name > b')).not.toBeNull()
    expect(document.querySelector('.ly-brand__name > small[data-latin]')).not.toBeNull()
    expect(await screen.findByText("单位总数")).toBeInTheDocument()
  })

  it("价格统计页按平台门闸渲染项目价目列表", async () => {
    window.history.pushState({}, "", "/platform/home/prices")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/platform/home/prices"
        platformHomePricesApi={demoPlatformPricesApi()}
      />,
    )

    expect(await screen.findByRole("heading", { level: 2, name: "价格统计" })).toBeInTheDocument()
    expect(
      await screen.findByRole("columnheader", { name: "项目名称" }),
    ).toBeInTheDocument()
    expect(await screen.findByText("测试-监理项目甲（演示）")).toBeInTheDocument()
    expect(screen.queryByText("P-01")).not.toBeInTheDocument()
  })

  it("/platform 与 /platform/home 重定向到 /platform/home/users", async () => {
    window.history.pushState({}, "", "/platform")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/platform"
        platformHomeUsersApi={demoPlatformUsersApi()}
      />,
    )
    await waitFor(() => {
      expect(window.location.pathname).toBe("/platform/home/users")
    })
  })

  it("平台管理员深链 /platform/users 渲染全系统用户管理页，不再走占位页", async () => {
    const emptyPage = {
      ok: true as const,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    }
    const platformUsersApi: PlatformUsersApi = {
      list: vi.fn(async () => emptyPage),
      detail: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      activate: vi.fn(),
      deactivate: vi.fn(),
      remove: vi.fn(),
      resetPassword: vi.fn(),
      batchDelete: vi.fn(),
      listTenantCandidates: vi.fn(async () => ({
        ok: true as const,
        data: { items: [], total: 0, page: 1, pageSize: 20 },
      })),
    }
    window.history.pushState({}, "", "/platform/users")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/platform/users"
        platformUsersApi={platformUsersApi}
      />,
    )

    expect(
      await screen.findByRole("heading", { level: 2, name: "全系统用户管理" }),
    ).toBeInTheDocument()
    expect(document.querySelector('[data-slot="platform-placeholder"]')).toBeNull()
    expect(window.location.pathname).toBe("/platform/users")
  })

  it("平台管理员深链 /platform/knowledge 渲染平台知识管理库", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/platform/knowledge/folders")) {
        return new Response(
          JSON.stringify({
            folders: [
              { code: "kb270", name: "平台知识库（国标）", count: 0, readOnly: false },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )
      }
      return new Response(JSON.stringify({ items: [], total: 0, page: 1, pageSize: 10 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    vi.stubGlobal("fetch", fetchMock)
    try {
      window.history.pushState({}, "", "/platform/knowledge")
      render(<AppRouter accessSource={source} initialPathname="/platform/knowledge" />)
      expect(
        await screen.findByRole("heading", { level: 2, name: "平台知识管理库" }),
      ).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "上传" })).toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(["new-project", "price-negotiation", "project-close"])("平台原有审批链接 %s 已下线", (queue) => {
    const path = `/platform/approvals/${queue}`
    window.history.pushState({}, "", path)
    render(<AppRouter accessSource={source} initialPathname={path} />)
    expect(screen.getByRole("heading", { level: 2, name: "页面不存在" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "审核" })).not.toBeInTheDocument()
  })

  it("平台项目链接打开项目收费", async () => {
    window.history.pushState({}, "", "/platform/projects")
    render(<AppRouter accessSource={source} initialPathname="/platform/projects" />)
    expect(await screen.findByRole("heading", { level: 2, name: "项目收费" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="platform-placeholder"]')).toBeNull()
    await waitFor(() => {
      expect(window.location.pathname).toBe("/platform/projects")
    })
  })

  it.each(platformPartyRoutes)("平台管理员直达 $path 可打开 $label 新建表单", async ({ path, label, type }) => {
    const fetchMock = vi.fn(async () => jsonResponse({ items: [], total: 0, page: 1, pageSize: 10 }))
    vi.stubGlobal("fetch", fetchMock)
    setToken("test-platform-party-route", false)
    window.history.pushState({}, "", path)
    render(<AppRouter accessSource={source} initialPathname={path} />)

    expect(window.location.pathname).toBe(path)
    expect(within(rail()).getByRole("link", { name: "用户与组织" })).toHaveAttribute("href", path)
    expect(await screen.findByRole("tab", { name: label })).toHaveAttribute("aria-selected", "true")
    expect(await screen.findByRole("heading", { level: 2, name: label })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="platform-placeholder"]')).toBeNull()
    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(`/platform/party-accounts?type=${type}&`),
      expect.objectContaining({ method: "GET" }),
    )

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: `新增${label}` }))
    expect(await screen.findByRole("dialog", { name: `新增${label}` })).toBeInTheDocument()
  })
})

describe("非平台用户访问平台分区", () => {
  it("公司管理员深链 /platform/home/users 为 403，侧栏无平台菜单", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/platform/home/users")
    render(<AppRouter accessSource={source} initialPathname="/platform/home/users" />)

    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="error-page"][data-code="403"]')).toBeTruthy()
    expect(screen.queryByRole("complementary", { name: "侧边导航" })).not.toBeInTheDocument()
  })

  it("普通用户与外部联系人深链 /platform/home/users 均为 403", () => {
    for (const fixture of [DEMO_COMPANY_USER, DEMO_EXT_CONTRACTOR]) {
      const source = createDemoAccessSource(fixture)
      window.history.pushState({}, "", "/platform/home/users")
      const view = render(<AppRouter accessSource={source} initialPathname="/platform/home/users" />)
      expect(screen.getByText("403")).toBeInTheDocument()
      expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
      view.unmount()
    }
  })

  it("公司管理员与普通用户深链 /platform/knowledge 均为 403，不渲染平台知识库", () => {
    for (const fixture of [DEMO_COMPANY_ADMIN, DEMO_COMPANY_USER]) {
      const source = createDemoAccessSource(fixture)
      window.history.pushState({}, "", "/platform/knowledge")
      const view = render(<AppRouter accessSource={source} initialPathname="/platform/knowledge" />)
      expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
      expect(screen.queryByRole("heading", { level: 2, name: "平台知识管理库" })).not.toBeInTheDocument()
      view.unmount()
    }
  })

  it("公司管理员不能打开平台收费页，旧审批链接均为 404", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    for (const [path, code] of [
      ["/platform/projects", "403"],
      ["/platform/approvals/new-project", "404"],
      ["/platform/approvals/price-negotiation", "404"],
      ["/platform/approvals/project-close", "404"],
    ] as const) {
      window.history.pushState({}, "", path)
      const view = render(<AppRouter accessSource={source} initialPathname={path} />)
      const name = code === "403" ? "没有访问权限" : "页面不存在"
      expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument()
      expect(document.querySelector(`[data-slot="error-page"][data-code="${code}"]`)).toBeTruthy()
      view.unmount()
    }
  })

  it("公司管理员深链三个平台主管部门入口均为 403", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    for (const path of [
      "/platform/authority/province",
      "/platform/authority/city",
      "/platform/authority/district",
    ]) {
      window.history.pushState({}, "", path)
      const view = render(<AppRouter accessSource={source} initialPathname={path} />)
      expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
      expect(document.querySelector('[data-slot="error-page"][data-code="403"]')).toBeTruthy()
      expect(document.querySelector('[data-slot="party-platform-page"]')).toBeNull()
      view.unmount()
    }
  })

  it.each(platformPartyRoutes)("非平台管理员直达 $path 为 403，无法操作", ({ path, label }) => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    setToken("test-company-party-route", false)
    window.history.pushState({}, "", path)
    render(<AppRouter accessSource={createDemoAccessSource(DEMO_COMPANY_ADMIN)} initialPathname={path} />)

    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(screen.getByText("403")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: `${label}账号设置` })).not.toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: label })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: `新增${label}` })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("公司管理员、普通、只读、特殊、外部账号深链 /platform/home/prices 均为 403", () => {
    const readonlyFixture = {
      ...DEMO_COMPANY_USER,
      companyPermissions: [],
      tenants: [
        {
          ...DEMO_COMPANY_USER.tenants[0]!,
          role: "company_readonly" as const,
          permissions: [],
        },
      ],
    }
    const specialFixture = {
      ...DEMO_COMPANY_USER,
      companyPermissions: [],
      tenants: [
        {
          ...DEMO_COMPANY_USER.tenants[0]!,
          role: "company_special" as const,
          permissions: [],
        },
      ],
    }

    for (const fixture of [
      DEMO_COMPANY_ADMIN,
      DEMO_COMPANY_USER,
      readonlyFixture,
      specialFixture,
      DEMO_EXT_CONTRACTOR,
    ]) {
      const source = createDemoAccessSource(fixture)
      window.history.pushState({}, "", "/platform/home/prices")
      const view = render(<AppRouter accessSource={source} initialPathname="/platform/home/prices" />)
      expect(screen.getByText("403")).toBeInTheDocument()
      expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
      view.unmount()
    }
  })
})

describe("普通用户（演示）", () => {
  const source = createDemoAccessSource(DEMO_COMPANY_USER)

  it("侧栏仅 3 项", () => {
    window.history.pushState({}, "", "/company/overview")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/company/overview"
        companyOverviewApi={demoOverviewApi()}
      />,
    )
    const links = within(rail()).getAllByRole("link")
    expect(links).toHaveLength(3)
  })

  it("手输无权路径显示 403", () => {
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(screen.getByText("403")).toBeInTheDocument()
    expect(screen.getByRole("main").querySelector('[data-slot="error-page"][data-code="403"]')).toBeTruthy()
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
    expect(within(rail()).getByRole("link", { name: "首页" })).toBeInTheDocument()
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
  it("有权限：菜单链接可点且页面可进入", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/members")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/company/members"
        companyMembersApi={demoMembersApi()}
      />,
    )
    const link = within(rail()).getByRole("link", { name: "公司用户管理" })
    expect(link).toHaveAttribute("href", "/company/members")
    expect(await screen.findByRole("heading", { level: 2, name: "公司成员" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: "没有访问权限" })).not.toBeInTheDocument()
  })

  it("无权限：菜单不显示且深链 403", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)
    expect(within(rail()).queryByRole("link", { name: "公司用户管理" })).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="error-page"][data-code="403"]')).toBeTruthy()
  })
})

describe("双向权限：project.approval.view", () => {
  it("有权限：菜单可见且可进入审批页", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-001/approvals")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/approvals"
        approvalsApi={demoApprovalsApi()}
      />,
    )
    const link = within(rail()).getByRole("link", { name: "总监审批" })
    expect(link).toHaveAttribute("href", "/projects/demo-pid-001/approvals")
    // 等待真实的懒加载模块和 React 提交完成，再校验审批页，避免首次编译与 DOM 查询竞争。
    await act(async () => {
      await vi.dynamicImportSettled()
    })
    expect(await screen.findByRole("heading", { level: 2, name: "总监审批" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "每日记录审批" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    expect(screen.getByRole("tab", { name: "监理周报审批" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: /通知单-即时审批/u })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    )
    expect(screen.queryByRole("heading", { level: 2, name: "没有访问权限" })).not.toBeInTheDocument()
  })

  it("无权限：菜单不可见且深链 403", () => {
    const source = createDemoAccessSource(DEMO_EXT_OWNER)
    window.history.pushState({}, "", "/projects/demo-pid-001/approvals")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001/approvals" />)
    expect(within(rail()).queryByRole("link", { name: "总监审批" })).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="error-page"][data-code="403"]')).toBeTruthy()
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

  it("/projects/<pid> 重定向到 home", async () => {
    window.history.pushState({}, "", "/projects/demo-pid-001")
    render(<AppRouter accessSource={source} initialPathname="/projects/demo-pid-001" />)
    await waitFor(() => {
      expect(window.location.pathname).toBe("/projects/demo-pid-001/home")
    })
    expect(screen.getByRole("status")).toHaveTextContent("项目首页")
  })
})

describe("菜单导航与历史", () => {
  it("点击菜单后 pathname、选中项与内容区同步更新，后退可还原", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/company/overview"
        companyMembersApi={demoMembersApi()}
        companyOverviewApi={demoOverviewApi()}
      />,
    )

    expect(await screen.findByRole("heading", { level: 2, name: "项目总览" })).toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "首页" })).toHaveAttribute("aria-current", "page")

    await user.click(within(rail()).getByRole("link", { name: "公司用户管理" }))

    expect(window.location.pathname).toBe("/company/members")
    expect(await screen.findByRole("heading", { level: 2, name: "公司成员" })).toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "公司用户管理" })).toHaveAttribute("aria-current", "page")
    expect(within(rail()).getByRole("link", { name: "首页" })).not.toHaveAttribute("aria-current")

    window.history.back()
    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    expect(await screen.findByRole("heading", { level: 2, name: "项目总览" })).toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "首页" })).toHaveAttribute("aria-current", "page")
  })
})

describe("深链项目 records", () => {
  it("直接打开 records 渲染每日记录页面、分组与子类型页签", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-001/records")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/records"
        dailyRecordsApi={demoDailyRecordsApi()}
      />,
    )
    expect(await screen.findByRole("heading", { level: 2, name: "每日记录" })).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "选择记录分组" }))
    expect(screen.getByRole("tab", { name: "施工情况" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("tab", { name: /巡视检查/u })).toBeInTheDocument()
    await user.keyboard("{Escape}")
    expect(screen.getByRole("tab", { name: "施工环境情况" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "监理周报" })).toHaveAttribute(
      "href",
      "/projects/demo-pid-001/records/weekly",
    )
    expect(await screen.findByRole("status")).toHaveTextContent("还没有施工环境情况记录")
  })

  it("从每日记录页点击监理周报链接后渲染周报页面", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    const user = userEvent.setup()
    window.history.pushState({}, "", "/projects/demo-pid-001/records")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/records"
        dailyRecordsApi={demoDailyRecordsApi()}
        weeklyReportsApi={demoWeeklyReportsApi()}
      />,
    )
    expect(await screen.findByRole("heading", { level: 2, name: "每日记录" })).toBeInTheDocument()

    await user.click(screen.getByRole("link", { name: "监理周报" }))

    expect(window.location.pathname).toBe("/projects/demo-pid-001/records/weekly")
    expect(await screen.findByRole("heading", { level: 2, name: "监理周报" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: "每日记录" })).not.toBeInTheDocument()
  })

  it("records/weekly 渲染监理周报，菜单仍高亮每日记录", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-001/records/weekly")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/records/weekly"
        weeklyReportsApi={demoWeeklyReportsApi()}
      />,
    )
    expect(await screen.findByRole("heading", { level: 2, name: "监理周报" })).toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "每日记录" })).toHaveAttribute("aria-current", "page")
    expect(screen.getByRole("button", { name: "返回每日记录" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "写周报" })).not.toBeInTheDocument()
  })

  it("有创建权限的成员看到写周报按钮", async () => {
    const source = createDemoAccessSource({
      ...DEMO_COMPANY_ADMIN,
      projectPermissionsById: {
        ...DEMO_COMPANY_ADMIN.projectPermissionsById,
        "demo-pid-001": [
          "project.home.view",
          "project.record.view",
          "project.record.create",
          "project.record.update_own",
        ],
      },
    })
    window.history.pushState({}, "", "/projects/demo-pid-001/records/weekly")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/records/weekly"
        weeklyReportsApi={demoWeeklyReportsApi()}
      />,
    )
    expect(await screen.findByRole("heading", { level: 2, name: "监理周报" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "写周报" })).toBeInTheDocument()
  })

  it("切回项目时同步办结和重启，待办查询失败时仍保持只读", async () => {
    const path = "/projects/demo-pid-001/records/weekly"
    const source = createDemoAccessSource({
      ...DEMO_COMPANY_ADMIN,
      projectPermissionsById: {
        "demo-pid-001": ["project.home.view", "project.record.view", "project.record.create"],
      },
    })
    let status = "closing"
    const fetchTasks = vi.fn(async () => status === "offline"
      ? jsonResponse({ code: "UNAVAILABLE", message: "测试-暂时不可用" }, 503)
      : jsonResponse({ projectStatus: status, records: [] }))
    vi.stubGlobal("fetch", fetchTasks)
    setToken("test-project-status", false)
    window.history.pushState({}, "", path)
    render(<AppRouter accessSource={source} initialPathname={path} weeklyReportsApi={demoWeeklyReportsApi()} />)

    const addButton = () => screen.queryByRole("button", { name: "写周报" })
    const refresh = async (next: string) => {
      status = next
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"))
      })
    }
    await screen.findByRole("button", { name: "项目待办 0 项" })
    expect(addButton()).toBeInTheDocument()
    await refresh("closed")
    expect(screen.getByText(/当前项目仅可查阅记录/)).toBeInTheDocument()
    expect(addButton()).not.toBeInTheDocument()
    await refresh("offline")
    expect(screen.getByRole("button", { name: "项目待办" })).toBeInTheDocument()
    expect(addButton()).not.toBeInTheDocument()
    await refresh("closed")
    expect(screen.getByRole("button", { name: "项目待办 0 项" })).toBeInTheDocument()
    expect(addButton()).not.toBeInTheDocument()
    await refresh("in_progress")
    expect(screen.queryByText(/当前项目仅可查阅记录/)).not.toBeInTheDocument()
    expect(addButton()).toBeInTheDocument()
    expect(window.location.pathname).toBe(path)
  })

  it("没有 record.view 的外部成员深链 403", () => {
    const source = createDemoAccessSource(DEMO_EXT_CONTRACTOR)
    window.history.pushState({}, "", "/projects/demo-pid-001/records/weekly")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/records/weekly"
        weeklyReportsApi={demoWeeklyReportsApi()}
      />,
    )
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
  })

  it("从每日记录页点击监理月报链接后渲染月报页面", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    const user = userEvent.setup()
    window.history.pushState({}, "", "/projects/demo-pid-001/records")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/records"
        dailyRecordsApi={demoDailyRecordsApi()}
        monthlyReportsApi={demoMonthlyReportsApi()}
      />,
    )
    expect(screen.getByRole("link", { name: "监理月报" })).toHaveAttribute(
      "href",
      "/projects/demo-pid-001/records/monthly",
    )

    await user.click(screen.getByRole("link", { name: "监理月报" }))

    expect(window.location.pathname).toBe("/projects/demo-pid-001/records/monthly")
    expect(await screen.findByRole("heading", { level: 2, name: "监理月报" })).toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "每日记录" })).toHaveAttribute("aria-current", "page")
    expect(screen.getByRole("button", { name: "返回每日记录" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "写月报" })).not.toBeInTheDocument()
  })
})

describe("深链项目 hazards", () => {
  it("直接打开 hazards 渲染危大管理页面，不再显示占位页", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/projects/demo-pid-001/hazards")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/projects/demo-pid-001/hazards"
        hazardsApi={demoHazardsApi()}
      />,
    )
    expect(await screen.findByRole("heading", { level: 2, name: "危大管理" })).toBeInTheDocument()
    expect(
      await screen.findByText("开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。"),
    ).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "状态 1" })).toHaveTextContent("未进行")
    // 演示公司管理员只有 hazard.view，不应看到添加记录。
    expect(screen.queryByRole("button", { name: "新增危大工程" })).not.toBeInTheDocument()
  })
})

describe("403 返回按钮可聚焦", () => {
  it("返回按钮可聚焦且点击后离开 403 页", async () => {
    const user = userEvent.setup()
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/company/members")
    render(<AppRouter accessSource={source} initialPathname="/company/members" />)

    const back = screen.getByRole("button", { name: /返回/u })
    let focused = false
    for (let i = 0; i < 15; i++) {
      await user.tab()
      if (document.activeElement === back) {
        focused = true
        break
      }
    }
    expect(focused).toBe(true)
    await user.click(back)
    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    expect(screen.queryByText("403")).not.toBeInTheDocument()
  })
})
describe("双向权限：company.party.view（参建单位页面）", () => {
  it("有权限：渲染参建单位三个 tab 与写操作按钮", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/parties")
    render(<AppRouter accessSource={source} initialPathname="/company/parties" />)
    expect(await screen.findByRole("heading", { level: 2, name: "参建单位" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "主管部门" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "建设单位" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "施工单位" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /新增参建单位/ })).toBeInTheDocument()
  })

  it("无权限：菜单不显示且深链 403", () => {
    const source = createDemoAccessSource(DEMO_COMPANY_USER)
    window.history.pushState({}, "", "/company/parties")
    render(<AppRouter accessSource={source} initialPathname="/company/parties" />)
    expect(screen.queryByRole("heading", { level: 2, name: "参建单位" })).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
  })

  it("双公司账号：项目候选只含当前公司项目，切公司后随之切换", async () => {
    const user = userEvent.setup()
    const tenantAProjects = [
      demoProjectFixture("demo-pid-001", "测试-监理项目甲（演示）", "PRJ-DEMO-A1"),
      demoProjectFixture("demo-pid-002", "测试-监理项目乙（演示）", "PRJ-DEMO-B1"),
      demoProjectFixture("demo-pid-closed", "测试-已结束项目（演示）", "PRJ-DEMO-C1"),
    ]
    const tenantBProjects = [
      demoProjectFixture("demo-pid-t2", "测试-乙公司专属项目（演示）", "PRJ-DEMO-T2"),
    ]
    vi.mocked(listCompanyProjects).mockImplementation(async () => {
      const items = getApiActiveTenantId() === "demo-tenant-02" ? tenantBProjects : tenantAProjects
      return {
        ok: true,
        data: { items, total: items.length, page: 1, pageSize: 50 },
      }
    })
    window.history.pushState({}, "", "/company/parties")
    render(<TenantSwitchingPartiesApp />)

    expect(screen.getByRole("heading", { level: 2, name: "参建单位" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    let dialog = await screen.findByRole("dialog", { name: "新增主管部门" })

    // 甲公司：首联系人项目含甲公司项目与已结束项目（与公司项目页「全部状态」一致），
    // 不含乙公司专属项目。
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "首联系人项目 测试-监理项目甲（演示）",
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole("checkbox", {
        name: "首联系人项目 测试-监理项目乙（演示）",
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole("checkbox", {
        name: "首联系人项目 测试-已结束项目（演示）",
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole("checkbox", {
        name: /首联系人项目 测试-乙公司专属项目（演示）/u,
      }),
    ).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "取消" }))
    // 关联项目区块同样只含甲公司项目。
    await user.click(screen.getByRole("tab", { name: "建设单位" }))
    await user.click(screen.getByRole("button", { name: /新增参建单位/ }))
    dialog = await screen.findByRole("dialog", { name: "新增建设单位" })
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "关联项目 测试-监理项目甲（演示）",
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole("checkbox", {
        name: /关联项目 测试-乙公司专属项目（演示）/u,
      }),
    ).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "取消" }))
    // 切到乙公司：页面按公司重挂，候选只剩乙公司项目。
    await user.click(within(rail()).getByRole("button", { name: "当前公司：测试-监理公司（演示），切换公司" }))
    await user.click(await screen.findByRole("option", { name: "测试-第二公司（演示）" }))
    // 切公司会落到公司首页，再从侧栏回到主管部门管理页。
    await waitFor(() => {
      expect(window.location.pathname).toBe("/company/overview")
    })
    await user.click(within(rail()).getByRole("link", { name: "主管部门管理" }))
    expect(await screen.findByRole("heading", { level: 2, name: "主管部门管理" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /新增主管部门/ }))
    dialog = await screen.findByRole("dialog", { name: "新增主管部门" })

    expect(
      await within(dialog).findByRole("checkbox", {
        name: "首联系人项目 测试-乙公司专属项目（演示）",
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole("checkbox", {
        name: /首联系人项目 测试-监理项目甲（演示）/u,
      }),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole("checkbox", {
        name: /首联系人项目 测试-已结束项目（演示）/u,
      }),
    ).not.toBeInTheDocument()
  })
})

describe("双向权限：company.overview.view（公司首页）", () => {
  it("有权限：显示总览页与项目卡片，菜单链接可进入", async () => {
    const source = createDemoAccessSource(DEMO_COMPANY_ADMIN)
    window.history.pushState({}, "", "/company/overview")
    render(
      <AppRouter
        accessSource={source}
        initialPathname="/company/overview"
        companyOverviewApi={demoOverviewApi()}
      />,
    )
    expect(within(rail()).getByRole("link", { name: "首页" })).toHaveAttribute(
      "href",
      "/company/overview",
    )
    expect(await screen.findByRole("heading", { level: 2, name: "项目总览" })).toBeInTheDocument()
    expect(await screen.findByText("测试-监理项目甲（演示）")).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: "没有访问权限" })).not.toBeInTheDocument()
  })

  it("外部联系人无权限：菜单不显示且深链 403", () => {
    const source = createDemoAccessSource(DEMO_EXT_CONTRACTOR)
    window.history.pushState({}, "", "/company/overview")
    render(<AppRouter accessSource={source} initialPathname="/company/overview" />)
    expect(within(rail()).queryByRole("link", { name: "首页" })).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeInTheDocument()
    expect(document.querySelector('[data-slot="error-page"][data-code="403"]')).toBeTruthy()
  })
})
