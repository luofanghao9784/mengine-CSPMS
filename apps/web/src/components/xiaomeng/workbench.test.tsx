import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, expect, it, vi } from "vitest"
import { apiRequest } from "@/lib/api/client"
import { localDateInUtc8 } from "../daily-records/catalog"
import { AiWorkbench } from "./workbench"

vi.mock("@/lib/api/client", () => ({ apiRequest: vi.fn() }))
vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({
    state: { status: "authenticated", me: {
      user: { isPlatformAdmin: false },
      tenants: [{ kind: "staff", tenantId: "test-company", tenantName: "测试公司" }],
      projects: [
        { projectId: "test-project", name: "测试项目", tenantId: "test-company" },
        { projectId: "00000000-0000-4000-8000-000000000001", name: "测试连续办理", tenantId: "test-company" },
      ],
    } },
  }),
}))

// 首次编译懒加载的业务模块属于测试准备，避免上一个用例卸载后仍消费下一个用例的接口响应。
beforeAll(async () => {
  await Promise.all([import("./business-conversation"), import("./business-panel")])
})

afterEach(() => {
  vi.resetAllMocks()
  window.history.replaceState({}, "", "/")
})

function requestRecord(text: string) {
  window.history.replaceState({}, "", "/projects/test-project/records")
  render(<>
    <div data-daily-project="test-project" data-record-group="construction" data-record-subtype="progress" />
    <AiWorkbench />
  </>)
  const input = screen.getByLabelText("发送给小梦")
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: "Enter" })
}

it("从对话填每日记录时沿用项目和当前子类，只打开待核对表单", async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ ok: true, data: {
    tools: [{
      id: "record_create", scope: "project", title: "测试-新增每日记录", kind: "operation",
      method: "POST", path: "/projects/:pid/records", query: {},
      body: {
        groupCode: { type: "string" }, subType: { type: "string" }, recordDate: { type: "string" },
        content: { type: "object" }, action: { type: "string", options: ["draft", "submit"] },
      },
    }],
    labels: { groupCode: "记录分组", subType: "记录子类", recordDate: "记录日期", action: "操作方式" },
    ledgers: [],
  } })
  requestRecord("帮我填下每日记录")
  expect(await screen.findByLabelText("记录子类")).toHaveValue("progress")
  expect(screen.getByLabelText("记录分组")).toHaveValue("construction")
  expect(screen.getByLabelText("记录日期")).toHaveValue(localDateInUtc8())
  expect(screen.getByLabelText("操作方式")).toHaveValue("draft")
  expect(screen.getByLabelText(/施工部位/u)).toHaveValue("")
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([
    "/xiaomeng/tools?scope=project&id=test-project",
  ])
})

it("没有填报权限时，日报别名也不能打开新增表单", async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ ok: true, data: { tools: [] } })
  requestRecord("可以帮我写下日报吗？")
  expect(await screen.findByRole("alert")).toHaveTextContent("当前项目或账号不允许新增每日记录。")
  expect(screen.queryByRole("button", { name: "核对操作" })).not.toBeInTheDocument()
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([
    "/xiaomeng/tools?scope=project&id=test-project",
  ])
})

const project = "/projects/00000000-0000-4000-8000-000000000001"
const manifest = {
  labels: {}, ledgers: [], hazards: [], archiveFolders: [], knowledgeFolders: [],
  tools: [
    { id: "weekly_create", title: "测试-暂存周报", kind: "operation", method: "POST", path: "/projects/:pid/weekly-reports" },
    { id: "monthly_create", title: "测试-暂存月报", kind: "operation", method: "POST", path: "/projects/:pid/monthly-reports" },
    { id: "monthly_reports", title: "测试-查询月报", kind: "query", method: "GET", path: "/projects/:pid/monthly-reports" },
    { id: "monthly_detail", title: "测试-月报详情", kind: "query", method: "GET", path: "/projects/:pid/monthly-reports/:mid" },
  ].map((tool) => ({ ...tool, scope: "project", query: {}, body: {} })),
}

