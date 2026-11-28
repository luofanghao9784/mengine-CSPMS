import type { Page } from "@playwright/test"

/** F-30b 顶栏可能存在工作区切换器；用户菜单用稳定 data-slot 定位，避免 displayName 文本冲突。 */
export function userMenuTrigger(page: Page) {
  return page.locator('[data-slot="shell-user-menu"] button[aria-haspopup="menu"]')
}

export async function openUserMenuAndLogout(page: Page): Promise<void> {
  await userMenuTrigger(page).click()
  await page.getByRole("menuitem", { name: "退出登录" }).click()
}