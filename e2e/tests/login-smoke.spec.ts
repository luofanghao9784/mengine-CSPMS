import { expect, test } from "@playwright/test"

import { demoAccountDisplayName } from "../lib/demo-account-labels"
import { COMPANY_NAV_LINK_LABELS, EXTERNAL_PROJECT_NAV_LINK_LABELS } from "../lib/expected-nav"
import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"

const credentials = loadSeedCredentials()

function companyNav(page: import("@playwright/test").Page) {
  return page.getByRole("navigation", { name: "主导航" })
}

async function openUserMenuAndLogout(page: import("@playwright/test").Page, accountKey: string): Promise<void> {
  const displayName = demoAccountDisplayName(accountKey)
  await page.getByRole("button", { name: displayName }).click()
  await page.getByRole("menuitem", { name: "退出登录" }).click()
}

test.describe("登录通路冒烟", () => {
  test("公司管理员 a_owner 登录后落到公司总览且侧栏 6 项", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password)

    await expect(page).toHaveURL(/\/company\/overview$/)
    await expect(page.getByRole("status")).toContainText("项目总览")
    const nav = companyNav(page)
    await expect(nav.getByRole("link")).toHaveCount(7)
    for (const label of COMPANY_NAV_LINK_LABELS) {
      await expect(nav.getByRole("link", { name: label })).toBeVisible()
    }
  })

  test("外部联系人 a_ext_contractor 登录后落到项目首页且侧栏 1 项", async ({ page }) => {
    const ext = accountByKey("a_ext_contractor", credentials)
    await submitLogin(page, ext.phone, ext.password)

    await expect(page).toHaveURL(/\/projects\/[^/]+\/home$/)
    await expect(page.getByRole("status")).toContainText("项目首页")
    const nav = companyNav(page)
    await expect(nav.getByRole("link")).toHaveCount(1)
    for (const label of EXTERNAL_PROJECT_NAV_LINK_LABELS) {
      await expect(nav.getByRole("link", { name: label })).toBeVisible()
    }
  })

  test("错误密码显示「电话号或密码错误」且留在登录页", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, "测试-错误口令（演示）")

    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("alert")).toHaveText("电话号或密码错误")
  })

  test("退出登录后回到登录页，后退为 about:blank 且再访受保护页须登录", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await openUserMenuAndLogout(page, "a_owner")
    await expect(page).toHaveURL(/\/login$/)

    await page.goBack()
    await expect(page).toHaveURL("about:blank")
    await page.goto("/company/overview")
    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible()
  })

  test("记住密码后退出，直接访问受保护页须回到登录", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await openUserMenuAndLogout(page, "a_owner")
    await expect(page).toHaveURL(/\/login$/)

    await page.goto("/company/overview")
    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible()
  })

  test("未登录直接访问受保护页进入登录", async ({ page }) => {
    await page.goto("/company/overview")
    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible()
  })

  test("已登录访问 /login 会跳回落点", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.goto("/login")
    await expect(page).toHaveURL(/\/company\/overview$/)
  })
})

test.describe("双向权限：公司工作区", () => {
  test("外部联系人深链 /company/overview 显示 403", async ({ page }) => {
    const ext = accountByKey("a_ext_contractor", credentials)
    await submitLogin(page, ext.phone, ext.password, { remember: true })
    await expect(page).toHaveURL(/\/projects\/[^/]+\/home$/)

    await page.goto("/company/overview")
    await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeVisible()
    await expect(page.getByText("403")).toBeVisible()
  })
})