it("小梦展示嵌套查询和旧版台账时隐去系统编号，保留业务名称和手填证书编号", async () => {
  const { Details } = await import("./business-results")
  const value = {
    items: [{ id: "测试内部标识", projectCode: "测试项目编码", employeeCode: "测试员工编码",
      name: "测试人员", certNo: "测试手填证书", formUploads: { photos: ["测试附件标识"] } }],
    columns: ["序号", "通知单编号", "事由"], rows: [[1, "测试自动单号", "测试整改事由"]],
  }
  const { container } = render(<Details value={value} manifest={{ ...manifest, tools: [] }} />)
  expect(container).toHaveTextContent("测试人员")
  expect(container).toHaveTextContent("测试手填证书")
  expect(container).toHaveTextContent("测试整改事由")
  expect(container).toHaveTextContent("已选 1 个附件")
  expect(container).not.toHaveTextContent(/测试内部标识|测试项目编码|测试员工编码|测试附件标识|通知单编号|测试自动单号/u)
})

function openConversation() {
  window.history.replaceState({}, "", project + "/home")
  render(<AiWorkbench />)
  fireEvent.click(screen.getByRole("button", { name: "模型设置" }))
  fireEvent.change(screen.getByLabelText("API 密钥"), { target: { value: "test".repeat(4) } })
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }))
  return (text: string) => {
    const input = screen.getByLabelText("发送给小梦")
    fireEvent.change(input, { target: { value: text } })
    fireEvent.keyDown(input, { key: "Enter" })
  }
}

it("每个操作必须单独确认，第二次确认不能重发周报，之后自动查询月报", async () => {
  const send = openConversation()
  const api = vi.mocked(apiRequest)
  const businessCalls = () => api.mock.calls.filter(([path]) => path.startsWith(project))
    .map(([path, init]) => [path, init?.method])
  const query = { id: "monthly_reports", args: {} }
  api.mockResolvedValueOnce({ ok: true, data: {
    plan: { id: "weekly_create", args: {} }, nextPlans: [{ id: "monthly_create", args: {} }, query],
  } }).mockResolvedValueOnce({ ok: true, data: manifest })
  send("先暂存周报，再暂存月报，最后查询月报")
  const confirm = await screen.findByRole("button", { name: "确认执行" })
  expect(businessCalls()).toEqual([])
  api.mockResolvedValueOnce({ ok: true, data: { status: "draft" } }).mockResolvedValueOnce({ ok: true, data: manifest })
  fireEvent.click(confirm)
  await screen.findByRole("heading", { name: "测试-暂存月报" })
  expect(businessCalls()).toEqual([[project + "/weekly-reports", "POST"]])
  api.mockResolvedValueOnce({ ok: true, data: { status: "draft" } }).mockResolvedValueOnce({ ok: true, data: manifest })
    .mockResolvedValueOnce({ ok: true, data: { items: [{ title: "测试-当月结果" }] } })
  fireEvent.click(screen.getByRole("button", { name: "确认执行" }))
  await screen.findByText("测试-当月结果", { selector: "summary" })
  expect(businessCalls()).toEqual([
    [project + "/weekly-reports", "POST"], [project + "/monthly-reports", "POST"], [project + "/monthly-reports", "GET"],
  ])
  expect(screen.queryByRole("button", { name: "确认执行" })).not.toBeInTheDocument()
})

