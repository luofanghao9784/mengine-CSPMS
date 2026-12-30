import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"

const credentials = loadSeedCredentials()
const chief = "测试-甲总监岗位（演示）"
const professional = "测试-甲专监岗位（演示）"
const safety = "测试-甲安监岗位（演示）"

async function login(page: Page, key: string) {
  const { phone, password } = accountByKey(key, credentials)
  const response = page.waitForResponse(r => r.url().endsWith("/api/auth/me") && r.ok())
  await submitLogin(page, phone, password)
  const me = await (await response).json() as {
    projects: { projectId: string; code: string }[]
    tenants: { tenantId: string }[]
  }
  await expect(page).toHaveURL(/\/(overview|home|projects)$/u)
  return me
}

async function createProject(page: Page) {
  const profile = await login(page, "a_owner")
  const token = await page.evaluate(() => sessionStorage.getItem("mengine-auth-token"))
  if (!token) throw new Error("缺少公司登录会话")
  const headers = { authorization: "Bearer " + token, "x-tenant-id": profile.tenants[0]!.tenantId }
  const opts = await page.request.get("/api/company/projects/chief-candidates", { headers })
  expect(opts.status()).toBe(200)
  const { members } = await opts.json() as { members: { displayName: string; id: string }[] }
  const idOf = (name: string) => {
    const person = members.find(item => item.displayName === name)
    if (!person) throw new Error("缺少测试人员 " + name)
    return person.id
  }
  const name = "测试-项目团队-" + randomUUID().slice(0, 8)
  const created = await page.request.post("/api/company/projects", {
    headers,
    data: {
      name, startDate: "2026-01-01", chiefMemberId: idOf(chief),
      staff: [
        { tenantMemberId: idOf(professional), position: "prof_supervisor" },
        { tenantMemberId: idOf(safety), position: "safety_supervisor" },
      ],
    },
  })
  expect(created.status()).toBe(201)
  const { id } = await created.json() as { id: string }
  return { name, id, headers }
}

