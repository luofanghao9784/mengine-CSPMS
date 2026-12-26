import { mkdirSync } from "node:fs"
import path from "node:path"

import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test"

import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"
import { openUserMenuAndLogout } from "../lib/user-menu"

const credentials = loadSeedCredentials()

const PLATFORM_USER_NAME = "全系统用户管理"
const PLACEHOLDER_TEMPORARY_PASSWORD = "（测试）一次性口令占位"

function uniqueSuffix(): string {
  return `${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 90 + 10)}`
}

function rowByName(page: Page, name: string): Locator {
  return page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) })
}

async function openEdit(page: Page, row: Locator) {
  await row.getByRole("button", { name: "更多操作", exact: true }).click()
  await page.getByRole("dialog", { name: "更多操作" }).getByRole("button", { name: /编辑/u }).click()
}

async function loginAsPlatformAdmin(page: Page): Promise<void> {
  const platformAdmin = accountByKey("platform_admin", credentials)
  await submitLogin(page, platformAdmin.phone, platformAdmin.password, { remember: true })
  await expect(page).toHaveURL(/\/platform\/home\/users$/)
  await page.goto("/platform/users")
  await expect(page.getByRole("heading", { level: 2, name: PLATFORM_USER_NAME })).toBeVisible()
}

async function applyNameFilter(page: Page, name: string): Promise<void> {
  const input = page.getByRole("searchbox", { name: "姓名", exact: true })
  await input.fill(name)
  await page.getByRole("button", { name: "查询", exact: true }).click()
}

async function filterByName(page: Page, name: string): Promise<void> {
  await applyNameFilter(page, name)
  await expect(rowByName(page, name).getByText(name, { exact: true })).toBeVisible()
}

async function clearNameFilter(page: Page): Promise<void> {
  const input = page.getByRole("searchbox", { name: "姓名", exact: true })
  await input.fill("")
  await page.getByRole("button", { name: "查询", exact: true }).click()
}

async function authToken(page: Page): Promise<string> {
  const token = await page.evaluate(
    () =>
      window.localStorage.getItem("mengine-auth-token") ??
      window.sessionStorage.getItem("mengine-auth-token"),
  )
  if (token === null) throw new Error("未找到当前登录令牌")
  return token
}

interface ApiResultBody {
  readonly status: number
  readonly body: unknown
}

async function apiRequest(
  page: Page,
  request: APIRequestContext,
  apiPath: string,
  init: { method?: "GET" | "POST" | "PATCH" | "DELETE"; data?: unknown } = {},
): Promise<ApiResultBody> {
  const token = await authToken(page)
  const response = await request.fetch(apiPath, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.data === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.data === undefined ? {} : { data: init.data }),
  })
  const text = await response.text()
  let body: unknown = null
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown
    } catch {
      body = text
    }
  }
  return { status: response.status(), body }
}

interface PlatformMemberItem {
  readonly memberId: string
  readonly name: string
  readonly phoneMasked: string
  readonly roleCode: string
  readonly tenantId: string
  readonly tenantName: string
  readonly status: "active" | "inactive"
  readonly isOwner: boolean
  readonly capabilities: {
    readonly canEdit: boolean
    readonly canDelete: boolean
    readonly canResetPassword: boolean
  }
}

async function findMemberByName(
  page: Page,
  request: APIRequestContext,
  name: string,
): Promise<PlatformMemberItem> {
  const result = await apiRequest(
    page,
    request,
    `/api/platform/users?page=1&pageSize=10&name=${encodeURIComponent(name)}`,
  )
  expect(result.status).toBe(200)
  const items = (result.body as { items: PlatformMemberItem[] }).items
  const found = items.find((item) => item.name === name)
  if (found === undefined) throw new Error("未找到刚创建的平台用户")
  return found
}

async function firstActiveTenantId(
  page: Page,
  request: APIRequestContext,
): Promise<string> {
  const result = await apiRequest(page, request, "/api/platform/tenants?page=1&pageSize=100")
  expect(result.status).toBe(200)
  const tenants = (
    result.body as { items: { id: string; name: string; isActive: boolean }[] }
  ).items
  const tenant = tenants.find(
    (item) => item.isActive && item.name === "测试-监理公司甲（演示）",
  )
  if (tenant === undefined) throw new Error("未找到启用的测试公司")
  return tenant.id
}