it("追问第几条按本页结果定位，越界不查询，结果内容与对象编号不发给模型", async () => {
  const send = openConversation()
  const api = vi.mocked(apiRequest)
  const id = "00000000-0000-4000-8000-000000000002"
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "monthly_reports", args: {} } } })
    .mockResolvedValueOnce({ ok: true, data: manifest })
    .mockResolvedValueOnce({ ok: true, data: { items: [{ title: "测试-本地月报", id }] } })
  send("查看月报")
  await screen.findByText("测试-本地月报", { selector: "summary" })
  const detail = (rowNumber: number) => {
    api.mockResolvedValueOnce({ ok: true, data: {
      plan: { id: "monthly_detail", args: { mid: "模型猜测的编号" }, rowNumber },
    } }).mockResolvedValueOnce({ ok: true, data: manifest })
  }
  detail(2)
  send("第二条详情")
  await screen.findByText("本页没有找到这条记录，请核对名称或序号。")
  expect(api.mock.calls.filter(([path]) => path.startsWith(project))).toHaveLength(1)
  detail(1)
  api.mockResolvedValueOnce({ ok: true, data: { title: "测试-第一条详情" } })
  send("改看第一条")
  await screen.findByText("测试-第一条详情")
  expect(api.mock.calls.at(-1)?.[0]).toBe(project + "/monthly-reports/" + id)
  const follow = api.mock.calls[3]?.[1]?.body
  expect(follow).toMatchObject({
    previous: { id: "monthly_reports", count: 1, pending: false },
    messages: [
      { role: "user", content: "查看月报" },
      { role: "assistant", content: "「测试-查询月报」查询完成。" },
      { role: "user", content: "第二条详情" },
    ],
  })
})

const weeklyManifest = {
  ...manifest,
  labels: { periodStart: "开始日期", periodEnd: "结束日期" },
  tools: manifest.tools.map((tool) => tool.id === "weekly_create" ? {
    ...tool, body: {
      periodStart: { type: "string", required: true },
      periodEnd: { type: "string", required: true },
    },
  } : tool),
}

it("周报逐轮补齐并修正日期，文字确认不会写入，点击确认才继续查询", async () => {
  const api = vi.mocked(apiRequest)
  const send = openConversation()
  api.mockResolvedValueOnce({ ok: true, data: {
    plan: { id: "weekly_create", args: {} }, nextPlans: [{ id: "monthly_reports", args: {} }],
  } }).mockResolvedValueOnce({ ok: true, data: weeklyManifest })
  send("先暂存周报，再查月报")
  await screen.findByText("周报从哪天开始？也可以一次回复起止日期。")
  api.mockResolvedValueOnce({ ok: true, data: weeklyManifest })
  send("2026年4月6日")
  await screen.findByText("周报到哪天结束？")
  api.mockResolvedValueOnce({ ok: true, data: weeklyManifest })
  send("2026-04-13")
  await screen.findByText("周报周期需为 1 至 7 天。周报到哪天结束？")
  expect(screen.queryByRole("button", { name: "确认执行" })).not.toBeInTheDocument()
  api.mockResolvedValueOnce({ ok: true, data: weeklyManifest })
  send("2026-04-12")
  const confirm = await screen.findByRole("button", { name: "确认执行" })
  send("确认")
  expect(await screen.findByRole("alert")).toHaveTextContent("请核对后点击「确认执行」。")
  expect(api.mock.calls.filter(([path]) => path === "/xiaomeng/chat")).toHaveLength(1)
  expect(api.mock.calls.filter(([path]) => path.startsWith(project))).toHaveLength(0)
  api.mockResolvedValueOnce({ ok: true, data: { status: "draft" } })
    .mockResolvedValueOnce({ ok: true, data: weeklyManifest })
    .mockResolvedValueOnce({ ok: true, data: { items: [{ title: "测试-续查结果" }] } })
  fireEvent.click(confirm)
  await screen.findByText("测试-续查结果", { selector: "summary" })
  const business = api.mock.calls.filter(([path]) => path.startsWith(project))
  expect(business.map(([path, init]) => [path, init?.method])).toEqual([
    [project + "/weekly-reports", "POST"], [project + "/monthly-reports", "GET"],
  ])
  expect(business[0]?.[1]?.body).toEqual({ periodStart: "2026-04-06", periodEnd: "2026-04-12" })
})