test("总监分配、公司移出、项目保留协作并从成员详情补位", async ({ page, browser, baseURL }) => {
  const company = await browser.newPage({ baseURL })
  const project = await createProject(company)
  const root = "/projects/" + project.id
  const path = "/api/company/projects/" + project.id
  const headers = project.headers
  try {
    await login(page, "a_chief")
    await page.goto(root + "/home")
    await expect(page.getByText("在册监理 3 人", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "查看团队" }).click()
    await expect(page).toHaveURL(new RegExp(root + "/team$"))
    await page.getByRole("button", { name: "新增区域" }).click()
    await page.getByRole("textbox", { name: "区域名称" }).fill("测试-主楼")
    await page.getByRole("checkbox", { name: "土建" }).check()
    await page.getByRole("button", { name: "保存区域" }).click()
    await page.getByRole("button", { name: "测试-主楼 土建 待分配", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "测试-主楼（土建）", exact: true })).toBeVisible()
    await page.getByRole("combobox", { name: "主责人" }).click()
    await page.getByRole("option", { name: professional + " 专业监理工程师", exact: true }).click()
    await page.getByRole("checkbox", { name: /测试-甲安监岗位/ }).check()
    await page.getByRole("button", { name: "保存分工" }).click()
    const grid = page.getByRole("table", { name: "区域专业分工表" })
    await expect(grid.getByRole("button", { name: "测试-主楼 土建 " + professional + " 协作 " + safety })).toBeVisible()

    await company.goto("/company/projects")
    const projectRow = company.getByRole("row").filter({ hasText: project.name })
    await projectRow.getByRole("button", { name: "更多操作" }).click()
    const actions = company.getByRole("dialog", { name: "更多操作" })
    await actions.getByRole("button", { name: "普通人员" }).click()
    const staff = company.getByRole("dialog", { name: "普通人员维护" })
    const person = staff.getByRole("listitem").filter({ hasText: professional })
    await person.getByRole("button", { name: "更多操作" }).click()
    await actions.getByRole("button", { name: "移出 " + professional }).click()
    const confirm = company.getByRole("dialog", { name: "从本项目移出人员？" })
    await expect(confirm.getByText("原项目将空出 1 项主责，移除 0 项协作。重新派入需重新安排分工。")).toBeVisible()
    await confirm.getByRole("button", { name: "确认移出" }).click()
    await expect(person).toHaveCount(0)

    await expect(page.getByRole("button", { name: "刷新团队" })).toHaveCount(0)
    await page.goto(root + "/home")
    await page.getByRole("button", { name: "查看团队" }).click()
    await expect(page).toHaveURL(new RegExp(root + "/team$"))
    await expect(grid.getByRole("button", { name: "测试-主楼 土建 待分配 协作 " + safety })).toBeVisible()
    await page.getByRole("tab", { name: "监理成员" }).click()
    await expect(page.getByRole("button", { name: "查看成员 " + professional })).toHaveCount(0)
    await page.getByRole("button", { name: "查看成员 " + safety }).click()
    await page.getByRole("button", { name: "安排分工" }).click()
    await page.getByRole("button", { name: "保存分工" }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await page.reload()
    await expect(grid.getByRole("button", { name: "测试-主楼 土建 " + safety, exact: true })).toBeVisible()
    const response = await company.request.get("/api" + root + "/team", { headers })
    expect(response.status()).toBe(200)
    const result = await response.json()
    expect(result.summary).toEqual({ memberCount: 2, requiredCount: 1, vacantCount: 0, reviewCount: 0 })
    const manager = result.members.find((item: { name: string }) => item.name === safety)
    expect(result.areas[0].scopes[0]).toMatchObject({ specialty: "土建", leadId: manager.id, assistantIds: [] })
    await page.setViewportSize({ width: 390, height: 844 })
    const heading = page.getByRole("heading", { name: "区域分工", exact: true })
    await expect(heading).toBeVisible()
    await expect(page.getByText("已分配 1 / 1 项", { exact: true })).toHaveCount(0)
    await expect(page.getByText("在册监理 2 人", { exact: true })).toHaveCount(0)
    await expect(page.getByText("总监 " + chief, { exact: true })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "与我有关" })).toBeVisible()
    const widths = await heading.evaluate(element => ({ content: element.scrollWidth, visible: element.clientWidth }))
    expect(widths.content).toBeLessThanOrEqual(widths.visible)
    await page.getByRole("button", { name: "编辑区域 测试-主楼" }).click()
    await page.getByRole("checkbox", { name: "安全" }).check()
    await page.getByRole("button", { name: "保存区域" }).click()
    await expect(page.getByRole("button", { name: "待分配 1", exact: true })).toBeVisible()
    await expect(heading).toBeVisible()
    await expect(page.getByText("已分配 1 / 2 项", { exact: true })).toHaveCount(0)
    const updated = await company.request.get("/api" + root + "/team", { headers })
    expect(updated.status()).toBe(200)
    expect((await updated.json()).summary).toEqual({ memberCount: 2, requiredCount: 2, vacantCount: 1, reviewCount: 0 })
    const civil = grid.getByRole("button", { name: "测试-主楼 土建 " + safety, exact: true })
    const vacant = grid.getByRole("button", { name: "测试-主楼 安全 待分配", exact: true })
    await expect(civil).toBeVisible()
    await page.getByRole("button", { name: /^待分配/ }).click()
    await expect(vacant).toBeVisible()
    await expect(civil).toBeHidden()
    await page.getByRole("button", { name: "全部", exact: true }).click()
    await expect(civil).toBeVisible()
    await expect(vacant).toBeEnabled()

    await page.getByRole("tab", { name: "区域与专业" }).click()
    await page.getByRole("button", { name: "编辑专业 土建" }).click()
    await page.getByRole("textbox", { name: "专业名称" }).fill("测试-结构")
    await page.getByRole("button", { name: "保存专业" }).click()
    await expect(page.getByRole("button", { name: "编辑专业 测试-结构" })).toBeVisible()
    await page.getByRole("tab", { name: "责任分工" }).click()
    await expect(grid.getByRole("button", { name: "测试-主楼 测试-结构 " + safety, exact: true })).toBeVisible()
    await page.getByRole("tab", { name: "监理成员" }).click()
    await page.getByRole("button", { name: "添加监理" }).click()
    await page.getByRole("radio", { name: professional }).check()
    await page.getByRole("combobox", { name: "项目岗位" }).click()
    await page.getByRole("option", { name: "监理员", exact: true }).click()
    await page.getByRole("button", { name: "确认添加" }).click()
    const added = page.getByRole("button", { name: "查看成员 " + professional })
    await expect(added).toContainText("监理员")
    const companyRoster = async () => {
      const response = await company.request.get(path + "/staff", { headers })
      expect(response.status()).toBe(200)
      return (await response.json()).staff as { id: string; position: string }[]
    }
    const assigned = (await companyRoster()).find(item => item.position === "inspector")!
    expect(assigned.id).toBeTruthy()
    await added.click()
    await page.getByRole("button", { name: "调整岗位" }).click()
    await page.getByRole("combobox", { name: "项目岗位" }).click()
    await page.getByRole("option", { name: "专业监理工程师" }).click()
    await page.getByRole("button", { name: "保存岗位" }).click()
    await expect(added).toContainText("专业监理工程师")
    expect((await companyRoster()).find(item => item.id === assigned.id)?.position).toBe("prof_supervisor")
    await added.click()
    await page.getByRole("button", { name: "移出项目" }).click()
    await page.getByRole("button", { name: "确认移出" }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "在册监理2 人" })).toBeVisible()
    await expect(added).toHaveCount(0)
    expect((await companyRoster()).some(item => item.id === assigned.id)).toBe(false)
  } finally {
    for (const to of ["closing", "closed"]) {
      const status = await company.request.post(path + "/transitions", { headers, data: { to } })
      expect(status.status()).toBe(200)
    }
    expect((await company.request.delete(path, { headers })).status()).toBe(204)
    await company.close()
  }
})

test("普通监理可以查看本人分工但不能改派", async ({ page }) => {
  const me = await login(page, "a_prof")
  const project = me.projects.find(item => item.code === "DEMO-A-01")!
  await page.goto("/projects/" + project.projectId + "/home")
  await page.getByRole("button", { name: "我的分工" }).click()
  await expect(page.getByRole("tab", { name: "监理成员" })).toBeVisible()
  await expect(page.getByRole("button", { name: "新增区域" })).toHaveCount(0)
  await page.getByRole("tab", { name: "监理成员" }).click()
  await page.getByRole("button", { name: "查看成员 " + professional }).click()
  await expect(page.getByRole("dialog", { name: professional })).toBeVisible()
  await expect(page.getByRole("button", { name: "安排分工" })).toHaveCount(0)
})

test("外部账号在首页和导航都无团队入口，深链也被拒绝", async ({ page }) => {
  const me = await login(page, "a_ext_owner")
  const project = me.projects.find(item => item.code === "DEMO-A-01")!
  const root = "/projects/" + project.projectId
  const loaded = page.waitForResponse(r => r.url().endsWith("/api" + root + "/home") && r.ok())
  await page.goto(root + "/home")
  await loaded
  await expect(page.getByRole("link", { name: "项目团队" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "查看团队" })).toHaveCount(0)
  await page.goto(root + "/team")
  await expect(page.getByRole("heading", { level: 2, name: "没有访问权限" })).toBeVisible()
})
