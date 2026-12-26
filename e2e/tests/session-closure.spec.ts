import { expect, test, type Locator, type Page } from "@playwright/test"

import { submitLogin, submitLoginOnCurrentPage } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"
import { openUserMenuAndLogout } from "../lib/user-menu"

const credentials = loadSeedCredentials()

const COMPANY_NAV = "主导航"

interface CompanyPageTarget {
  readonly path: string
  readonly breadcrumb: string
  readonly marker: (page: Page) => Locator
}

const DEEP_LINK_TARGETS: readonly CompanyPageTarget[] = [
  {
    path: "/company/projects",
    breadcrumb: "项目管理",
    marker: (page) => page.getByText("测试-项目进行中（演示）", { exact: true }),
  },
  {
    path: "/company/members",
    breadcrumb: "公司成员",
    marker: (page) => page.getByRole("heading", { level: 2, name: "公司成员" }),
  },
  {
    path: "/company/parties",
    breadcrumb: "参建单位",
    marker: (page) => page.getByRole("heading", { level: 2, name: "参建单位" }),
  },
  {
    path: "/company/workers",
    breadcrumb: "施工人员",
    marker: (page) => page.getByRole("heading", { level: 2, name: "施工人员管理" }),
  },
  {
    path: "/company/knowledge",
    breadcrumb: "公司知识库",
    marker: (page) => page.getByRole("heading", { level: 2, name: "公司知识库" }),
  },
]

interface CompanyRequestRecord {
  readonly url: string
  readonly tenantId: string | undefined
}

interface CompanyResponseRecord {
  readonly url: string
  readonly status: number
}

function isCompanyApiUrl(url: string): boolean {
  return new URL(url).pathname.startsWith("/api/company/")
}

/** 每页共 20 次；拆成两段各自 <30s，避免用调大超时的办法掩盖慢用例。 */
const ROUNDS_PER_TEST = 10

test.describe("M1 公司页深链 + 硬刷新：租户头不丢（每页共 20 次）", () => {
  for (const target of DEEP_LINK_TARGETS) {
    for (const offset of [0, ROUNDS_PER_TEST]) {
      const firstRound = offset + 1
      const lastRound = offset + ROUNDS_PER_TEST
      test(`${target.path} 第 ${firstRound}-${lastRound} 次深链与刷新均无 401/403 且带 X-Tenant-Id`, async ({
        page,
      }) => {
        const owner = accountByKey("a_owner", credentials)
        await submitLogin(page, owner.phone, owner.password, { remember: true })
        await expect(page).toHaveURL(/\/company\/overview$/)

        const requests: CompanyRequestRecord[] = []
        const responses: CompanyResponseRecord[] = []
        page.on("request", (request) => {
          if (!isCompanyApiUrl(request.url())) return
          requests.push({ url: request.url(), tenantId: request.headers()["x-tenant-id"] })
        })
        page.on("response", (response) => {
          if (!isCompanyApiUrl(response.url())) return
          responses.push({ url: response.url(), status: response.status() })
        })

        for (let round = firstRound; round <= lastRound; round += 1) {
          requests.length = 0
          responses.length = 0

          await page.goto(target.path)
          await page.waitForLoadState("networkidle")
          await page.reload()
          await page.waitForLoadState("networkidle")

          const label = `第 ${round} 轮 ${target.path}`
          expect(new URL(page.url()).pathname, label).toBe(target.path)
          await expect(page.locator('[data-slot="shell-breadcrumb-current"]')).toHaveText(
            target.breadcrumb,
          )
          await expect(target.marker(page)).toBeVisible()
          expect(
            await page.getByRole("heading", { level: 2, name: "没有访问权限" }).count(),
            label,
          ).toBe(0)

          const forbidden = responses.filter(
            (record) => record.status === 401 || record.status === 403,
          )
          expect(forbidden, `${label} 出现 401/403：${JSON.stringify(forbidden)}`).toEqual([])
          const missingTenant = requests.filter(
            (record) => record.tenantId === undefined || record.tenantId.length === 0,
          )
          expect(
            missingTenant,
            `${label} 有请求缺 X-Tenant-Id：${JSON.stringify(missingTenant)}`,
          ).toEqual([])
          expect(requests.length, `${label} 未观察到公司级请求`).toBeGreaterThan(0)
        }
      })
    }
  }
})

test.describe("M6 会话过期后书签深链项目页", () => {
  test("项目权限请求 401：过期回登录，重新登录后仍能看到项目业务内容", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.goto("/projects")
    await page.getByRole("button", { name: /测试-项目进行中（演示）/ }).click()
    await expect(page.getByRole("heading", { level: 1, name: "项目首页", exact: true })).toBeVisible()
    const projectPath = new URL(page.url()).pathname
    expect(projectPath).toMatch(/^\/projects\/[^/]+\/home$/)

    // 只拦截深链刷新后的项目权限请求，避免上一页尚未完成的首页请求提前清掉会话。
    const accessPath = `/api${projectPath.replace(/\/home$/, "/access")}`
    const expired = page.waitForResponse((response) => new URL(response.url()).pathname === accessPath)
    await page.route(`**${accessPath}`, (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          code: "UNAUTHENTICATED",
          message: "登录已失效（演示）",
          requestId: "req-e2e-project-expired",
        }),
      }),
    )
    await page.reload()
    expect((await expired).status()).toBe(401)

    await expect(page).toHaveURL(
      (url) => url.pathname === "/login" && url.searchParams.get("returnTo") === projectPath,
    )
    await expect(page.getByText("登录已过期，请重新登录", { exact: true })).toBeVisible()

    await page.unroute(`**${accessPath}`)
    await submitLoginOnCurrentPage(page, owner.phone, owner.password, { remember: true })

    await expect(page).toHaveURL((url) => url.pathname === projectPath)
    await expect(page.getByRole("heading", { level: 1, name: "项目首页", exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toHaveCount(0)
  })
})