it("手工补齐表单也会复核权限，已失权时撤下办理入口", async () => {
  const api = vi.mocked(apiRequest)
  const send = openConversation()
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "weekly_create", args: {} } } })
    .mockResolvedValueOnce({ ok: true, data: weeklyManifest })
  send("帮我暂存周报")
  await screen.findByText("周报从哪天开始？也可以一次回复起止日期。")
  fireEvent.change(screen.getByLabelText("开始日期 *"), { target: { value: "2026-04-06" } })
  fireEvent.change(screen.getByLabelText("结束日期 *"), { target: { value: "2026-04-12" } })
  api.mockResolvedValueOnce({ ok: true, data: { ...weeklyManifest, tools: [] } })
  fireEvent.click(screen.getByRole("button", { name: "核对操作" }))
  expect(await screen.findByRole("alert")).toHaveTextContent("当前范围已无法使用这个工具")
  expect(screen.queryByRole("button", { name: "确认执行" })).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "核对操作" })).not.toBeInTheDocument()
  expect(api.mock.calls.filter(([path]) => path.startsWith(project))).toHaveLength(0)
})

it("退回记录读取原文后仍需追问修改内容，只提交指定记录的新进度", async () => {
  const api = vi.mocked(apiRequest)
  const send = openConversation()
  const rid = "00000000-0000-4000-8000-000000000003"
  const shared = { scope: "project", path: "/projects/:pid/records/:rid", query: {} }
  const catalog = { ...manifest, tools: [
    { ...shared, id: "record_detail", title: "测试-记录详情", method: "GET", kind: "query", body: {} },
    { ...shared, id: "record_edit", title: "测试-修改记录", method: "PATCH", kind: "operation", body: {
      groupCode: { type: "string" }, subType: { type: "string" }, action: { type: "string", required: true },
      recordDate: { type: "string", required: true }, content: { type: "object", required: true },
    } },
  ] }
  const content = { constructionPart: "测试-甲区", workName: "测试-绑扎", progressDescription: "测试-原进度" }
  const row = { id: rid, status: "returned", groupCode: "construction", subType: "progress", recordDate: "2026-04-06", content }
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "record_edit", args: { rid, action: "submit" } } } })
    .mockResolvedValueOnce({ ok: true, data: catalog })
    .mockResolvedValueOnce({ ok: true, data: row })
  send("把退回的每日记录修改后重提")
  await screen.findByText("请告诉我修改后的形象进度。")
  expect(screen.queryByRole("button", { name: "确认执行" })).not.toBeInTheDocument()
  api.mockResolvedValueOnce({ ok: true, data: catalog })
  send("测试-完成六成")
  const confirm = await screen.findByRole("button", { name: "确认执行" })
  const calls = () => api.mock.calls.filter(([path]) => path.startsWith(project))
  expect(calls().map(([path, init]) => [path, init?.method])).toEqual([[project + "/records/" + rid, "GET"]])
  api.mockResolvedValueOnce({ ok: true, data: { status: "submitted" } })
  fireEvent.click(confirm)
  await screen.findByText("「测试-修改记录」办理成功。")
  expect(calls()).toHaveLength(2)
  expect(calls()[1]?.[0]).toBe(project + "/records/" + rid)
  expect(calls()[1]?.[1]).toMatchObject({ method: "PATCH", body: {
    action: "submit", recordDate: row.recordDate, content: { ...content, progressDescription: "测试-完成六成" },
  } })
})

