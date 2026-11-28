/**
 * F-21 演示账号显示名（与 `apps/api/src/db/seed-demo-catalog.ts` 的 DEMO_ACCOUNTS 一致，供 e2e 无障碍选择器使用）。
 * 不含电话号或口令。
 */
export const DEMO_ACCOUNT_DISPLAY_NAME: Readonly<Record<string, string>> = {
  a_owner: "测试-甲主管理员（演示）",
  a_ext_contractor: "测试-甲施工单位外部（演示）",
}

export function demoAccountDisplayName(key: string): string {
  const name = DEMO_ACCOUNT_DISPLAY_NAME[key]
  if (name === undefined) {
    throw new Error(`未配置的演示账号键：${key}`)
  }
  return name
}