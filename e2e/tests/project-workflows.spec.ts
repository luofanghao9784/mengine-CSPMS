import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { submitLogin } from "../lib/login-actions"
import { accountByKey, loadSeedCredentials } from "../lib/seed-credentials"

const credentials = loadSeedCredentials()
const recordDate = new Date().toISOString().slice(0, 10)
const qualityList = "/records?group=inspection&subType=quality"
const inspection = {
  groupCode: "inspection", subType: "quality", recordDate,
  content: {
    inspectionPart: "测试-部位", workName: "测试-工作", inspectionContent: "测试-巡视",
    issues: "测试-问题", rectification: "测试-整改",
  },
}

interface Project {
  name: string
  projectId: string
  status: string
}

async function enter(page: Page, key: string, status = "in_progress") {
  const account = accountByKey(key, credentials)
  const identity = page.waitForResponse(response => response.url().endsWith("/api/auth/me") && response.ok())
  await submitLogin(page, account.phone, account.password)
  const profile = await (await identity).json() as { projects: Project[] }
  const project = profile.projects.find(item => item.status === status &&
    (status === "closed" || item.name === "测试-项目进行中（演示）"))
  if (!project) throw new Error("未找到测试项目")
  await expect(page).toHaveURL(/\/(overview|home|projects)$/)
  const token = await page.evaluate(() => sessionStorage.getItem("mengine-auth-token"))
  if (!token) throw new Error("测试账号未登录")
  return { root: "/projects/" + project.projectId, headers: { authorization: "Bearer " + token } }
}

// 辅助角色只调用真实接口，不改动当前浏览器会话。
async function asRole(page: Page, key: string) {
  const { phone, password } = accountByKey(key, credentials)
  const response = await page.request.post("/api/auth/login", { data: { phone, password } })
  expect(response.status()).toBe(200)
  const { token } = await response.json() as { token: string }
  return { authorization: "Bearer " + token }
}

type Headers = { authorization: string }

async function post(page: Page, headers: Headers, path: string, data: unknown, status = 200) {
  const response = await page.request.post("/api" + path, { headers, data })
  expect(response.status(), path).toBe(status)
  return response
}

async function read(page: Page, headers: Headers, path: string) {
  const response = await page.request.get("/api" + path, { headers })
  expect(response.status(), path).toBe(200)
  return response.json()
}

function quality(part: string, action = "submit") {
  return { ...inspection, content: { ...inspection.content, inspectionPart: part }, action }
}