interface CreatedPlatformUser {
  readonly memberId: string
  readonly name: string
}

async function createUserByApi(
  page: Page,
  request: APIRequestContext,
  input: { name: string; phone: string; tenantId: string },
): Promise<CreatedPlatformUser> {
  const result = await apiRequest(page, request, "/api/platform/users", {
    method: "POST",
    data: {
      tenantId: input.tenantId,
      phone: input.phone,
      name: input.name,
      roleCode: "company_user",
      active: true,
    },
  })
  expect(result.status).toBe(201)
  const member = (result.body as { member: { memberId: string; name: string } }).member
  return { memberId: member.memberId, name: input.name }
}

async function deleteUserQuietly(
  page: Page,
  request: APIRequestContext,
  memberId: string,
): Promise<void> {
  const result = await apiRequest(page, request, `/api/platform/users/${memberId}`, {
    method: "DELETE",
  })
  expect([204, 404, 409]).toContain(result.status)
}

/** 将创建/重置响应里的真实临时口令替换成固定占位，避免真实口令进入 trace。 */
async function hideTemporaryPasswordInPageResponses(page: Page): Promise<void> {
  await page.route("**/api/platform/users", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const response = await route.fetch()
    const body = (await response.json()) as Record<string, unknown>
    await route.fulfill({
      response,
      json: { ...body, temporaryPassword: PLACEHOLDER_TEMPORARY_PASSWORD },
    })
  })
  await page.route("**/api/platform/users/*/reset-password", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    const response = await route.fetch()
    const body = (await response.json()) as Record<string, unknown>
    await route.fulfill({
      response,
      json: { ...body, temporaryPassword: PLACEHOLDER_TEMPORARY_PASSWORD },
    })
  })
}

