import { expect, type Page } from "@playwright/test"

/** 口令不入 Playwright trace：输入前暂停 tracing，用键盘输入而非 fill。 */
async function enterPassword(page: Page, password: string): Promise<void> {
  const context = page.context()
  try {
    await context.tracing.stop()
  } catch {
    /* 未开启 tracing 时忽略 */
  }
  const passwordField = page.getByLabel("密码", { exact: true })
  await passwordField.focus()
  await passwordField.clear()
  await page.keyboard.type(password)
  try {
    await context.tracing.start({
      screenshots: true,
      snapshots: true,
      sources: true,
    })
  } catch {
    /* retain-on-failure 模式下由框架管理 tracing */
  }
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