test("智能语音填表后人工核对，暂存与重开只保留最终表单", async ({ page }) => {
  const { root, headers } = await enter(page, "a_prof")
  const polishedText = "测试-墙面检查发现两处空鼓，要求处理。"
  const part = "测试-语音-" + randomUUID().slice(0, 8)
  const final = "测试-核实后要求返工"
  await page.route("**/daily-records/voice-fill", route => route.fulfill({
    json: { polishedText, content: { ...inspection.content, inspectionPart: part, issues: "测试-发现两处空鼓" } },
  }))
  await page.goto(root + qualityList)
  await page.getByRole("button", { name: "添加记录" }).click()
  const form = page.getByRole("dialog", { name: "添加记录" })
  const microphone = form.getByRole("button", { name: "智能语音填表" })
  await expect(microphone).toBeVisible()
  await expect(microphone).toHaveCSS("border-radius", "50%")
  await expect(microphone).toHaveCSS("width", "44px")
  await expect(microphone).toHaveCSS("height", "44px")
  // 用空音轨驱动浏览器原生录音器，验证按住和滑出，不请求物理麦克风。
  await page.evaluate(() => {
    const context = new AudioContext()
    navigator.mediaDevices.getUserMedia = async () => {
      await context.resume()
      const output = context.createMediaStreamDestination()
      const source = context.createBufferSource()
      source.buffer = context.createBuffer(1, context.sampleRate / 2, context.sampleRate)
      source.connect(output)
      const ready = new Promise<void>(resolve => { source.onended = () => resolve() })
      Object.assign(window, { sampleRecorded: ready })
      source.start()
      return output.stream
    }
  })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await microphone.hover()
  await page.mouse.down()
  await expect(microphone).toHaveAttribute("aria-pressed", "true")
  const waves = microphone.locator("i")
  await expect(waves).toHaveCount(5)
  expect(await waves.evaluateAll(bars => bars.map(el => getComputedStyle(el).animationDelay)))
    .toEqual(["-0.2s", "-0.1s", "0s", "-0.1s", "-0.2s"])
  await expect(waves.first()).toHaveCSS("animation-duration", "0.3s")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(waves.first()).toHaveCSS("animation-name", "none")
  await page.mouse.move(1, 1)
  await page.mouse.up()
  await expect(microphone).toHaveAttribute("aria-pressed", "false")
  await expect(form.getByText("按住语音填表")).toHaveCount(0)
  const contact = form.getByRole("switch", { name: "是否生成工作联系单:" })
  const notice = form.getByRole("switch", { name: "是否生成通知单:" })
  await expect(contact).toBeVisible()
  await expect(notice).toBeVisible()
  const [contactY, noticeY] = await contact.or(notice).evaluateAll(controls => controls.map(el => el.getBoundingClientRect().y))
  expect(contactY).toBe(noticeY)
  await contact.click()
  await expect(form.getByRole("region", { name: "工作联系单" }).getByLabel("处理时间")).toBeVisible()
  await contact.click()
  await expect(contact).toHaveAttribute("aria-checked", "false")
  await page.setViewportSize({ width: 390, height: 844 })
  const footer = form.locator('[data-slot="dialog-footer"]')
  await expect(footer.getByRole("button", { name: "智能语音填表" })).toBeVisible()
  await expect(form.getByRole("button", { name: /文字描述|整理并填表|查看润色稿|撤销填入/ })).toHaveCount(0)
  expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  const cancel = footer.getByRole("button", { name: "取消", exact: true })
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const mic = await microphone.boundingBox()
    const action = await cancel.boundingBox()
    if (!mic || !action) throw new Error("未找到底部录音或取消按钮")
    expect(mic.x).toBeGreaterThan(0)
    expect(mic.x + mic.width).toBeLessThan(action.x)
    expect(mic.y + mic.height / 2).toBeCloseTo(action.y + action.height / 2, 0)
    if (width === 1280) expect(mic.x + mic.width / 2).toBeCloseTo(width / 2, 0)
  }
  const fill = page.waitForRequest(request => request.url().endsWith(root + "/daily-records/voice-fill"))
  await microphone.hover()
  await page.mouse.down()
  await expect(microphone).toHaveAttribute("aria-pressed", "true")
  await page.evaluate(() => (window as Window & { sampleRecorded?: Promise<void> }).sampleRecorded)
  await page.mouse.up()
  const body = (await fill).postDataJSON()
  expect(body).toMatchObject({ groupCode: "inspection", subType: "quality", audio: expect.stringMatching(/^GkXf/) })
  expect(body).not.toHaveProperty("text")
  await expect(form.getByLabel("现场描述")).toHaveCount(0)
  await expect(form.getByRole("button", { name: /查看润色稿|撤销填入/ })).toHaveCount(0)
  await expect(form.getByLabel(/存在问题及处理情况/)).toHaveValue("测试-发现两处空鼓")
  await form.getByLabel(/整改要求/).fill(final)
  const created = page.waitForResponse(response =>
    response.url().endsWith(root + "/records") && response.request().method() === "POST")
  await form.getByRole("button", { name: "暂存" }).click()
  const response = await created
  expect(response.status()).toBe(201)
  const row = await response.json()
  try {
    expect(row.status).toBe("draft")
    expect(row.content).toEqual({ ...inspection.content, inspectionPart: part, issues: "测试-发现两处空鼓", rectification: final })
    await page.reload()
    await page.getByRole("row").filter({ hasText: part }).getByRole("button", { name: "更多操作" }).click()
    await page.getByRole("button", { name: "编辑", exact: true }).click()
    const reopened = page.getByRole("dialog", { name: "编辑记录" })
    await expect(reopened.getByLabel(/整改要求/)).toHaveValue(final)
    await expect(reopened.getByRole("button", { name: "智能语音填表" })).toBeEnabled()
    await expect(reopened.getByRole("button", { name: "查看润色稿" })).toHaveCount(0)
    await expect(reopened.getByRole("button", { name: "文字描述" })).toHaveCount(0)
  } finally {
    await post(page, headers, root + "/records/batch-delete", { ids: [row.id] }, 204)
  }
})

