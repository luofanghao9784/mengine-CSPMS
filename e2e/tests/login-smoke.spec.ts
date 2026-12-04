import { expect, test } from "@playwright/test"

import { COMPANY_NAV_LINK_LABELS, EXTERNAL_PROJECT_NAV_LINK_LABELS } from "../lib/expected-nav"
import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"
import { openUserMenuAndLogout } from "../lib/user-menu"

const credentials = loadSeedCredentials()

function companyNav(page: import("@playwright/test").Page) {
  return page.getByRole("navigation", { name: "主导航" })
}

test.describe("登录通路冒烟", () => {
  test("公司管理员 a_owner 登录后落到公司总览且侧栏 6 项", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password)

    await expect(page).toHaveURL(/\/company\/overview$/)
    await expect(page.getByRole("heading", { level: 2, name: "项目总览" })).toBeVisible()
    const countCards = page.getByRole("region", { name: "项目状态计数" })
    await expect(countCards).toBeVisible()
    for (const label of ["三态项目合计", "商议中", "进行中", "结束申请中"]) {
      await expect(countCards.getByText(label, { exact: true })).toBeVisible()
    }
    const nav = companyNav(page)
    await expect(nav.getByRole("link")).toHaveCount(6)
    for (const label of COMPANY_NAV_LINK_LABELS) {
      await expect(nav.getByRole("link", { name: label })).toBeVisible()
    }
  })

  test("外部联系人 a_ext_contractor 登录后落到项目首页且侧栏 1 项", async ({ page }) => {
    const ext = accountByKey("a_ext_contractor", credentials)
    await submitLogin(page, ext.phone, ext.password)

    await expect(page).toHaveURL(/\/projects\/[^/]+\/home$/)
    await expect(page.getByRole("heading", { level: 2, name: "工程管理-数据看板", exact: true })).toBeVisible()
    const nav = companyNav(page)
    await expect(nav.getByRole("link")).toHaveCount(1)
    for (const label of EXTERNAL_PROJECT_NAV_LINK_LABELS) {
      await expect(nav.getByRole("link", { name: label })).toBeVisible()
    }
  })

  test("错误密码显示统一登录失败文案且留在登录页", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, "测试-错误口令（演示）")

    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("alert")).toHaveText("未能获取您的权限信息，请确认用户名或密码是否正确")
  })

  test("退出登录后回到登录页，后退为 about:blank 且再访受保护页须登录", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await openUserMenuAndLogout(page)
    await expect(page).toHaveURL(/\/login$/)

    await page.goBack()
    await expect(page).toHaveURL("about:blank")
    await page.goto("/company/overview")
    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible()
  })

  test("记住登录后退出，直接访问受保护页须回到登录", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)

    await openUserMenuAndLogout(page)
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