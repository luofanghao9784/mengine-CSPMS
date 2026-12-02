import { expect, type Page } from "@playwright/test"

/** 口令不入 Playwright trace：不用 fill，改用键盘输入（失败产物另有脱敏脚本扫描）。 */
async function enterPassword(page: Page, password: string): Promise<void> {
  const passwordField = page.getByLabel("密码", { exact: true })
  await passwordField.focus()
  await passwordField.clear()
  await page.keyboard.type(password)
}

/**
 * 等待登录页就绪后填表并只点一次提交。
 */
export interface SubmitLoginOptions {
  /**
   * 勾选后令牌写入 localStorage，关浏览器后再打开仍保持登录（7 天）。
   * 不勾选时令牌写入 sessionStorage，同一标签页刷新仍保持登录，关闭标签即失效。
   */
  readonly remember?: boolean
}

export async function submitLogin(
  page: Page,
  phone: string,
  password: string,
  options: SubmitLoginOptions = {},
): Promise<void> {
  await page.goto("/login")
  await submitLoginOnCurrentPage(page, phone, password, options)
}

/**
 * 在「当前」登录页提交，不做跳转。
 * 会话过期回登录页时 URL 带 `returnTo`，必须留在当前页提交才能回跳原路径。
 */
export async function submitLoginOnCurrentPage(
  page: Page,
  phone: string,
  password: string,
  options: SubmitLoginOptions = {},
): Promise<void> {
  const submit = page.getByRole("button", { name: "登录", exact: true })
  await submit.waitFor({ state: "visible" })
  await expectSubmitEnabled(submit)

  await page.getByLabel("电话号", { exact: true }).fill(phone)
  if (options.remember === true) {
    await page.getByRole("checkbox", { name: "记住登录（7 天）" }).check()
  }
  await enterPassword(page, password)
  await submit.click()
}

async function expectSubmitEnabled(submit: ReturnType<Page["getByRole"]>): Promise<void> {
  await expect(submit).toBeVisible()
  await expect(submit).toBeEnabled()
}