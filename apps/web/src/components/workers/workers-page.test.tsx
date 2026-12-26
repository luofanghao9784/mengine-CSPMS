import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { listCompanyParties } from "@/lib/api/parties"

import { WorkersPage, genderLabel, validateWorkerForm } from "./workers-page"
import type { WorkerRow, WorkersApi, WorkersList } from "./types"

vi.mock("@/lib/api/parties", () => ({
  listCompanyParties: vi.fn(),
}))

const PROJECTS = [
  { id: "demo-project-01", name: "演示项目-甲（测试）" },
  { id: "demo-project-02", name: "演示项目-乙（测试）" },
]

const CONTRACTOR = { id: "party-contractor", name: "测试-花名册施工单位（演示）" }

const ROW: WorkerRow = {
  id: "worker-01",
  name: "测试-花名册人员甲（演示）",
  gender: "male",
  hometown: "演示省/演示市/演示区",
  entryTime: "2026-01-01",
  screenTime: null,
  telMasked: "199****1111",
  partyId: CONTRACTOR.id,
  partyName: CONTRACTOR.name,
  projectId: PROJECTS[0]!.id,
  projectName: PROJECTS[0]!.name,
  position: "木工",
  isMigrantWorker: true,
  isUnpaidWages: false,
  isSignAContract: true,
  createdAt: "2026-01-01T08:00:00.000Z",
}

const ROW_SECOND: WorkerRow = {
  ...ROW,
  id: "worker-02",
  name: "测试-花名册人员乙（演示）",
  gender: null,
  telMasked: null,
  partyId: null,
  partyName: null,
  projectId: null,
  projectName: null,
  position: null,
  isMigrantWorker: false,
}

const VIEW_PERMISSIONS = new Set(["company.worker.view"])
const MANAGE_PERMISSIONS = new Set(["company.worker.view", "company.worker.manage"])

function listBody(items: WorkerRow[], canManage: boolean): WorkersList {
  return { items, total: items.length, page: 1, pageSize: 10, viewer: { canManage } }
}

function createApi(items: WorkerRow[], canManage = true): {
  api: WorkersApi
  create: ReturnType<typeof vi.fn>
  update: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
} {
  const create = vi.fn().mockResolvedValue({ ok: true, data: ROW })
  const update = vi.fn().mockResolvedValue({ ok: true, data: ROW })
  const remove = vi.fn().mockResolvedValue({ ok: true, data: { deleted: 1 } })
  const api: WorkersApi = {
    list: vi.fn().mockResolvedValue({ ok: true, data: listBody(items, canManage) }),
    create,
    update,
    remove,
  }
  return { api, create, update, remove }
}

async function renderPage(options: {
  items: WorkerRow[]
  permissions: Set<string>
  canManage?: boolean
}) {
  const harness = createApi(options.items, options.canManage ?? true)
  render(
    <WorkersPage permissions={options.permissions} projects={PROJECTS} api={harness.api} />,
  )
  await waitFor(() => {
    expect(screen.getByText(options.items[0]?.name ?? "")).toBeInTheDocument()
  })
  return harness
}

