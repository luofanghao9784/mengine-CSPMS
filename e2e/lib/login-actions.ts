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
  /** 勾选后令牌写入 sessionStorage，供 `page.goto` 全页刷新后仍保持登录。 */
  readonly remember?: boolean
}

export async function submitLogin(
  page: Page,
  phone: string,
  password: string,
  options: SubmitLoginOptions = {},
): Promise<void> {
  await page.goto("/login")
  const submit = page.getByRole("button", { name: "登录", exact: true })
  await submit.waitFor({ state: "visible" })
  await expectSubmitEnabled(submit)

  await page.getByLabel("电话号", { exact: true }).fill(phone)
  if (options.remember === true) {
    await page.getByRole("checkbox", { name: "记住密码" }).check()
  }
  await enterPassword(page, password)
  await submit.click()
}

async function expectSubmitEnabled(submit: ReturnType<Page["getByRole"]>): Promise<void> {
  await expect(submit).toBeVisible()
  await expect(submit).toBeEnabled()
}