import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test"

import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"

/**
 * F-97-11 参建单位联系人账号端到端验收（CSP-288）。
 *
 * 覆盖：页面开户（首联系人）→ 外部账号首登强制改密 → 只进所选项目首页 →
 * 管理员停用 → 旧会话回登录页；同时验证一次性口令不进 trace/页面存储/URL。
 * 真实口令只存在测试进程内存，交给页面的响应一律替换为固定占位。
 */
const credentials = loadSeedCredentials()

const PLACEHOLDER_TEMPORARY_PASSWORD = "（测试）一次性口令占位"
const CONTACT_NEW_PASSWORD = "E2e-NewPass-123456"
const DEMO_PROJECT_NAME = "测试-项目进行中（演示）"
const COMPANY_NAV = "主导航"

function uniqueSuffix(): string {
  return `${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 90 + 10)}`
}

function companyAdmin() {
  return accountByKey("a_owner", credentials)
}

async function loginAsCompanyAdmin(page: Page): Promise<void> {
  const owner = companyAdmin()
  await submitLogin(page, owner.phone, owner.password, { remember: true })
  await expect(page).toHaveURL(/\/company\/overview$/)
}

function authToken(page: Page): Promise<string> {
  return page.evaluate(() => {
    const token =
      window.localStorage.getItem("mengine-auth-token") ??
      window.sessionStorage.getItem("mengine-auth-token")
    if (token === null) throw new Error("未找到当前登录令牌")
    return token
  })
}

async function companyApi(
  page: Page,
  request: APIRequestContext,
  tenantId: string,
  path: string,
  init: { method?: "GET" | "DELETE"; data?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const token = await authToken(page)
  const response = await request.fetch(path, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Tenant-Id": tenantId,
      ...(init.data === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.data === undefined ? {} : { data: init.data }),
  })
  const text = await response.text()
  let body: unknown = null
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown
    } catch {
      body = text
    }
  }
  return { status: response.status(), body }
}

interface PartyListBody {
  readonly items: readonly { readonly id: string; readonly name: string }[]
}

interface PartyDetailBody {
  readonly accounts: readonly { readonly memberId: string; readonly name: string }[]
}

async function cleanupParty(
  page: Page,
  request: APIRequestContext,
  tenantId: string | null,
  partyName: string,
): Promise<void> {
  if (tenantId === null) return
  const list = await companyApi(
    page,
    request,
    tenantId,
    `/api/company/parties?type=owner&page=1&pageSize=10&search=${encodeURIComponent(partyName)}`,
  )
  if (list.status !== 200) return
  const party = (list.body as PartyListBody).items.find((item) => item.name === partyName)
  if (party === undefined) return

  const detail = await companyApi(page, request, tenantId, `/api/company/parties/${party.id}?type=owner`)
  if (detail.status === 200) {
    for (const account of (detail.body as PartyDetailBody).accounts) {
      const deleted = await companyApi(
        page,
        request,
        tenantId,
        `/api/company/parties/${party.id}/contacts/${account.memberId}?type=owner`,
        { method: "DELETE" },
      )
      expect([204, 404]).toContain(deleted.status)
    }
  }
  const deletedParty = await companyApi(
    page,
    request,
    tenantId,
    `/api/company/parties/${party.id}?type=owner`,
    { method: "DELETE" },
  )
  expect([204, 404, 409]).toContain(deletedParty.status)
}

function rowByName(page: Page, name: string): Locator {
  return page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) })
}

/** 口令不使用 fill：只走键盘输入，减少 trace 中的明文风险。 */
async function typeSecret(locator: Locator, value: string): Promise<void> {
  await locator.focus()
  await locator.clear()
  await locator.page().keyboard.type(value)
}