beforeEach(() => {
  vi.mocked(listCompanyParties).mockResolvedValue({
    ok: true,
    data: {
      items: [
        {
          id: CONTRACTOR.id,
          type: "contractor",
          name: CONTRACTOR.name,
          creditCode: null,
          region: null,
          regionCodes: null,
          regionPath: null,
          level: null,
          contactName: null,
          contactPhone: null,
          remark: null,
          isActive: true,
          projectIds: [],
          projectCount: 0,
          workerCount: 0,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 100,
    },
  })
})

describe("F-51 施工人员管理页面列表", () => {
  it("列表为空时标题为「暂无数据」，补充说明保留", async () => {
    const harness = createApi([])
    render(<WorkersPage permissions={VIEW_PERMISSIONS} projects={PROJECTS} api={harness.api} />)

    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(
      screen.getByText("当前筛选条件下没有施工人员，可以调整筛选条件后重试。"),
    ).toBeInTheDocument()
  })

  it("验收 1：优先显示所在项目、岗位和单位，手机号脱敏、未知值显示 —、分页显示总条数", async () => {
    await renderPage({ items: [ROW, ROW_SECOND], permissions: VIEW_PERMISSIONS })

    const headers = screen.getAllByRole("columnheader").map((item) => item.textContent)
    expect(headers).toEqual([
      "人员名字",
      "所在项目",
      "人员岗位",
      "所属单位",
      "联系方式",
      "是否农民工",
      "性别",
    ])

    const first = screen.getByText("测试-花名册人员甲（演示）").closest<HTMLElement>('[role="row"]')
    expect(first).not.toBeNull()
    expect(within(first as HTMLElement).getByText("199****1111")).toBeInTheDocument()
    expect(within(first as HTMLElement).getByText("男")).toBeInTheDocument()
    expect(within(first as HTMLElement).getByText("木工")).toBeInTheDocument()
    expect(within(first as HTMLElement).getByText(CONTRACTOR.name)).toBeInTheDocument()
    expect(within(first as HTMLElement).getByText(PROJECTS[0]!.name)).toBeInTheDocument()

    const second = screen.getByText("测试-花名册人员乙（演示）").closest<HTMLElement>('[role="row"]')
    expect(within(second as HTMLElement).getAllByText("—")).toHaveLength(5)
    expect(within(second as HTMLElement).getByText("否")).toBeInTheDocument()

    expect(screen.getByText("第 1–2 条，共 2 条")).toBeInTheDocument()
    expect(genderLabel(null)).toBe("—")
    expect(genderLabel("female")).toBe("女")
  })

  it("反向：无 manage 权限时不显示添加、删除、编辑与勾选列", async () => {
    await renderPage({ items: [ROW], permissions: VIEW_PERMISSIONS, canManage: false })

    expect(screen.queryByRole("button", { name: "添加施工人员" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除施工人员档案" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
  })

  it("正向：有 manage 权限时可勾选并删除，删除前确认「确定要删除吗？」", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [ROW, ROW_SECOND], permissions: MANAGE_PERMISSIONS })

    expect(screen.getByRole("button", { name: "添加施工人员" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "删除施工人员档案" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("checkbox", { name: "选择 测试-花名册人员甲（演示）" }))
    const deleteButton = screen.getByRole("button", { name: "删除施工人员档案" })
    expect(deleteButton).toBeEnabled()
    await user.click(deleteButton)

    const dialog = await screen.findByRole("dialog", { name: "删除施工人员档案" })
    expect(within(dialog).getByText("将删除 1 份施工人员档案，仅影响花名册，不删除登录账号。")).toBeInTheDocument()
    expect(within(dialog).getByRole("listitem").textContent).toBe(ROW.name + (ROW.projectName ? " · " + ROW.projectName : ""))
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }))

    await waitFor(() => {
      expect(harness.remove).toHaveBeenCalledWith(["worker-01"])
    })
    expect(screen.queryByRole("dialog", { name: "删除施工人员档案" })).not.toBeInTheDocument()
  })

  it("正向：编辑弹窗沿用「员工信息」与「保存修改」「取消」，手机号留空不提交", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [ROW], permissions: MANAGE_PERMISSIONS })

    await user.click(screen.getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: "员工信息" })
    expect(within(dialog).getByRole("button", { name: "保存修改" })).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "保存" })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("button", { name: "关闭" })).not.toBeInTheDocument()

    expect(within(dialog).queryByLabelText(/身份证/)).not.toBeInTheDocument()
    const tel = within(dialog).getByLabelText(/^手机号/)
    expect(tel).toHaveValue("")
    const position = within(dialog).getByLabelText("工种")
    await user.clear(position)
    await user.type(position, "测试-电工（演示）")
    await user.click(within(dialog).getByRole("button", { name: "保存修改" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    const call = harness.update.mock.calls[0]
    expect(call?.[0]).toBe("worker-01")
    const payload = call?.[1] as Record<string, unknown>
    expect(payload).not.toHaveProperty("tel")
    expect(payload).not.toHaveProperty("idCardLast6")
    expect(payload).toMatchObject({
      name: "测试-花名册人员甲（演示）",
      gender: "male",
      partyId: CONTRACTOR.id,
      projectId: PROJECTS[0]!.id,
      position: "测试-电工（演示）",
      isMigrantWorker: true,
      isUnpaidWages: false,
      isSignAContract: true,
    })
  })
})