it("补填工程进展时模型省略子类且多包一层正文，仍沿用原表单并保留已填项", async () => {
  const api = vi.mocked(apiRequest)
  const send = openConversation()
  const catalog = { ...manifest, tools: [{
    id: "record_create", title: "测试-记录补填", scope: "project", method: "POST", kind: "operation",
    path: "/projects/:pid/records", query: {},
    body: {
      groupCode: { type: "string" }, subType: { type: "string" }, recordDate: { type: "string" },
      content: { type: "object", required: true }, action: { type: "string", required: true },
    },
  }] }
  const tab = { groupCode: "construction", subType: "progress" }
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "record_create", args: tab } } })
    .mockResolvedValueOnce({ ok: true, data: catalog })
  send("帮我填工程施工进展情况，先暂存")
  await screen.findByText("请告诉我施工部位。")
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "record_create", args: {
    content: { progress: { constructionPart: "测试甲区", workName: "测试绑扎" } },
  } } } }).mockResolvedValueOnce({ ok: true, data: catalog })
  send("施工部位填测试甲区，工作名称是测试绑扎")
  await screen.findByText("请告诉我形象进度。")
  expect(api.mock.calls[2]?.[1]?.body).toMatchObject({ recordTab: tab, previous: { id: "record_create", pending: true } })
  api.mockResolvedValueOnce({ ok: true, data: catalog })
  send("测试已完成六成")
  await screen.findByRole("button", { name: "确认执行" })
  for (const text of ["测试甲区", "测试绑扎", "测试已完成六成"]) expect(screen.getByText(text)).toBeInTheDocument()
  expect(api.mock.calls.filter(([path]) => path.startsWith(project))).toHaveLength(0)
})

it("建设用途按用户指定的中文选项核对，拒绝模型给错的编号", async () => {
  const api = vi.mocked(apiRequest)
  const send = openConversation()
  const shared = { scope: "project", path: "/projects/:pid/home/profile", query: {} }
  const catalog = { ...manifest, tools: [
    { ...shared, id: "profile", title: "测试-查看概况", method: "GET", kind: "query", body: {} },
    { ...shared, id: "profile_save", title: "测试-保存概况", method: "PUT", kind: "operation", body: {
      constructionPurpose: { type: "number", required: true, options: [0, 1, 2, 3] },
      constructionUnit: { type: "string" },
    } },
  ] }
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "profile_save", args: {} } } })
    .mockResolvedValueOnce({ ok: true, data: catalog })
    .mockResolvedValueOnce({ ok: true, data: { constructionUnit: "测试-原建设单位", constructionPurpose: null } })
  send("帮我修改工程概况")
  await screen.findByText("工程的建设用途是哪一类？")
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "profile_save", args: { constructionPurpose: 0 } } } })
    .mockResolvedValueOnce({ ok: true, data: catalog })
  send("选择住宅，其他内容保持不变")
  const confirm = await screen.findByRole("button", { name: "确认执行" })
  expect(screen.getByText("住宅")).toBeInTheDocument()
  expect(api.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0)
  api.mockResolvedValueOnce({ ok: true, data: { constructionPurpose: 1 } })
  fireEvent.click(confirm)
  await screen.findByText("「测试-保存概况」办理成功。")
  expect(api.mock.calls.at(-1)?.[1]?.body).toEqual({ constructionPurpose: 1, constructionUnit: "测试-原建设单位" })
})

const reportCatalog = {
  ...weeklyManifest,
  tools: [
    ...weeklyManifest.tools.map((tool) => tool.id === "weekly_create" ? {
      ...tool, body: { ...tool.body, action: { type: "string" }, progressCompleted: { type: "string" } },
    } : tool),
    {
      id: "report_source", title: "测试-汇总素材", kind: "query", method: "GET",
      path: "/projects/:pid/records/report-source", scope: "project", body: {},
      query: { kind: { type: "string" }, from: { type: "string" }, to: { type: "string" } },
    },
    {
      id: "weekly_detail", title: "测试-回查周报", kind: "query", method: "GET",
      path: "/projects/:pid/weekly-reports/:wid", scope: "project", query: {}, body: {},
    },
  ],
}

const material = { id: "report_source", args: { kind: "weekly", from: "2026-05-04", to: "2026-05-10" } }
const saveAndRead = [
  { id: "weekly_create", args: { action: "draft" } },
  { id: "weekly_detail", args: { wid: "模型猜测的错误编号" }, rowNumber: 1 },
]

