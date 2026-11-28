import { expect, test } from "@playwright/test"

import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"

const credentials = loadSeedCredentials()

function mainNavLinkCount(page: import("@playwright/test").Page): Promise<number> {
  return page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link")
    .count()
}

test.describe("登录通路冒烟", () => {
  test("公司管理员 a_owner 登录后落到公司总览且侧栏 6 项", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password)

    await expect(page).toHaveURL(/\/company\/overview$/)
    await expect(page.getByRole("status")).toContainText("项目总览")
    await expect(await mainNavLinkCount(page)).toBe(6)
  })

  test("外部联系人 a_ext_contractor 登录后落到项目首页且侧栏 1 项", async ({ page }) => {
    const ext = accountByKey("a_ext_contractor", credentials)
    await submitLogin(page, ext.phone, ext.password)

    await expect(page).toHaveURL(/\/projects\/[^/]+\/home$/)
    await expect(page.getByRole("status")).toContainText("项目首页")
    await expect(await mainNavLinkCount(page)).toBe(1)
  })

  test("错误密码显示「电话号或密码错误」且留在登录页", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, "测试-错误口令（演示）")

    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole("alert")).toHaveText("电话号或密码错误")
  })

  test("退出登录后回到登录页，后退无法进入受保护页", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password)
    await expect(page).toHaveURL(/\/company\/overview$/)

    await page.getByRole("button", { name: /（演示）/ }).click()
    await page.getByRole("menuitem", { name: "退出登录" }).click()
    await expect(page).toHaveURL(/\/login$/)

    await page.goBack()
    await expect(page).not.toHaveURL(/\/company\/overview$/)
    const afterBack = page.url()
    if (afterBack.endsWith("/login") || afterBack.includes("/login?")) {
      await expect(page.getByRole("heading", { name: "登录" })).toBeVisible()
    } else {
      await page.goto("/company/overview")
      await expect(page).toHaveURL(/\/login/)
      await expect(page.getByRole("heading", { name: "登录" })).toBeVisible()
    }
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