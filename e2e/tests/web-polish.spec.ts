import { expect, test } from "@playwright/test"

import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"

const credentials = loadSeedCredentials()

test("统计周期切换保留文字位置，减少动态效果时直接选中", async ({ page }) => {
  const admin = accountByKey("platform_admin", credentials)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await submitLogin(page, admin.phone, admin.password)
  const period = page.getByRole("group", { name: "统计周期" })
  const week = period.getByRole("button", { name: "近7天" })
  const month = period.getByRole("button", { name: "近30天" })
  await expect(week).toHaveAttribute("aria-pressed", "true")
  const indicator = () => period.evaluate((group) => {
    const style = getComputedStyle(group, "::before")
    return [style.transitionProperty, style.transitionDuration]
  })
  await expect.poll(indicator).toEqual(["translate", "0.2s"])
  const before = await month.boundingBox()
  await month.click()
  await expect(month).toHaveAttribute("aria-pressed", "true")
  await expect(week).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => period.evaluate((group) => getComputedStyle(group, "::before").translate))
    .toBe("calc(100% + 2px)")
  expect(await month.boundingBox()).toEqual(before)

  await page.emulateMedia({ reducedMotion: "reduce" })
  await week.focus()
  await page.keyboard.press("Space")
  await expect(week).toHaveAttribute("aria-pressed", "true")
  await expect(month).toHaveAttribute("aria-pressed", "false")
  // 全站减少动态效果规则将过渡时长统一压到 0.01ms，滑块还需彻底移除过渡属性。
  await expect.poll(indicator).toEqual(["none", "1e-05s"])
  expect(await period.evaluate((group) => group.getAnimations().length)).toBe(0)
  expect(await month.boundingBox()).toEqual(before)
})

test("用户管理的筛选与操作栏对齐列表两端，输入时保持原位", async ({ page }) => {
  const admin = accountByKey("platform_admin", credentials)
  await submitLogin(page, admin.phone, admin.password)
  await page.getByRole("link", { name: "用户与组织", exact: true }).click()
  const list = page.getByRole("region", { name: "数据列表" })
  const toolbar = list.getByRole("toolbar")
  const search = toolbar.getByRole("searchbox", { name: "姓名" })
  await expect(search).toBeVisible()
  const edges = () => toolbar.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    const section = element.closest("section")
    if (!section) throw new Error("未找到列表区域")
    const container = section.getBoundingClientRect()
    return [bounds.left - container.left, container.right - bounds.right]
  })
  await expect.poll(edges).toEqual([0, 0])
  const before = await search.boundingBox()
  await search.fill("测试-不存在的员工")
  expect(await search.boundingBox()).toEqual(before)
  await toolbar.getByRole("button", { name: "查询", exact: true }).click()
  await expect(list.locator('[data-state="empty"]')).toBeVisible()
  await toolbar.getByRole("button", { name: "重置", exact: true }).click()
  await expect(search).toHaveValue("")
  await expect(list.getByRole("row").first()).toBeVisible()
  await expect.poll(edges).toEqual([0, 0])
})

test("登录字段跟随焦点，校验失败时保留错误色和输入位置", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/login")
  const phone = page.getByLabel("电话号", { exact: true })
  const label = page.getByText("电话号", { exact: true })
  await phone.focus()
  const before = await phone.boundingBox()
  const color = (name: string) => label.evaluate((el, token) => {
    const css = getComputedStyle(el)
    const reference = document.createElement("span")
    reference.style.color = css.getPropertyValue(token)
    return [css.color, reference.style.color]
  }, name)
  const [focused, blue] = await color("--ly-blue-text")
  expect(focused).toBe(blue)
  await phone.fill("1")
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await expect(page.getByRole("alert").first()).toBeVisible()
  await phone.focus()
  const [invalid, red] = await color("--ly-red")
  expect(invalid).toBe(red)
  expect(await phone.boundingBox()).toEqual(before)
})

test("看板指标依次入场，侧栏高亮随当前页面滑动，减少动态效果时保持选中", async ({ page }) => {
  const admin = accountByKey("platform_admin", credentials)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await submitLogin(page, admin.phone, admin.password)
  const stats = page.locator(".shell-main .ly-grid > .ly-stat")
  await expect(stats).toHaveCount(4)
  const timings = () => stats.evaluateAll((items) => items.map((item) => {
    const css = getComputedStyle(item)
    return [css.animationName, css.animationDelay]
  }))
  await expect.poll(timings).toEqual(["0s", "0.04s", "0.08s", "0.12s"].map((delay) => ["cspms-arrive", delay]))
  const nav = page.locator('[data-slot="shell-nav"]')
  const plate = nav.locator('[data-slot="shell-nav-indicator"]')
  const users = nav.getByRole("link", { name: "用户与组织", exact: true })
  await users.click()
  await expect(users).toHaveAttribute("aria-current", "page")
  await expect.poll(() => plate.boundingBox()).toEqual(await users.boundingBox())
  expect(await plate.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0.3s, 0.3s")

  await page.emulateMedia({ reducedMotion: "reduce" })
  const home = nav.getByRole("link", { name: "平台概览", exact: true })
  await home.click()
  await expect(home).toHaveAttribute("aria-current", "page")
  await expect(plate).toHaveAttribute("data-motion-state", "static")
  await expect.poll(() => plate.boundingBox()).toEqual(await home.boundingBox())
  await expect.poll(timings).toEqual(Array(4).fill(["none", "0s"]))
})

test("明暗切换从按钮展开，减少动态效果时直接切换", async ({ page }) => {
  const admin = accountByKey("platform_admin", credentials)
  await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "light" })
  await submitLogin(page, admin.phone, admin.password)
  const dark = page.getByRole("button", { name: "切换为深色模式" })
  const light = page.getByRole("button", { name: "切换为浅色模式" })
  await expect(dark).toBeVisible()
  const row = page.locator(".ly-list__row").first()
  await expect(row).toBeVisible()
  await row.evaluate((element) => {
    document.addEventListener("animationstart", (event) => {
      if (event.animationName !== "cspms-theme-reveal") return
      document.body.dataset.reveal = event.pseudoElement
      document.body.dataset.rowTransition = getComputedStyle(element).transitionProperty
    })
  })
  await dark.click()
  await expect(light).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator("body")).toHaveAttribute("data-reveal", "::view-transition-new(root)")
  await expect(page.locator("body")).toHaveAttribute("data-row-transition", "none")
  const root = page.locator("html")
  await expect(root).not.toHaveAttribute("data-theme-reveal")
  await expect(row).toHaveCSS("transition-property", "background-color")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await light.click()
  await expect(root).not.toHaveAttribute("data-theme-reveal")
  await expect(dark).toHaveAttribute("aria-pressed", "false")
  expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(false)

  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.evaluate(() => Object.defineProperty(document, "startViewTransition", { value: undefined }))
  await dark.focus()
  await page.keyboard.press("Enter")
  await expect(light).toHaveAttribute("aria-pressed", "true")
  await expect(root).not.toHaveAttribute("data-theme-reveal")
})