it("先查再填报，追问补齐后仍按本次保存编号自动回查", async () => {
  const send = openConversation()
  const api = vi.mocked(apiRequest)
  const id = "00000000-0000-4000-8000-000000000003"
  const body = { periodStart: "2026-05-04", periodEnd: "2026-05-10", action: "draft" }
  api.mockResolvedValueOnce({ ok: true, data: {
    plan: { id: "monthly_reports", args: {} },
    nextPlans: [{ id: "weekly_create", args: { periodStart: body.periodStart, action: "draft" } }],
  } }).mockResolvedValueOnce({ ok: true, data: reportCatalog })
    .mockResolvedValueOnce({ ok: true, data: { items: [], total: 0 } })
  send("先查月报，再暂存一份从5月4日开始的周报")
  await screen.findByText("周报到哪天结束？")
  api.mockResolvedValueOnce({ ok: true, data: reportCatalog })
  send("2026-05-10")
  const confirm = await screen.findByRole("button", { name: "确认执行" })
  expect(api.mock.calls.filter(([path]) => path === project + "/weekly-reports")).toHaveLength(0)
  api.mockResolvedValueOnce({ ok: true, data: { id } })
    .mockResolvedValueOnce({ ok: true, data: reportCatalog })
    .mockResolvedValueOnce({ ok: true, data: { ...body, id, status: "draft" } })
  fireEvent.click(confirm)
  await screen.findByText(/已回查，核对字段一致/u)
  expect(api.mock.calls.filter(([path]) => path.startsWith(project)).map(([path, init]) => [path, init?.method]))
    .toEqual([[project + "/monthly-reports", "GET"], [project + "/weekly-reports", "POST"],
      [project + "/weekly-reports/" + id, "GET"]])
})

it("汇总素材在本地填入周报，回查只认本次保存编号，值不一致就停止后续操作", async () => {
  const send = openConversation()
  const api = vi.mocked(apiRequest)
  const id = "00000000-0000-4000-8000-000000000003"
  const fields = { progressCompleted: "测试-甲区完成三成" }
  const body = { periodStart: "2026-05-04", periodEnd: "2026-05-10", action: "draft", ...fields }
  api.mockResolvedValueOnce({ ok: true, data: {
    plan: material, nextPlans: [...saveAndRead, { id: "monthly_create", args: {} }],
  } }).mockResolvedValueOnce({ ok: true, data: reportCatalog })
    .mockResolvedValueOnce({ ok: true, data: { fields, omitted: 1 } })
  send("先汇总每日记录并暂存周报，回查后继续暂存月报")
  const confirm = await screen.findByRole("button", { name: "确认执行" })
  expect(screen.getByText(/另有 1 条超出字数限制/u)).toBeVisible()
  expect(api.mock.calls.filter(([path]) => path.startsWith(project)).map(([path]) => path)).toEqual([
    project + "/records/report-source?kind=weekly&from=2026-05-04&to=2026-05-10",
  ])
  api.mockResolvedValueOnce({ ok: true, data: { id } })
    .mockResolvedValueOnce({ ok: true, data: reportCatalog })
    .mockResolvedValueOnce({ ok: true, data: { ...body, id, progressCompleted: "测试-不同内容", status: "draft" } })
  fireEvent.click(confirm)
  expect(await screen.findByRole("alert")).toHaveTextContent("回查内容与确认值不一致")
  expect(api.mock.calls[3]?.[1]?.body).toEqual(body)
  expect(api.mock.calls.at(-1)?.[0]).toEqual(project + "/weekly-reports/" + id)
  expect(api.mock.calls.filter(([path]) => path === "/xiaomeng/chat")).toHaveLength(1)
  expect(screen.queryByRole("button", { name: "确认执行" })).not.toBeInTheDocument()
  expect(screen.queryByRole("heading", { name: "测试-暂存月报" })).not.toBeInTheDocument()
})