test.describe("F-91-7 全系统用户管理", () => {
  test("名册筛选、添加、编辑、并发冲突、启停全流程", async ({ page, request }) => {
    const suffix = uniqueSuffix()
    await loginAsPlatformAdmin(page)
    await expect(page.getByRole("columnheader")).toHaveCount(7)
    const headerTexts = (await page.getByRole("columnheader").allTextContents()).map((text) =>
      text.trim(),
    )
    expect(headerTexts).toEqual(["", "姓名", "手机号", "角色", "所属公司", "创建时间", "操作"])

    await filterByName(page, "测试-甲普通用户（演示）")
    await expect(rowByName(page, "测试-甲普通用户（演示）").getByText("普通用户", { exact: true })).toBeVisible()
    await clearNameFilter(page)

    await hideTemporaryPasswordInPageResponses(page)

    const createdName = `（测试）平台用户${suffix}甲`
    const phone = `1999${suffix.slice(-7)}1`
    await page.getByRole("button", { name: "添加用户", exact: true }).click()
    const createDialog = page.getByRole("dialog", { name: "添加用户" })
    await expect(createDialog).toBeVisible()
    await createDialog.getByLabel(/登录手机号/u).fill(phone)
    await createDialog.getByLabel(/真实姓名/u).fill(createdName)
    await createDialog.getByRole("button", { name: "测试-监理公司甲（演示）" }).click()
    await createDialog.getByRole("button", { name: "保存", exact: true }).click()

    const credentialDialog = page.getByRole("dialog", { name: "临时口令（仅显示一次）" })
    await expect(credentialDialog).toBeVisible()
    await expect(credentialDialog.getByTestId("one-time-password")).toHaveText(
      PLACEHOLDER_TEMPORARY_PASSWORD,
    )
    const readonlyState = await page.evaluate(() => ({
      search: window.location.search,
      local: JSON.stringify(window.localStorage),
      session: JSON.stringify(window.sessionStorage),
    }))
    expect(readonlyState.search).not.toContain("一次性口令")
    expect(readonlyState.local).not.toContain("一次性口令")
    expect(readonlyState.session).not.toContain("一次性口令")
    await credentialDialog.getByRole("button", { name: "我已记录", exact: true }).click()
    await expect(page.getByTestId("one-time-password")).toHaveCount(0)

    const createdMember = await findMemberByName(page, request, createdName)
    try {
      await filterByName(page, createdName)
      const row = rowByName(page, createdName)
      await openEdit(page, row)
      const editDialog = page.getByRole("dialog", { name: "编辑用户" })
      await expect(editDialog).toBeVisible()
      await expect(editDialog.getByText(/姓名、手机号影响该账号全部公司/u)).toBeVisible()
      await expect(editDialog.getByLabel(/身份证/u)).toHaveCount(0)

      const editedName = `（测试）平台用户${suffix}甲改`
      await editDialog.getByLabel(/真实姓名/u).fill(editedName)
      const editOption = editDialog.getByRole("radio", { name: "只读用户", exact: true })
      await editOption.click()
      await expect(editOption).toBeChecked()
      await editDialog.getByRole("button", { name: "保存", exact: true }).click()
      await expect(page.getByText(editedName, { exact: true })).toBeVisible()
      await expect(rowByName(page, editedName).getByText("只读用户", { exact: true })).toBeVisible()

      await openEdit(page, rowByName(page, editedName))
      const conflictDialog = page.getByRole("dialog", { name: "编辑用户" })
      await expect(conflictDialog).toBeVisible()

      // 弹窗已读到旧版本后，页面外用 API 修改同一用户，使它的 updatedAt 过期。
      const detailResult = await apiRequest(
        page,
        request,
        `/api/platform/users/${createdMember.memberId}`,
      )
      expect(detailResult.status).toBe(200)
      const detail = detailResult.body as {
        updatedAt: string
        roleCode: string
        status: "active" | "inactive"
      }
      const externalName = `（测试）平台用户${suffix}甲外部改名`
      const externalPatch = await apiRequest(
        page,
        request,
        `/api/platform/users/${createdMember.memberId}`,
        {
          method: "PATCH",
          data: {
            name: externalName,
            updatedAt: detail.updatedAt,
            rowSnapshot: { roleCode: detail.roleCode, active: detail.status === "active" },
          },
        },
      )
      expect(externalPatch.status).toBe(200)
      const conflictName = `（测试）平台用户${suffix}甲终`
      await conflictDialog.getByLabel(/真实姓名/u).fill(conflictName)
      await conflictDialog.getByRole("button", { name: "保存", exact: true }).click()
      await expect(conflictDialog.getByText("资料已被其他操作修改，请刷新数据后重试")).toBeVisible()
      await conflictDialog.getByRole("button", { name: "刷新数据", exact: true }).click()
      await expect(conflictDialog.getByText("已刷新为最新资料，请确认后重新保存。")).toBeVisible()
      await conflictDialog.getByRole("button", { name: "保存", exact: true }).click()
      await expect(page.getByText(conflictName, { exact: true })).toBeVisible()

      await openEdit(page, rowByName(page, conflictName))
      const deactivateDialog = page.getByRole("dialog", { name: "编辑用户" })
      const deactivateOption = deactivateDialog.getByRole("radio", { name: "停用", exact: true })
      await deactivateOption.click()
      await expect(deactivateOption).toBeChecked()
      await deactivateDialog.getByRole("button", { name: "保存", exact: true }).click()
      await expect(
        rowByName(page, conflictName).getByText("停用", { exact: true }),
      ).toBeVisible()

      // 停用后只剩编辑操作，列表直接显示按钮。
      const disabledRow = rowByName(page, conflictName)
      await expect(disabledRow.getByRole("button", { name: "更多操作", exact: true })).toHaveCount(0)
      await disabledRow.getByRole("button", { name: `编辑 ${conflictName}`, exact: true }).click()
      const enableDialog = page.getByRole("dialog", { name: "编辑用户" })
      const enableOption = enableDialog.getByRole("radio", { name: "启用", exact: true })
      await enableOption.click()
      await expect(enableOption).toBeChecked()
      const finalName = `（测试）平台用户${suffix}甲启用`
      await enableDialog.getByLabel(/真实姓名/u).fill(finalName)
      await enableDialog.getByRole("button", { name: "保存", exact: true }).click()
      await expect(enableDialog.getByText("该账号已被全局停用，确需启用请确认")).toBeVisible()
      await enableDialog.getByRole("button", { name: "确认启用账号", exact: true }).click()
      await expect(enableDialog.getByText("账号已启用，请继续保存其他修改。")).toBeVisible()
      await enableDialog.getByRole("button", { name: "保存", exact: true }).click()
      await expect(page.getByText(finalName, { exact: true })).toBeVisible()
      await expect(rowByName(page, finalName).getByText("启用", { exact: true })).toBeVisible()
    } finally {
      await deleteUserQuietly(page, request, createdMember.memberId)
    }
  })

  test("批量删除部分失败、管理员行不可选与重置密码一次性展示", async ({ page, request }) => {
    const suffix = uniqueSuffix()
    await loginAsPlatformAdmin(page)
    const tenantId = await firstActiveTenantId(page, request)
    await hideTemporaryPasswordInPageResponses(page)

    const prefix = `（测试）平台批量用户${suffix}`
    const first = await createUserByApi(page, request, {
      name: `${prefix}甲`,
      phone: `1998${suffix.slice(-7)}1`,
      tenantId,
    })
    const second = await createUserByApi(page, request, {
      name: `${prefix}乙`,
      phone: `1998${suffix.slice(-7)}2`,
      tenantId,
    })

    try {
      await page.reload()
      await applyNameFilter(page, prefix)
      await expect(page.getByText(first.name, { exact: true })).toBeVisible()
      await expect(page.getByText(second.name, { exact: true })).toBeVisible()

      // 页面加载后从页面外删除第二行，再整批提交，制造真实的逐行部分失败。
      const deleted = await apiRequest(
        page,
        request,
        `/api/platform/users/${second.memberId}`,
        { method: "DELETE" },
      )
      expect(deleted.status).toBe(204)

      await rowByName(page, first.name).getByRole("checkbox").click()
      await rowByName(page, second.name).getByRole("checkbox").click()
      await page.getByRole("button", { name: "删除选中", exact: true }).click()
      const batchDialog = page.getByRole("dialog", { name: "删除选中用户" })
      await expect(batchDialog).toBeVisible()
      await batchDialog.getByRole("button", { name: "删除 2 项", exact: true }).click()
      await expect(batchDialog.getByText("批量删除结果：成功 1 项，失败 1 项。")).toBeVisible()
      await expect(batchDialog.getByText(second.name, { exact: true })).toBeVisible()
      await expect(batchDialog.getByText(/该成员已停用或已删除/u)).toBeVisible()

      await batchDialog.getByRole("button", { name: "关闭", exact: true }).click()
      // 乙已在页面外被软删，刷新后仍在名册但不可删除：勾选收敛只剔除不可选行，
      // 因此乙不再勾选，未选择时隐藏批量操作栏。
      const failedRow = rowByName(page, second.name)
      await expect(failedRow.getByRole("checkbox")).not.toBeChecked()
      await expect(failedRow.getByRole("checkbox")).toHaveAttribute("aria-disabled", "true")
      await expect(page.getByRole("toolbar", { name: "批量操作" })).toHaveCount(0)
      await expect(page.getByText(/已选择 \d+ 个/u)).toHaveCount(0)

      await clearNameFilter(page)
      await filterByName(page, "测试-乙主管理员（演示）")
      const adminRow = rowByName(page, "测试-乙主管理员（演示）")
      await expect(adminRow.getByRole("checkbox")).toHaveAttribute("aria-disabled", "true")
      await expect(adminRow.getByRole("button", { name: /重置密码/u })).toBeVisible()
      await expect(adminRow.getByRole("button", { name: /编辑/u })).toHaveCount(0)
      await expect(adminRow.getByRole("button", { name: /删除/u })).toHaveCount(0)

      await adminRow.getByRole("button", { name: /重置密码/u }).click()
      const resetDialog = page.getByRole("dialog", { name: "重置密码" })
      await expect(
        resetDialog.getByText(/重置后该账号在其所有公司的现有登录都会失效/u),
      ).toBeVisible()
      await resetDialog.getByRole("button", { name: "确认重置", exact: true }).click()
      const credentialDialog = page.getByRole("dialog", { name: "临时口令（仅显示一次）" })
      await expect(credentialDialog.getByTestId("one-time-password")).toHaveText(
        PLACEHOLDER_TEMPORARY_PASSWORD,
      )
      await expect(
        credentialDialog.getByText("该账号属于多个公司，其他公司也会受影响。"),
      ).toHaveCount(0)
      await credentialDialog.getByRole("button", { name: "我已记录", exact: true }).click()
      await expect(page.getByTestId("one-time-password")).toHaveCount(0)
    } finally {
      await deleteUserQuietly(page, request, first.memberId)
      await deleteUserQuietly(page, request, second.memberId)
    }
  })

  test("非平台账号直达 /platform/users 显示 403", async ({ page }) => {
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)
    await page.goto("/platform/users")
    await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeVisible()
    await expect(page.getByText("403", { exact: true })).toBeVisible()
    await expect(page.getByRole("navigation", { name: "主导航" })).toHaveCount(0)
  })
})