test("专业监理在页面填写质量巡视，暂存后刷新仍能编辑", async ({ page }) => {
  const { root, headers } = await enter(page, "a_prof")
  await page.goto(root + qualityList)
  await page.getByRole("button", { name: "添加记录" }).click()
  const form = page.getByRole("dialog", { name: "添加记录" })
  const part = "测试-草稿-" + randomUUID().slice(0, 8)
  await form.getByLabel(/巡查部位/).fill(part)
  await form.getByLabel(/施工工作名称/).fill("测试-工作")
  await form.getByLabel(/主要巡查内容/).fill("测试-内容")
  await form.getByLabel(/存在问题及处理情况/).fill("测试-无问题")
  await form.getByLabel(/整改要求/).fill("测试-无")
  const created = page.waitForResponse(response =>
    response.url().endsWith(root + "/records") && response.request().method() === "POST")
  await form.getByRole("button", { name: "暂存" }).click()
  const response = await created
  expect(response.status()).toBe(201)
  const row = await response.json()
  expect(row.status).toBe("draft")
  await page.reload()
  const saved = page.getByRole("row").filter({ hasText: part })
  await expect(saved).toContainText("暂存")
  await saved.getByRole("button", { name: "更多操作" }).click()
  await expect(page.getByRole("button", { name: "编辑", exact: true })).toBeVisible()
  await post(page, headers, root + "/records/batch-delete", { ids: [row.id] }, 204)
  await page.reload()
  await expect(page.getByRole("button", { name: "添加记录" })).toBeVisible()
  await expect(saved).toHaveCount(0)
})

for (const approve of [true, false]) {
  const decision = approve ? "通过" : "退回"
  test("填报人提交后总监在审批页" + decision + "，原单状态同步", async ({ page }) => {
    const { root } = await enter(page, "a_chief")
    const staff = await asRole(page, "a_prof")
    const part = "测试-审批-" + randomUUID().slice(0, 8)
    const record = await (await post(page, staff, root + "/records", quality(part), 201)).json()
    expect(record.status).toBe("submitted")
    await page.goto(root + "/approvals")
    const row = page.getByRole("row").filter({ hasText: part })
    await row.getByRole("button", { name: "更多操作" }).click()
    await page.getByRole("button", { name: decision, exact: true }).click()
    const confirm = page.getByRole("button", { name: "确认" + decision, exact: true })
    if (!approve) await page.getByLabel("退回原因").fill("测试-补充说明")
    const result = page.waitForResponse(res => res.url().endsWith("/approvals/" + (approve ? "approve" : "return")))
    await confirm.click()
    expect((await result).status()).toBe(200)
    await expect(row).toHaveCount(0)
    const updated = await read(page, staff, root + "/records/" + record.id)
    expect(updated.status).toBe(approve ? "approved" : "returned")
    if (!approve) expect(updated.returnReason).toBe("测试-补充说明")
  })
}