it("指定汇总的周期没有已通过素材时，停止办理而不生成空报表", async () => {
  const send = openConversation()
  const api = vi.mocked(apiRequest)
  api.mockResolvedValueOnce({ ok: true, data: { plan: material, nextPlans: saveAndRead } })
    .mockResolvedValueOnce({ ok: true, data: reportCatalog })
    .mockResolvedValueOnce({ ok: true, data: { fields: {}, omitted: 0 } })
  send("用这周已通过的每日记录填周报并回查")
  expect(await screen.findByText(/未创建空报表/u)).toBeVisible()
  expect(screen.queryByRole("button", { name: "确认执行" })).not.toBeInTheDocument()
  expect(api.mock.calls.filter(([path]) => path.startsWith(project)).map(([, init]) => init?.method)).toEqual(["GET"])
})

it("参建单位详情下有项目时仍以原单位办理，不能拿关联项目的编号开户", async () => {
  const { resultRows } = await import("./business-conversation")
  const party = { id: "测试-参建单位", name: "测试-施工单位" }
  const linked = { id: "测试-项目", name: "测试-工程" }
  expect(resultRows({ party, projects: [linked] })).toEqual([party])
  expect(resultRows({ projects: [linked], total: 1 })).toEqual([linked])
})

it("用户给出完整编号时不把列表第一条当作指定对象", async () => {
  const api = vi.mocked(apiRequest)
  const send = openConversation()
  const mid = "00000000-0000-4000-8000-000000000019"
  api.mockResolvedValueOnce({ ok: true, data: {
    plan: { id: "monthly_reports", args: {} }, nextPlans: [{ id: "monthly_detail", args: { mid } }],
  } }).mockResolvedValueOnce({ ok: true, data: manifest })
    .mockResolvedValueOnce({ ok: true, data: { items: [{ id: "00000000-0000-4000-8000-000000000018" }], total: 2 } })
    .mockResolvedValueOnce({ ok: true, data: { id: mid, title: "测试-指定报告" } })
  send("先查月报列表，再打开编号为" + mid + "的月报")
  await screen.findByText("测试-指定报告")
  expect(api.mock.calls.filter(([path]) => path.startsWith(project)).map(([path]) => path)).toEqual([
    project + "/monthly-reports", project + "/monthly-reports/" + mid,
  ])
})

it("操作回查不一致时保留办理回执，停止下一步且不重发", async () => {
  const send = openConversation()
  const api = vi.mocked(apiRequest)
  const pid = project.split("/")[2]!
  const tools = [...manifest.tools,
    { id: "project_home", title: "测试-项目首页", scope: "project", kind: "query", method: "GET",
      path: "/projects/:pid/home", query: {}, body: {} },
    { id: "progress_save", title: "测试-工程进度", scope: "project", kind: "operation", method: "PUT",
      path: "/projects/:pid/home/progress-ratio", query: {}, body: { ratio: { type: "string", required: true } } },
  ]
  api.mockResolvedValueOnce({ ok: true, data: {
    plan: { id: "progress_save", args: { ratio: "42" } }, nextPlans: [{ id: "monthly_create", args: {} }],
  } }).mockResolvedValueOnce({ ok: true, data: { ...manifest, tools } })
  send("更新工程进度为42%，再暂存月报")
  const confirm = await screen.findByRole("button", { name: "确认执行" })
  api.mockResolvedValueOnce({ ok: true, data: { physicalProgressRatio: "42" } })
    .mockResolvedValueOnce({ ok: true, data: { project: { id: pid }, profile: { physicalProgressRatio: "41" } } })
  fireEvent.click(confirm)
  await screen.findByText(/本次回查未通过，已停止后续步骤/u)
  expect(screen.queryByText(/办理成功/u)).toBeNull()
  expect(screen.queryByRole("button", { name: "确认执行" })).toBeNull()
  expect(api.mock.calls.filter(([path]) => path.startsWith(project)).map(([path, options]) => [path, options?.method]))
    .toEqual([[project + "/home/progress-ratio", "PUT"], [project + "/home", "GET"]])
  api.mockResolvedValueOnce({ ok: true, data: { project: { id: pid }, profile: { physicalProgressRatio: "42" } } })
  fireEvent.click(screen.getByRole("button", { name: "重新回查" }))
  await screen.findByText(/项目进度与填写值一致/u)
  expect(api.mock.calls.filter(([path]) => path.startsWith(project)).map(([path, options]) => [path, options?.method]))
    .toEqual([[project + "/home/progress-ratio", "PUT"], [project + "/home", "GET"], [project + "/home", "GET"]])
  expect(screen.queryByRole("button", { name: "确认执行" })).toBeNull()
})