test.describe("F-97-11 参建单位联系人账号", () => {
  test("页面开户 → 首登改密 → 项目首页 → 停用使旧会话失效", async ({
    page,
    browser,
    request,
  }) => {
    const suffix = uniqueSuffix()
    const unitName = `（测试）e2e建设单位${suffix}`
    const contactName = `（测试）e2e联系人${suffix}`
    const contactPhone = `1990087${suffix.slice(-4)}`
    const creditCode = `91350100MA${suffix.slice(-8)}`

    let tenantId: string | null = null
    page.on("request", (event) => {
      if (!event.url().includes("/api/company/")) return
      const header = event.headers()["x-tenant-id"]
      if (header !== undefined && header.length > 0) tenantId = header
    })

    let realTemporaryPassword: string | null = null
    await page.route("**/api/company/parties", async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      const header = route.request().headers()["x-tenant-id"]
      if (header !== undefined && header.length > 0) tenantId = header
      const response = await route.fetch()
      const body = (await response.json()) as Record<string, unknown>
      if (typeof body.temporaryPassword === "string") {
        realTemporaryPassword = body.temporaryPassword
      }
      await route.fulfill({
        response,
        json: { ...body, temporaryPassword: PLACEHOLDER_TEMPORARY_PASSWORD },
      })
    })

    await loginAsCompanyAdmin(page)
    await page.goto("/company/parties")
    await expect(page.getByRole("heading", { level: 2, name: "参建单位" })).toBeVisible()
    await page.getByRole("tab", { name: "建设单位" }).click()

    try {
      await page.getByRole("button", { name: /新增参建单位/ }).click()
      const dialog = page.getByRole("dialog", { name: /新增建设单位/ })
      await expect(dialog).toBeVisible()
      await dialog.getByLabel(/单位名称/).fill(unitName)
      await dialog.getByLabel(/统一社会信用代码/).fill(creditCode)
      await dialog.getByLabel("首联系人姓名").fill(contactName)
      await dialog.getByLabel("首联系人联系电话").fill(contactPhone)

      const linkedProject = dialog.getByRole("checkbox", {
        name: `关联项目 ${DEMO_PROJECT_NAME}`,
        exact: true,
      })
      await expect(linkedProject).toBeVisible()
      await linkedProject.check()
      const firstContactProject = dialog.getByRole("checkbox", {
        name: `首联系人项目 ${DEMO_PROJECT_NAME}`,
        exact: true,
      })
      await expect(firstContactProject).toBeVisible()
      await firstContactProject.check()
      await expect(dialog.getByRole("checkbox", { name: "首联系人访问权限 首页" })).toBeChecked()

      await dialog.getByRole("button", { name: "保存" }).click()

      const credential = page.getByRole("dialog", { name: "临时口令（仅显示一次）" })
      await expect(credential).toBeVisible()
      await expect(credential.getByTestId("one-time-password")).toHaveText(
        PLACEHOLDER_TEMPORARY_PASSWORD,
      )
      expect(realTemporaryPassword).not.toBeNull()

      const storageState = await page.evaluate(() => ({
        search: window.location.search,
        local: JSON.stringify(window.localStorage),
        session: JSON.stringify(window.sessionStorage),
      }))
      expect(storageState.search).not.toContain(PLACEHOLDER_TEMPORARY_PASSWORD)
      expect(storageState.local).not.toContain(PLACEHOLDER_TEMPORARY_PASSWORD)
      expect(storageState.session).not.toContain(PLACEHOLDER_TEMPORARY_PASSWORD)
      expect(storageState.local).not.toContain(contactPhone)
      expect(storageState.session).not.toContain(contactPhone)

      await credential.getByRole("button", { name: "我已记录" }).click()
      await expect(page.getByTestId("one-time-password")).toHaveCount(0)

      // 外部账号首登：强制改密后只进入所选项目的首页菜单。
      const contactContext = await browser.newContext()
      const contactPage = await contactContext.newPage()
      try {
        await submitLogin(contactPage, contactPhone, realTemporaryPassword!)
        await expect(
          contactPage.getByRole("heading", { level: 1, name: "修改密码" }),
        ).toBeVisible()
        await typeSecret(contactPage.getByLabel("原密码", { exact: true }), realTemporaryPassword!)
        await typeSecret(contactPage.getByLabel("新密码", { exact: true }), CONTACT_NEW_PASSWORD)
        await typeSecret(contactPage.getByLabel("确认新密码", { exact: true }), CONTACT_NEW_PASSWORD)
        await contactPage.getByRole("button", { name: "修改密码" }).click()

        await expect(contactPage).toHaveURL(/\/projects\/[^/]+\/home$/)
        const navigation = contactPage.getByRole("navigation", { name: COMPANY_NAV })
        const home = navigation.getByRole("link", { name: "首页", exact: true })
        await expect(navigation.getByRole("link")).toHaveCount(1)
        await expect(home).toBeVisible()
        await expect(home).toHaveAttribute("href", new URL(contactPage.url()).pathname)
        await expect(contactPage.getByRole("heading", { level: 1, name: "项目首页", exact: true })).toBeVisible()
        for (const name of ["主管部门管理", "建设单位管理", "施工单位管理"]) {
          await expect(contactPage.getByRole("link", { name })).toHaveCount(0)
        }
        await expect(contactPage.getByRole("link", { name: "公司用户管理" })).toHaveCount(0)
        await expect(contactPage.getByRole("link", { name: "项目管理" })).toHaveCount(0)

        // 管理员停用联系人：外部账号刷新后回登录页。
        await page.getByRole("searchbox", { name: "按单位名称筛选", exact: true }).fill(unitName)
        await page.getByRole("button", { name: "查询", exact: true }).click()
        const unitRow = rowByName(page, unitName)
        await expect(unitRow).toBeVisible()
        await unitRow.getByRole("button", { name: "联系人", exact: true }).click()

        const accountRow = rowByName(page, contactName)
        await expect(accountRow).toBeVisible()
        await accountRow.getByRole("button", { name: "更多操作", exact: true }).click()
        await page.getByRole("dialog", { name: "更多操作" }).getByRole("button", { name: "停用", exact: true }).click()
        const confirm = page.getByRole("dialog", { name: "停用联系人？" })
        await confirm.getByRole("button", { name: "确认停用" }).click()
        await expect(rowByName(page, contactName).getByText("停用", { exact: true })).toBeVisible()

        await contactPage.reload()
        await expect(contactPage).toHaveURL((url) => url.pathname === "/login")
      } finally {
        await contactContext.close()
      }
    } finally {
      await cleanupParty(page, request, tenantId, unitName)
    }
  })
})