test.describe("M6 会话过期闭环", () => {
  test("受保护页接口 401：提示过期、带 returnTo 回登录、重新登录后回原路径", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.route("**/api/company/**", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          code: "UNAUTHENTICATED",
          message: "登录已失效（演示）",
          requestId: "req-e2e-expired",
        }),
      }),
    )

    await page.goto("/company/projects")
    await expect(page).toHaveURL(/\/login\?returnTo=%2Fcompany%2Fprojects$/)
    await expect(page.getByText("登录已过期，请重新登录", { exact: true })).toBeVisible()

    await page.unroute("**/api/company/**")
    await submitLoginOnCurrentPage(page, owner.phone, owner.password, { remember: true })

    await expect(page).toHaveURL(/\/company\/projects$/)
    await expect(page.getByText("测试-项目进行中（演示）", { exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toHaveCount(0)
  })
})

test.describe("M7 登出后浏览器后退不显示业务数据", () => {
  test("登出前进入含数据的公司页，后退只回到登录页且业务内容不可见", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.getByRole("navigation", { name: COMPANY_NAV }).getByRole("link", { name: "项目管理" }).click()
    await expect(page).toHaveURL(/\/company\/projects$/)
    await expect(page.getByText("测试-项目进行中（演示）", { exact: true })).toBeVisible()

    await openUserMenuAndLogout(page)
    await expect(page).toHaveURL(/\/login$/)

    await page.goBack()

    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("heading", { level: 2, name: "登录", exact: true })).toBeVisible()
    await expect(page.getByText("测试-项目进行中（演示）", { exact: true })).toHaveCount(0)
    await expect(page.getByRole("navigation", { name: COMPANY_NAV })).toHaveCount(0)
  })
})

test.describe("M6 知识库文件请求令牌过期", () => {
  test("上传 401：提示过期并回知识库，重新登录后仍能进入公司知识库", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.goto("/company/knowledge")
    await expect(page.getByRole("heading", { level: 2, name: "公司知识库" })).toBeVisible()
    // 先等目录读请求完成，避免过早拦截读请求导致弹窗没有可选目录。
    await expect(page.getByRole("button", { name: /主管部门下发文件/ })).toBeVisible()

    await page.getByRole("button", { name: "上传", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "文档上传" })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel("文件", { exact: true }).setInputFiles({
      name: "测试-会话闭环上传.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4 测试"),
    })

    // 只在提交前拦截 POST 上传请求，读请求（列表/目录）已全部完成。
    await page.route("**/api/company/knowledge/files", (route) => {
      if (route.request().method() !== "POST") return route.continue()
      return route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          code: "UNAUTHENTICATED",
          message: "登录已失效（演示）",
          requestId: "req-e2e-knowledge-expired",
        }),
      })
    })

    await dialog.getByRole("button", { name: "确认上传", exact: true }).click()

    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/login" && url.searchParams.get("returnTo") === "/company/knowledge",
    )
    await expect(page.getByText("登录已过期，请重新登录", { exact: true })).toBeVisible()

    await page.unroute("**/api/company/knowledge/files")
    await submitLoginOnCurrentPage(page, owner.phone, owner.password, { remember: true })

    await expect(page).toHaveURL((url) => url.pathname === "/company/knowledge")
    await expect(page.getByRole("heading", { level: 2, name: "公司知识库" })).toBeVisible()
    await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toHaveCount(0)
  })
})

test.describe("M7 主动退出时令牌已过期", () => {
  test("登出接口 401：回登录页且不显示「登录已过期」", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.route("**/api/auth/logout", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          code: "UNAUTHENTICATED",
          message: "会话已吊销（演示）",
          requestId: "req-e2e-logout-expired",
        }),
      }),
    )

    await openUserMenuAndLogout(page)

    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole("heading", { level: 2, name: "登录", exact: true })).toBeVisible()
    await expect(page.getByText("登录已过期，请重新登录", { exact: true })).toHaveCount(0)
  })
})

test.describe("双向权限：无公司成员查看权限仍被拦", () => {
  test("只读账号 a_readonly 能进公司工作区，但深链 /company/members 仍是 403", async ({ page }) => {
    const readonly = accountByKey("a_readonly", credentials)
    await submitLogin(page, readonly.phone, readonly.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.goto("/company/members")

    await expect(page).toHaveURL(/\/company\/members$/)
    await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeVisible()
    await expect(page.getByText("403", { exact: true })).toBeVisible()
  })
})