// 截图只在显式要求生成时注册，普通 CI 不计入通过数。
const screenshotDir = process.env.E2E_SCREENSHOT_DIR
if (screenshotDir) {
  test("输出 F-91-7 页面截图", async ({ page, request }) => {
    mkdirSync(screenshotDir, { recursive: true })

    const suffix = uniqueSuffix()
    await loginAsPlatformAdmin(page)
    const tenantId = await firstActiveTenantId(page, request)
    await hideTemporaryPasswordInPageResponses(page)

    const prefix = `（测试）平台截图用户${suffix}`
    const editUser = await createUserByApi(page, request, {
      name: `${prefix}甲`,
      phone: `1997${suffix.slice(-7)}1`,
      tenantId,
    })
    const first = await createUserByApi(page, request, {
      name: `${prefix}乙`,
      phone: `1997${suffix.slice(-7)}2`,
      tenantId,
    })
    const second = await createUserByApi(page, request, {
      name: `${prefix}丙`,
      phone: `1997${suffix.slice(-7)}3`,
      tenantId,
    })

    try {
      await page.reload()
      await expect(page.getByRole("columnheader", { name: "所属公司" })).toBeVisible()
      await page.screenshot({
        path: path.join(screenshotDir, "platform-users-list-light.png"),
        fullPage: true,
      })

      await page.getByRole("button", { name: "切换为深色模式" }).click()
      await page.screenshot({
        path: path.join(screenshotDir, "platform-users-list-dark.png"),
        fullPage: true,
      })
      await page.getByRole("button", { name: "切换为浅色模式" }).click()

      await page.getByRole("button", { name: "添加用户", exact: true }).click()
      const createDialog = page.getByRole("dialog", { name: "添加用户" })
      await expect(createDialog).toBeVisible()
      await createDialog.screenshot({
        path: path.join(screenshotDir, "platform-users-add-dialog.png"),
      })
      await createDialog.getByRole("button", { name: "取消", exact: true }).click()

      await applyNameFilter(page, prefix)
      await openEdit(page, rowByName(page, editUser.name))
      const editDialog = page.getByRole("dialog", { name: "编辑用户" })
      await expect(editDialog.getByText(/影响该账号全部公司/u)).toBeVisible()
      await editDialog.screenshot({
        path: path.join(screenshotDir, "platform-users-edit-dialog.png"),
      })
      await editDialog.getByRole("button", { name: "取消", exact: true }).click()

      // 页面已显示三行；页面外删除第三行后再批量提交第二、三行，得到真实的部分失败结果。
      const deleted = await apiRequest(
        page,
        request,
        `/api/platform/users/${second.memberId}`,
        { method: "DELETE" },
      )
      expect(deleted.status).toBe(204)
      await rowByName(page, first.name).getByRole("checkbox").click()
      await rowByName(page, second.name).getByRole("checkbox").click()
      await page.getByRole("button", { name: "删除选中", exact: true }).click()
      const batchDialog = page.getByRole("dialog", { name: "删除选中用户" })
      await batchDialog.getByRole("button", { name: "删除 2 项", exact: true }).click()
      await expect(batchDialog.getByText("批量删除结果：成功 1 项，失败 1 项。")).toBeVisible()
      await batchDialog.screenshot({
        path: path.join(screenshotDir, "platform-users-batch-delete-partial.png"),
      })
      await batchDialog.getByRole("button", { name: "关闭", exact: true }).click()
    } finally {
      await deleteUserQuietly(page, request, editUser.memberId)
      await deleteUserQuietly(page, request, first.memberId)
      await deleteUserQuietly(page, request, second.memberId)
    }

    await openUserMenuAndLogout(page)
    const owner = accountByKey("a_owner", credentials)
    await submitLogin(page, owner.phone, owner.password, { remember: true })
    await expect(page).toHaveURL(/\/company\/overview$/)
    await page.goto("/platform/users")
    await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeVisible()
    await page.screenshot({
      path: path.join(screenshotDir, "platform-users-forbidden-403.png"),
      fullPage: true,
    })
  })
}
