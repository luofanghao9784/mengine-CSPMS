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
export async function submitLogin(page: Page, phone: string, password: string): Promise<void> {
  await page.goto("/login")
  const submit = page.getByRole("button", { name: "登录", exact: true })
  await submit.waitFor({ state: "visible" })
  await expectSubmitEnabled(submit)

  await page.getByLabel("电话号", { exact: true }).fill(phone)
  await enterPassword(page, password)
  await submit.click()
}

async function expectSubmitEnabled(submit: ReturnType<Page["getByRole"]>): Promise<void> {
  await expect(submit).toBeVisible()
  await expect(submit).toBeEnabled()
}