test("总监一次退回两条每日记录，填报人能分别查看原因，未勾选记录不变", async ({ page }) => {
  const { root } = await enter(page, "a_chief")
  const staff = await asRole(page, "a_prof")
  const prefix = "测试-批退-" + randomUUID().slice(0, 8)
  const records = []
  for (const suffix of ["甲", "乙", "丙"]) {
    const part = prefix + suffix
    const { id } = await (await post(page, staff, root + "/records", quality(part), 201)).json()
    records.push({ part, id })
  }
  await page.goto(root + "/approvals")
  const rows = page.getByRole("row").filter({ hasText: prefix })
  await expect(rows).toHaveCount(3)
  for (const record of records.slice(0, 2)) {
    await rows.filter({ hasText: record.part }).getByRole("checkbox").click()
  }
  await page.getByRole("button", { name: "批量退回" }).click()
  const dialog = page.getByRole("dialog", { name: "批量退回" })
  await expect(dialog).toContainText("已选 2 条每日记录")
  await dialog.getByLabel("退回原因").fill("测试-补全巡视部位")
  await dialog.getByRole("button", { name: "确认退回" }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText(prefix + "丙")
  for (const record of records) {
    const saved = await read(page, staff, root + "/records/" + record.id)
    const selected = record.part !== prefix + "丙"
    expect(saved.status).toBe(selected ? "returned" : "submitted")
    if (selected) expect(saved.returnReason).toBe("测试-补全巡视部位")
  }
})

test("专业监理无法访问总监审批，直调审批接口也被拒绝", async ({ page }) => {
  const { root, headers } = await enter(page, "a_prof")
  const record = await (await post(page, headers, root + "/records", quality("测试-禁止自批"), 201)).json()
  await page.goto(root + "/approvals")
  await expect(page.getByRole("heading", { name: "没有访问权限" })).toBeVisible()
  await expect(page.getByRole("button", { name: "批量通过" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "批量退回" })).toHaveCount(0)
  await post(page, headers, root + "/approvals/return",
    { targetType: "daily_record", ids: [record.id], expectedStatus: "submitted", reason: "测试-禁止自批" }, 403)
  await post(page, headers, root + "/approvals/approve",
    { targetType: "daily_record", ids: [record.id], expectedStatus: "submitted" }, 403)
  expect((await read(page, headers, root + "/records/" + record.id)).status).toBe("submitted")
})

test("总监提交直接生效，已通过记录不能删除", async ({ page }) => {
  const { root, headers } = await enter(page, "a_chief")
  const part = "测试-直接生效-" + randomUUID().slice(0, 8)
  const record = await (await post(page, headers, root + "/records", quality(part), 201)).json()
  expect(record.status).toBe("approved")
  await page.goto(root + qualityList)
  const row = page.getByRole("row").filter({ hasText: part })
  await expect(row).toContainText("已通过")
  await row.getByRole("button", { name: "更多操作" }).click()
  await expect(page.getByRole("button", { name: "作废", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "删除", exact: true })).toHaveCount(0)
  await post(page, headers, root + "/records/batch-delete", { ids: [record.id] }, 409)
})

test("已结束项目只读，管理员不能在页面或接口新增记录", async ({ page }) => {
  const { root, headers } = await enter(page, "a_owner", "closed")
  await page.goto(root + qualityList)
  await expect(page.getByRole("tab", { name: "质量巡视" })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("button", { name: "添加记录" })).toHaveCount(0)
  await post(page, headers, root + "/records", quality("测试-结束项目"), 403)
})

test("外部施工单位不能查看内部审批，也不能创建每日记录", async ({ page }) => {
  const { root, headers } = await enter(page, "a_ext_contractor")
  await expect(page.getByRole("heading", { name: "项目首页", level: 1 })).toBeVisible()
  await expect(page.getByRole("link", { name: "总监审批" })).toHaveCount(0)
  await post(page, headers, root + "/records", quality("测试-外部"), 403)
  await page.goto(root + "/approvals")
  await expect(page.getByRole("heading", { name: "没有访问权限" })).toBeVisible()
})

test("进度照片上传、归档后首页实际加载水印图片", async ({ page }) => {
  const { root, headers } = await enter(page, "a_chief")
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 360
    canvas.height = 240
    const context = canvas.getContext("2d")!
    // 纯黑原图中没有亮色像素，转码或只添加水印背景不能产生白色文字。
    context.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL()
  })
  const buffer = Buffer.from(png.slice(png.indexOf(",") + 1), "base64")
  const upload = await page.request.post("/api" + root + "/site-photos/single", {
    headers, multipart: {
      metadata: JSON.stringify({ id: randomUUID(), position: 0, category: "photo", part: "测试-现场", subject: "", source: "album" }),
      original: { name: "test.png", mimeType: "image/png", buffer },
    },
  })
  expect(upload.status()).toBe(201)
  const { id } = await upload.json()
  const marked = await page.request.get("/api" + root + "/site-photos/" + id, { headers })
  expect(marked.status()).toBe(200)
  expect(marked.headers()["content-type"]).toBe("image/jpeg")
  const homePhotos = async () => (await read(page, headers, root + "/home")).photos as { id: string }[]
  const previous = new Set((await homePhotos()).map(photo => photo.id))
  await post(page, headers, root + "/site-photos/selection", { ids: [id], action: "archive" })
  const added = (await homePhotos()).filter(photo => !previous.has(photo.id))
  expect(added).toHaveLength(1)
  const previewPath = root + "/archive/files/" + added[0]!.id + "/preview"
  const preview = page.waitForResponse(response => response.url().endsWith(previewPath))
  await page.goto(root + "/home")
  const response = await preview
  expect(response.status()).toBe(200)
  expect(await response.body()).toEqual(await marked.body())
  const image = page.getByRole("group", { name: "现场进度照片" }).locator("img")
  await expect(image).toBeVisible()
  await image.evaluate(el => (el as HTMLImageElement).decode())
  expect(await image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(360)
  const rendered = await image.evaluate(async el => {
    const photo = el as HTMLImageElement
    const canvas = document.createElement("canvas")
    canvas.width = photo.naturalWidth
    canvas.height = photo.naturalHeight
    const context = canvas.getContext("2d")!
    context.drawImage(photo, 0, 0)
    const pixels = context.getImageData(0, 180, 360, 60).data
    let brightPixels = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i]! > 180 && pixels[i + 1]! > 180 && pixels[i + 2]! > 180) brightPixels++
    }
    const bytes = await (await fetch(photo.src)).arrayBuffer()
    return { brightPixels, bytes: Array.from(new Uint8Array(bytes)) }
  })
  expect(rendered.brightPixels).toBeGreaterThan(20)
  expect(Buffer.from(rendered.bytes)).toEqual(await marked.body())
})