it("批量删除不能只看第一页，原编号在后页仍可见时回查失败", async () => {
  const { verifyOperation } = await import("./business-verification")
  const api = vi.mocked(apiRequest)
  const workspace = { scope: "project" as const, id: project.split("/")[2] }
  const list = { ...manifest.tools[0]!, group: "人员资格", id: "qualifications", kind: "query" as const, method: "GET",
    scope: "project" as const, path: "/projects/:pid/qualification-personnel", query: {
      page: { type: "number" as const }, pageSize: { type: "number" as const },
    } }
  const remove = { ...list, id: "qualifications_delete", kind: "operation" as const, method: "POST" }
  const outcome = {
    tool: remove, manifest: { ...manifest, tools: [list, remove] },
    args: { ids: ["测试-甲", "测试-乙"] }, data: { deleted: 2 },
  }
  api.mockResolvedValueOnce({ ok: true, data: { items: [{ id: "测试-丙" }], total: 2, page: 1 } })
    .mockResolvedValueOnce({ ok: true, data: { items: [{ id: "测试-乙" }], total: 2, page: 2 } })
  await expect(verifyOperation(outcome, workspace, new AbortController().signal)).rejects.toThrow("仍能查到应已删除的对象")
  expect(api.mock.calls.map(([path]) => path)).toEqual([
    project + "/qualification-personnel?page=1&pageSize=50", project + "/qualification-personnel?page=2&pageSize=50",
  ])
})

it("密码重置前后的事件编号相同不能判为本次重置成功", async () => {
  const { verifyOperation } = await import("./business-verification")
  const tool = { ...manifest.tools[0]!, group: "公司成员", id: "member_reset", scope: "tenant" as const, kind: "operation" as const }
  vi.mocked(apiRequest).mockResolvedValueOnce({ ok: true, data: { marker: "测试-旧事件" } })
  await expect(verifyOperation({
    tool, manifest: { ...manifest, tools: [tool] }, args: { memberId: "测试-成员" }, data: {},
  }, { scope: "tenant", id: "测试-公司" }, new AbortController().signal, { marker: "测试-旧事件" }))
    .rejects.toThrow("未核对到本次重置事件")
})

it("切换项目后清空原项目的确认、草稿和会话标题，失权地址不回退到其他项目", async () => {
  const send = openConversation()
  const api = vi.mocked(apiRequest)
  api.mockResolvedValueOnce({ ok: true, data: { plan: { id: "weekly_create", args: {} } } })
    .mockResolvedValueOnce({ ok: true, data: manifest })
  send("测试-原项目暂存周报")
  await screen.findByRole("button", { name: "确认执行" })
  fireEvent.change(screen.getByLabelText("发送给小梦"), { target: { value: "测试-原项目待补信息" } })
  window.history.pushState({}, "", "/projects/test-project/home")
  fireEvent.popState(window)
  expect(screen.queryByRole("button", { name: "确认执行" })).not.toBeInTheDocument()
  expect(screen.getByLabelText("发送给小梦")).toHaveValue("")
  fireEvent.click(screen.getByRole("button", { name: "会话记录" }))
  expect(screen.queryByText("测试-原项目暂存周报")).not.toBeInTheDocument()
  window.history.pushState({}, "", "/projects/test-forbidden/home")
  fireEvent.popState(window)
  fireEvent.click(screen.getByRole("button", { name: "业务工具" }))
  await screen.findByText("当前页面没有可用的业务权限，请先进入有权访问的公司或项目。")
  expect(api).toHaveBeenCalledTimes(2)
})