describe("F-51 施工人员管理新建表单", () => {
  it("验收 1：新建表单字段完整，所属单位只列施工单位，提交载荷正确", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [ROW], permissions: MANAGE_PERMISSIONS })

    await user.click(screen.getByRole("button", { name: "添加施工人员" }))
    const dialog = await screen.findByRole("dialog", { name: "员工信息" })

    expect(within(dialog).queryByLabelText(/身份证/)).not.toBeInTheDocument()
    for (const label of [
      /员工姓名/,
      "性别",
      "籍贯",
      "进场时间",
      "出场时间",
      /手机号/,
      "所属单位",
      "工作项目",
      "工种",
    ]) {
      expect(within(dialog).getByLabelText(label)).toBeInTheDocument()
    }
    for (const label of ["是否农民工", "是否拖欠工资", "是否签订合同"]) {
      expect(within(dialog).getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "false")
    }

    await user.type(within(dialog).getByLabelText(/员工姓名/), "测试-新建人员（演示）")

    await user.click(within(dialog).getByRole("combobox", { name: "所属单位" }))
    await user.click(await screen.findByRole("option", { name: CONTRACTOR.name }))
    await user.click(within(dialog).getByRole("combobox", { name: "工作项目" }))
    await user.click(await screen.findByRole("option", { name: PROJECTS[1]!.name }))
    const group = within(dialog).getByRole("radiogroup", { name: "性别" })
    await user.click(within(group).getByRole("radio", { name: "女" }))
    fireEvent.change(within(dialog).getByLabelText("进场时间"), {
      target: { value: "2026-03-01" },
    })

    await user.click(within(dialog).getByRole("button", { name: "添加施工人员" }))

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledWith({
        name: "测试-新建人员（演示）",
        gender: "female",
        hometown: null,
        entryTime: "2026-03-01",
        screenTime: null,
        tel: null,
        partyId: CONTRACTOR.id,
        projectId: PROJECTS[1]!.id,
        position: null,
        isMigrantWorker: false,
        isUnpaidWages: false,
        isSignAContract: false,
      })
    })
  })

  it("验收 4：手机号须 11 位、出场不得早于进场", async () => {
    const user = userEvent.setup()
    const harness = await renderPage({ items: [ROW], permissions: MANAGE_PERMISSIONS })

    await user.click(screen.getByRole("button", { name: "添加施工人员" }))
    const dialog = await screen.findByRole("dialog", { name: "员工信息" })
    await user.type(within(dialog).getByLabelText(/员工姓名/), "测试-校验人员（演示）")

    await user.type(within(dialog).getByLabelText(/手机号/), "1990000111")
    await user.click(within(dialog).getByRole("button", { name: "添加施工人员" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("手机号须为 11 位数字")
    expect(harness.create).not.toHaveBeenCalled()

    const tel = within(dialog).getByLabelText(/手机号/)
    await user.clear(tel)
    await user.type(tel, "19900001111")
    fireEvent.change(within(dialog).getByLabelText("进场时间"), {
      target: { value: "2026-06-30" },
    })
    fireEvent.change(within(dialog).getByLabelText("出场时间"), {
      target: { value: "2026-01-01" },
    })
    await user.click(within(dialog).getByRole("button", { name: "添加施工人员" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("出场时间不得早于进场时间")
    expect(harness.create).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText("出场时间"), {
      target: { value: "2026-12-31" },
    })
    await user.click(within(dialog).getByRole("button", { name: "添加施工人员" }))
    await waitFor(() => {
      expect(harness.create).toHaveBeenCalledTimes(1)
    })
  })

  it("validateWorkerForm 校验单项格式", () => {
    expect(validateWorkerForm({})).toBeNull()
    expect(validateWorkerForm({ idCardLast6: "12345" })).toBeNull()
    expect(validateWorkerForm({ tel: "1990000111" })).toBe("手机号须为 11 位数字")
    expect(validateWorkerForm({ entryTime: "2026-06-30", screenTime: "2026-01-01" })).toBe(
      "出场时间不得早于进场时间",
    )
  })
})