for (const cancel of [false, true]) {
  test("工程款通过后进入台账，申请" + (cancel ? "作废后移出" : "更正后更新实付金额"), async ({ page }) => {
    const { root, headers } = await enter(page, "a_chief")
    const staff = await asRole(page, "a_prof")
    const unit = "测试-工程款-" + randomUUID().slice(0, 6)
    const content = {
      requestUnit: unit, periodNo: 1, contractAmount: "2000", declaredValue: "800",
      supervisorApprovedValue: "800", ownerAuditValue: "800", paymentRatio: "80",
      actualPaidAmount: "640", supervisorOpinion: "测试-同意",
    }
    const record = await (await post(page, staff, root + "/records", {
      groupCode: "payment_claim", subType: "construction_payment", recordDate, content, action: "submit",
    }, 201)).json()
    await post(page, headers, root + "/approvals/approve",
      { targetType: "daily_record", ids: [record.id], expectedStatus: "submitted" })
    const row = page.getByRole("row").filter({ hasText: unit })
    async function checkLedger(expected: "640" | "600" | null) {
      await page.goto(root + "/ledger")
      const loaded = page.waitForResponse(res => res.url().includes("/ledgers/progress_payment/records"))
      await page.getByText(/^工程进度款支付台账/).first().click()
      const response = await loaded
      expect(response.status()).toBe(200)
      const { items } = await response.json() as { items: { id: string; content: { actualPaidAmount: string } }[] }
      const matches = items.filter(item => item.id === record.id)
      if (expected === null) {
        expect(matches).toHaveLength(0)
        await expect(row).toHaveCount(0)
      } else {
        expect(matches).toHaveLength(1)
        expect(matches[0]!.content.actualPaidAmount).toBe(expected)
        await expect(row.locator('[data-column="field:actualPaidAmount"]')).toHaveText("¥" + expected + ".00")
      }
    }
    await checkLedger("640")
    const current = await read(page, staff, root + "/records/" + record.id)
    const change = await (await post(page, staff, root + "/payment-changes", {
      recordId: record.id, updatedAt: current.updatedAt, reason: "测试-复核",
      proposed: cancel ? null : { recordDate, content: { ...content, actualPaidAmount: "600" } },
    }, 201)).json()
    const decision = { id: change.id, approve: true, note: "测试-复核通过" }
    await post(page, staff, root + "/payment-changes/decision", decision, 403)
    await post(page, headers, root + "/payment-changes/decision", decision)
    await post(page, headers, root + "/payment-changes/decision", decision, 409)
    await checkLedger(cancel ? null : "600")
  })
}

test("通知单获批、下发、施工回复到复查关闭，重复回复受阻", async ({ page }) => {
  const { root, headers } = await enter(page, "a_chief")
  const contractor = await asRole(page, "a_ext_contractor")
  const reason = "测试-整改-" + randomUUID().slice(0, 8)
  const record = await (await post(page, headers, root + "/records", {
    groupCode: "construction", subType: "environment", recordDate, action: "submit",
    content: { weatherOk: true }, notice: {
      processingTime: recordDate, recipient: "测试-施工单位", cc: "测试-建设单位", reason,
      content: "测试-请整改", archive: true, isQuality: true, isSafety: false,
    },
  }, 201)).json()
  const decision = await post(page, headers, root + "/approvals/instant/" + record.notice.id + "/decision", { decision: "approved" })
  const { eventId } = await decision.json()
  const event = root + "/events/" + eventId
  const { recipients } = await read(page, headers, event)
  await page.goto(root + "/events")
  await expect(page.getByText(reason, { exact: false }).first()).toBeVisible()
  await post(page, headers, event + "/assign", { contractorId: recipients[0].id, dueDate: "2099-12-31" })
  const reply = root + "/rectifications/" + eventId + "/reply"
  const data = { content: "测试-整改完成" }
  const { id } = await (await post(page, contractor, reply, data)).json()
  await post(page, contractor, reply, data, 409)
  const result = await post(page, headers, event + "/handle",
    { replyId: id, draft: false, passed: true, conclusion: "测试-复查通过" })
  expect((await result.json()).status).toBe(1)
  await post(page, contractor, reply, data, 409)
  await page.reload()
  const completed = page.getByRole("row").filter({ hasText: reason })
  await expect(completed).toContainText("已办结")
  await expect(completed).toContainText("已完成")
})
