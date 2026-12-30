import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/api/errors"
import { ProjectTeamPage } from "./project-team-page"
import { type TeamData, type teamApi } from "./team-api"

function example(): TeamData {
  return {
    canManage: true, version: "team-1", meId: "chief", snapshot: false,
    project: { id: "demo-team", name: "测试-团队项目", status: "in_progress" },
    members: [
      { id: "chief", name: "测试-总监", position: "chief_supervisor" },
      { id: "prof", name: "测试-专监", position: "prof_supervisor" },
      { id: "one", name: "测试-同名", position: "inspector" },
      { id: "two", name: "测试-同名", position: "inspector" },
    ],
    catalog: [{ id: "one-subject", name: "土建" }, { id: "two-subject", name: "机电" }, { id: "three-subject", name: "安全" }],
    candidates: [{ id: "candidate", name: "测试-候选" }, { id: "other", name: "测试-其他" }],
    areas: [
      { id: "a", name: "测试-甲区", scopes: [
        { id: "civil", specialty: "土建", leadId: "chief", assistantIds: [], needsReview: false },
        { id: "me", specialty: "机电", leadId: null, assistantIds: ["prof"], needsReview: false },
      ] },
      { id: "b", name: "测试-乙区", scopes: [
        { id: "safety", specialty: "安全", leadId: "one", assistantIds: [], needsReview: true },
      ] },
    ],
    summary: { memberCount: 4, vacantCount: 1, requiredCount: 3, reviewCount: 1 },
  }
}

const ok = (data: TeamData) => ({ ok: true as const, data })
const fail = (status: number, message: string) => ({
  ok: false as const, error: new ApiError(message, { code: "DEMO_ERROR", status, requestId: "demo" }),
})

async function setup(team = example()) {
  const user = userEvent.setup()
  const api = {
    read: vi.fn<typeof teamApi.read>().mockResolvedValue(ok(team)),
    change: vi.fn<typeof teamApi.change>().mockResolvedValue(ok(team)),
  }
  render(<ProjectTeamPage projectId="demo-team" api={api} />)
  await screen.findByRole("tab", { name: "责任分工" })
  return { user, api }
}
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const tab = () => screen.getByRole("tab", { name: "监理成员" })
const edit = () => screen.getByRole("dialog")

describe("项目团队", () => {
  it.each([true, false])("三个栏目均无刷新按钮，返回窗口自动同步分工，管理权限 %s", async (canManage) => {
    const { user, api } = await setup({ ...example(), canManage })
    for (const name of ["责任分工", "监理成员", "区域与专业"]) {
      await user.click(screen.getByRole("tab", { name }))
      expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true")
      expect(screen.queryByRole("button", { name: /刷新/ })).toBeNull()
    }
    await user.click(screen.getByRole("tab", { name: "责任分工" }))
    const latest = example()
    latest.canManage = canManage
    latest.areas[0]!.scopes[0]!.leadId = "prof"
    api.read.mockResolvedValueOnce(ok(latest))
    fireEvent(window, new Event("focus"))
    expect(await screen.findByRole("button", { name: "测试-甲区 土建 测试-专监" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "测试-甲区 土建 测试-总监" })).toBeNull()
    expect(api.change).not.toHaveBeenCalled()
  })

  it("编辑过程中窗口重新聚焦不覆盖未保存的内容", async () => {
    const { user, api } = await setup()
    await user.click(button("新增区域"))
    const name = within(edit()).getByRole("textbox", { name: "区域名称" })
    await user.type(name, "测试-待保存区域")
    const reads = api.read.mock.calls.length
    fireEvent(window, new Event("focus"))
    expect(api.read).toHaveBeenCalledTimes(reads)
    expect(name).toHaveValue("测试-待保存区域")
  })

  it.each([true, false])("多人协作显示人数，点开可核对全部同名人员，管理权限 %s", async (canManage) => {
    const data = example()
    data.canManage = canManage
    data.areas[0]!.scopes[0]!.assistantIds = ["prof", "one", "two"]
    const { user } = await setup(data)
    const cell = button("测试-甲区 土建 测试-总监 协作 测试-专监、测试-同名（1）、测试-同名（2）")
    expect(cell).toHaveTextContent("测试-总监协作 3 人")
    expect(cell).not.toHaveTextContent("测试-同名")
    await user.click(cell)
    if (canManage) {
      expect(within(edit()).getByText("已选 3 人")).toBeVisible()
      const checks = within(edit()).getAllByRole("checkbox")
      expect(checks).toHaveLength(3)
      for (const check of checks) expect(check).toBeChecked()
      await user.click(screen.getByRole("checkbox", { name: /测试-同名（2）/ }))
      expect(within(edit()).getByText("已选 2 人")).toBeVisible()
    } else {
      expect(button("协作 测试-专监 专业监理工程师")).toBeEnabled()
      expect(button("协作 测试-同名（1） 监理员")).toBeEnabled()
      expect(button("协作 测试-同名（2） 监理员")).toBeEnabled()
      expect(within(edit()).queryByRole("checkbox")).toBeNull()
    }
  })

  it("多人取消只在各自的勾选行标记，恢复后去掉标记并保留该人", async () => {
    const data = example()
    data.areas[0]!.scopes[0]!.assistantIds = ["prof", "one", "two"]
    const { user, api } = await setup(data)
    await user.click(button(/^测试-甲区 土建 /))
    const form = within(edit())
    const checks = form.getAllByRole("checkbox")
    for (const check of checks) await user.click(check)
    expect(form.getByText("已选 0 人")).toBeVisible()
    expect(form.getAllByText("取消协作")).toHaveLength(3)
    expect(form.getByRole("checkbox", { name: "测试-专监 取消协作 专业监理工程师" })).not.toBeChecked()
    expect(form.getByRole("checkbox", { name: "测试-同名（1） 取消协作 监理员" })).not.toBeChecked()
    expect(form.getByRole("checkbox", { name: "测试-同名（2） 取消协作 监理员" })).not.toBeChecked()
    expect(edit()).not.toHaveTextContent("测试-专监、测试-同名（1）")
    await user.click(checks[1]!)
    expect(form.getByRole("checkbox", { name: "测试-同名（1） 监理员" })).toBeChecked()
    expect(form.getAllByText("取消协作")).toHaveLength(2)
    await user.click(button("保存分工"))
    expect(api.change).toHaveBeenCalledExactlyOnceWith("demo-team", "team-1", {
      action: "assign", scopeId: "civil", leadId: "chief", assistantIds: ["one"],
    })
  })

  it("只读区域按项显示适用专业，不拼接为一个长名称", async () => {
    const { user } = await setup({ ...example(), canManage: false })
    await user.click(screen.getByRole("tab", { name: "区域与专业" }))
    const links = screen.getByRole("list", { name: "测试-甲区的适用专业" })
    expect(within(links).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["土建", "机电"])
    expect(screen.queryByRole("button", { name: "编辑区域 测试-甲区" })).toBeNull()
  })

  it("独立新增、搜索和删除专业，删除前核对受影响协作人", async () => {
    const { user, api } = await setup()
    await user.click(screen.getByRole("tab", { name: "区域与专业" }))
    await user.click(button("新增专业"))
    await user.type(screen.getByRole("textbox", { name: "专业名称" }), "测试-幕墙")
    await user.click(button("保存专业"))
    expect(api.change).toHaveBeenCalledExactlyOnceWith("demo-team", "team-1", {
      action: "specialty", name: "测试-幕墙", specialtyId: null, areaIds: [],
    })
    await user.type(screen.getByRole("searchbox", { name: "搜索区域或专业" }), "机电")
    expect(button("编辑区域 测试-甲区")).toBeVisible()
    expect(screen.queryByRole("button", { name: "编辑区域 测试-乙区" })).toBeNull()
    await user.click(button("删除专业 机电"))
    expect(edit()).toHaveTextContent("协作 测试-专监")
    await user.click(button("取消"))
    expect(api.change).toHaveBeenCalledTimes(1)
    await user.click(button("删除专业 机电"))
    await user.click(button("确认删除"))
    expect(api.change).toHaveBeenLastCalledWith("demo-team", "team-1", { action: "removeSpecialty", specialtyId: "two-subject" })
  })

  it("独立区域、专业改名并关联其他区域、新增监理、改岗、移出按任职提交", async () => {
    const { user, api } = await setup()
    await user.click(screen.getByRole("tab", { name: "区域与专业" }))
    await user.click(button("新增区域"))
    await user.type(screen.getByRole("textbox", { name: "区域名称" }), "测试-空")
    await user.click(button("保存区域"))
    expect(api.change).toHaveBeenLastCalledWith("demo-team", "team-1", { action: "area", areaId: null, name: "测试-空", specialties: [] })
    await user.click(button("编辑专业 机电"))
    await user.type(screen.getByRole("textbox", { name: "专业名称" }), "安装")
    await user.click(screen.getByRole("checkbox", { name: "测试-乙区" }))
    await user.click(button("保存专业"))
    expect(api.change).toHaveBeenLastCalledWith("demo-team", "team-1", {
      action: "specialty", specialtyId: "two-subject", name: "机电安装", areaIds: ["a", "b"],
    })
    await user.click(tab())
    await user.click(button("查看成员 测试-总监"))
    expect(screen.queryByRole("button", { name: "移出项目" })).toBeNull()
    await user.click(within(edit()).getByRole("button", { name: /^关闭$/ }))
    await user.click(button("添加监理"))
    expect(button("确认添加")).toBeDisabled()
    await user.type(screen.getByRole("searchbox", { name: "搜索公司人员" }), "候选")
    expect(screen.queryByRole("radio", { name: "测试-其他" })).toBeNull()
    await user.click(screen.getByRole("radio", { name: "测试-候选" }))
    await user.click(screen.getByRole("combobox", { name: "项目岗位" }))
    expect(screen.queryByRole("option", { name: "总监理工程师" })).toBeNull()
    await user.click(await screen.findByRole("option", { name: "监理员" }))
    await user.click(button("确认添加"))
    expect(api.change).toHaveBeenLastCalledWith("demo-team", "team-1", {
      action: "addMember", tenantMemberId: "candidate", position: "inspector",
    })
    await user.click(button("查看成员 测试-专监"))
    await user.click(button("调整岗位"))
    await user.click(screen.getByRole("combobox", { name: "项目岗位" }))
    await user.click(await screen.findByRole("option", { name: "安全监理工程师" }))
    await user.click(button("保存岗位"))
    expect(api.change).toHaveBeenLastCalledWith("demo-team", "team-1", {
      action: "position", memberId: "prof", position: "safety_supervisor",
    })
    await user.click(button("查看成员 测试-专监"))
    await user.click(button("移出项目"))
    expect(edit()).toHaveTextContent("协作 测试-甲区（机电）")
    await user.click(button("确认移出"))
    expect(api.change).toHaveBeenLastCalledWith("demo-team", "team-1", { action: "removeMember", memberId: "prof" })
  })

  it("普通成员可以检索清单，不能编辑区域、专业或任职", async () => {
    const { user, api } = await setup({ ...example(), canManage: false, meId: "one" })
    await user.click(screen.getByRole("tab", { name: "区域与专业" }))
    expect(screen.getByText("测试-甲区", { selector: "strong" })).toBeVisible()
    expect(screen.queryByRole("button", { name: /新增|编辑|删除/ })).toBeNull()
    await user.click(tab())
    expect(screen.queryByRole("button", { name: "添加监理" })).toBeNull()
    await user.click(button("查看成员 测试-专监"))
    expect(screen.queryByRole("button", { name: /调整岗位|移出项目/ })).toBeNull()
    expect(api.change).not.toHaveBeenCalled()
  })

  it("责任分工不重复列总监、人数和已分配进度，成员页保留岗位和人数", async () => {
    const { user } = await setup()
    expect(screen.queryByText("总监")).toBeNull()
    expect(screen.queryByText("在册监理")).toBeNull()
    expect(screen.getByRole("heading", { name: "区域分工" })).toBeVisible()
    expect(screen.queryByText("已分配 2 / 3 项")).toBeNull()
    expect(within(button(/^待分配/)).getByText("1")).toBeVisible()
    await user.click(tab())
    expect(screen.getByRole("heading", { name: "在册监理4 人" })).toBeVisible()
    expect(button("查看成员 测试-总监")).toHaveTextContent("总监理工程师")
  })

  it("我的分工直接列出主责和协作，打开指定范围核对后再更换主责", async () => {
    const data = example()
    data.areas[1]!.scopes[0]!.assistantIds = ["chief"]
    const { user, api } = await setup(data)
    const mine = screen.getByRole("region", { name: "我的分工" })
    expect(within(mine).queryByText("测试-总监")).toBeNull()
    expect(within(mine).getAllByRole("button").map((item) => item.textContent)).toEqual([
      "主责测试-甲区（土建）", "协作测试-乙区（安全）",
    ])
    expect(screen.queryByText(/点击单元格|现场分工不改变/)).toBeNull()
    await user.click(within(mine).getByRole("button", { name: "主责 测试-甲区（土建）" }))
    expect(edit()).toHaveAccessibleName("测试-甲区（土建）")
    const lead = screen.getByRole("combobox", { name: "主责人" })
    expect(lead).toHaveTextContent("测试-总监 总监理工程师")
    expect(within(edit()).queryByText(/仅限本项目|协作\s+无/)).toBeNull()
    await user.click(lead)
    await user.click(await screen.findByRole("option", { name: "测试-专监 专业监理工程师" }))
    expect(within(edit()).getByText("原主责 测试-总监")).toBeVisible()
    expect(lead).toHaveTextContent("测试-专监 专业监理工程师")
    expect(button("确认更换主责")).toBeEnabled()
    await user.click(button("确认更换主责"))
    expect(api.change).toHaveBeenCalledExactlyOnceWith("demo-team", "team-1", {
      action: "assign", scopeId: "civil", leadId: "prof", assistantIds: [],
    })
    await user.click(tab())
    expect(screen.queryByText(/名单和岗位随公司派驻/)).toBeNull()
    expect(screen.getByRole("heading", { name: "在册监理4 人" })).toBeVisible()
    expect(screen.getAllByRole("button", { name: /^查看成员 / })).toHaveLength(4)
  })

  it("分工名称只组合区域和专业，保留区域原名及快照只读状态", async () => {
    const data = example()
    data.areas[0]!.name = "测试-甲区东侧"
    const { user, api } = await setup({ ...data, canManage: false, snapshot: true })
    expect(screen.getByText("结束时快照（只读）")).toBeVisible()
    const mine = screen.getByRole("region", { name: "我的分工" })
    await user.click(within(mine).getByRole("button", { name: "主责 测试-甲区东侧（土建）" }))
    expect(edit()).toHaveAccessibleName("测试-甲区东侧（土建）")
    expect(api.change).not.toHaveBeenCalled()
  })

  it("普通成员从我的协作进入只读详情，待分配清单只展示实际协作人", async () => {
    const { user, api } = await setup({ ...example(), canManage: false, meId: "prof" })
    const pending = screen.getByRole("region", { name: "待分配" })
    expect(within(pending).getByRole("button")).toHaveTextContent("测试-甲区（机电）协作 测试-专监")
    const mine = screen.getByRole("region", { name: "我的分工" })
    await user.click(within(mine).getByRole("button", { name: "协作 测试-甲区（机电）" }))
    expect(edit()).toHaveAccessibleName("测试-甲区（机电）")
    expect(within(edit()).getByText("主责待分配")).toBeVisible()
    expect(button("协作 测试-专监 专业监理工程师")).toBeEnabled()
    expect(screen.queryByRole("combobox", { name: "主责人" })).toBeNull()
    expect(screen.queryByRole("button", { name: "保存分工" })).toBeNull()
    expect(api.change).not.toHaveBeenCalled()
    await user.click(button("关闭"))
    await user.click(button(/^待分配/))
    expect(screen.queryByRole("button", { name: "用人需求" })).toBeNull()
    expect(screen.queryByRole("complementary")).toBeNull()
  })

  it("筛选时收起重复清单，总监可直接安排空缺分工，各筛选下都没有用人需求", async () => {
    const { user, api } = await setup()
    await user.click(button(/^待分配/))
    expect(screen.queryByRole("complementary")).toBeNull()
    expect(button("测试-甲区 机电 待分配 协作 测试-专监")).toBeEnabled()
    expect(screen.queryByRole("button", { name: "用人需求" })).toBeNull()
    await user.click(button("测试-甲区 机电 待分配 协作 测试-专监"))
    expect(edit()).toHaveAccessibleName("测试-甲区（机电）")
    expect(screen.getByRole("combobox", { name: "主责人" })).toHaveTextContent("暂不指定")
    await user.click(button("取消"))
    await user.click(button("与我有关"))
    expect(screen.queryByRole("button", { name: "用人需求" })).toBeNull()
    expect(screen.queryByRole("complementary")).toBeNull()
    expect(button("测试-甲区 土建 测试-总监")).toBeEnabled()
    await user.click(button("全部"))
    expect(screen.getByRole("region", { name: "我的分工" })).toBeVisible()
    expect(screen.getByRole("region", { name: "待分配" })).toBeVisible()
    expect(screen.queryByRole("button", { name: "用人需求" })).toBeNull()
    expect(api.change).not.toHaveBeenCalled()
  })

  it("隐藏空清单和无意义的说明，保留有用的分工状态和按本人筛选", async () => {
    const data = example()
    data.areas[0]!.scopes[1]!.leadId = "one"
    data.areas[1]!.scopes[0]!.needsReview = false
    data.summary.vacantCount = data.summary.reviewCount = 0
    await setup({ ...data, canManage: false, meId: "two" })
    expect(screen.queryByRole("complementary")).toBeNull()
    expect(screen.queryByText(/点击分工|所有责任范围均已指定主责/)).toBeNull()
    expect(screen.queryByText("已分配 3 / 3 项")).toBeNull()
    expect(screen.getByRole("heading", { name: "区域分工" })).toBeVisible()
    expect(within(screen.getByRole("table")).getAllByRole("button")).toHaveLength(3)
    expect(button("与我有关")).toBeEnabled()
  })

  it("空项目可直接查看公司派驻名单，从全项目起步并增加专业", async () => {
    const empty = example()
    empty.areas = []
    empty.summary = { ...empty.summary, requiredCount: 0, vacantCount: 0, reviewCount: 0 }
    const { api, user } = await setup(empty)
    expect(screen.getByText("待设置分工")).toBeVisible()
    expect(screen.queryByRole("button", { name: "用人需求" })).toBeNull()
    await user.click(tab())
    expect(button("查看成员 测试-同名（2）")).toHaveTextContent("待分工")
    await user.click(screen.getByRole("tab", { name: "责任分工" }))
    await user.click(button("新增区域"))
    await user.click(button("使用全项目"))
    await user.click(screen.getByRole("checkbox", { name: "道路" }))
    await user.type(screen.getByRole("textbox", { name: "自定义专业" }), "隧道")
    await user.click(button("添加专业"))
    await user.click(button("保存区域"))
    expect(api.change).toHaveBeenCalledWith("demo-team", "team-1", {
      action: "area", name: "全项目", areaId: null, specialties: ["道路", "隧道"],
    })
  })

  it("只操作启用的专业，筛选本人、待分配、复核，主责和多名协作人不能重复", async () => {
    const { user, api } = await setup()
    expect(screen.getAllByText("不涉及")).toHaveLength(3)
    await user.click(button("与我有关"))
    expect(button("测试-甲区 土建 测试-总监")).toBeEnabled()
    expect(button("测试-甲区 机电 待分配 协作 测试-专监")).toBeDisabled()
    await user.click(button(/^待复核/))
    await user.click(button("测试-乙区 安全 测试-同名（1） 待复核"))
    expect(button("确认复核")).toBeEnabled()
    await user.click(button("取消"))
    await user.click(button(/^待分配/))
    await user.click(button("测试-甲区 机电 待分配 协作 测试-专监"))
    await user.click(screen.getByRole("combobox", { name: "主责人" }))
    await user.click(await screen.findByRole("option", { name: "测试-专监 专业监理工程师" }))
    expect(screen.queryByRole("checkbox", { name: /测试-专监/ })).toBeNull()
    await user.click(screen.getByRole("checkbox", { name: /测试-同名（1）/ }))
    await user.click(screen.getByRole("checkbox", { name: /测试-同名（2）/ }))
    const next = example()
    next.summary.vacantCount = 0
    Object.assign(next.areas[0]!.scopes[1]!, { leadId: "prof", assistantIds: ["one", "two"] })
    api.change.mockResolvedValueOnce(ok(next))
    await user.click(button("保存分工"))
    expect(api.change).toHaveBeenCalledWith("demo-team", "team-1", {
      action: "assign", scopeId: "me", leadId: "prof", assistantIds: ["one", "two"],
    })
    expect(await screen.findByRole("button", { name: "查看全部" })).toBeVisible()
    await user.click(button("查看全部"))
    expect(button("测试-甲区 机电 测试-专监 协作 测试-同名（1）、测试-同名（2）")).toBeVisible()
  })

  it("试选协作人为主责再改选，保留原协作并只提交最终变更", async () => {
    const { user, api } = await setup()
    await user.click(button("测试-甲区 机电 待分配 协作 测试-专监"))
    const selectLead = async (name: string) => {
      await user.click(screen.getByRole("combobox", { name: "主责人" }))
      await user.click(await screen.findByRole("option", { name }))
    }
    await selectLead("测试-专监 专业监理工程师")
    expect(screen.queryByRole("checkbox", { name: /测试-专监/ })).toBeNull()
    expect(within(edit()).getByText("协作转主责")).toBeVisible()
    expect(screen.getByRole("combobox", { name: "主责人" })).toHaveTextContent("测试-专监 专业监理工程师")
    await selectLead("暂不指定")
    expect(within(edit()).queryByText("协作转主责")).toBeNull()
    expect(screen.getByRole("checkbox", { name: /测试-专监/ })).toBeChecked()
    expect(button("保存分工")).toBeDisabled()
    await selectLead("测试-同名（2） 监理员")
    expect(screen.getByRole("checkbox", { name: /测试-专监/ })).toBeChecked()
    expect(within(edit()).queryByText(/取消协作/)).toBeNull()
    await user.click(screen.getByRole("checkbox", { name: /测试-同名（1）/ }))
    expect(screen.getByRole("checkbox", { name: "测试-同名（1） 新增协作 监理员" })).toBeChecked()
    await user.click(screen.getByRole("checkbox", { name: /测试-同名（1）/ }))
    expect(within(edit()).queryByText(/新增协作/)).toBeNull()
    await user.click(button("保存分工"))
    expect(api.change).toHaveBeenCalledExactlyOnceWith("demo-team", "team-1", {
      action: "assign", scopeId: "me", leadId: "two", assistantIds: ["prof"],
    })
  })

  it("按范围和岗位检索，从成员详情指定一项待分配主责，保留其余协作人", async () => {
    const { user, api } = await setup()
    await user.click(tab())
    const search = screen.getByRole("searchbox", { name: "搜索监理成员" })
    await user.type(search, "乙区")
    expect(screen.getAllByRole("button", { name: /^查看成员/ })).toHaveLength(1)
    expect(button("查看成员 测试-同名（1）")).toHaveTextContent("测试-乙区（安全）")
    await user.clear(search)
    await user.type(search, "机电")
    expect(button("查看成员 测试-专监")).toHaveTextContent("测试-甲区（机电）")
    await user.clear(search)
    await user.click(screen.getByRole("combobox", { name: "按正式岗位筛选" }))
    await user.click(await screen.findByRole("option", { name: "监理员" }))
    expect(screen.getAllByRole("button", { name: /^查看成员/ })).toHaveLength(2)
    await user.click(button("查看成员 测试-同名（2）"))
    expect(screen.getByRole("combobox", { name: "选择待分配范围" })).toHaveTextContent("测试-甲区（机电）")
    await user.click(button("安排分工"))
    expect(screen.getByRole("combobox", { name: "主责人" })).toHaveTextContent("测试-同名（2）")
    await user.click(button("保存分工"))
    expect(api.change).toHaveBeenCalledWith("demo-team", "team-1", {
      action: "assign", scopeId: "me", leadId: "two", assistantIds: ["prof"],
    })
  })

  it("取消专业和删除区域均须核对影响，取消确认不结束原分工", async () => {
    const { user, api } = await setup()
    await user.click(button("编辑区域 测试-甲区"))
    await user.click(screen.getByRole("checkbox", { name: "土建" }))
    await user.click(button("保存区域"))
    expect(within(edit()).getByText(/主责 测试-总监/)).toBeVisible()
    expect(button("确认取消范围")).toBeEnabled()
    expect(api.change).not.toHaveBeenCalled()
    await user.click(button("返回编辑"))
    await user.click(button("删除区域"))
    expect(within(edit()).getByText(/以下 2 个范围/)).toBeVisible()
    await user.click(button("确认删除"))
    expect(api.change).toHaveBeenCalledWith("demo-team", "team-1", { action: "retire", areaId: "a" })
  })

  it("只读用户能查人查范围，看不到新增、改派、用人需求等操作", async () => {
    const { user, api } = await setup({ ...example(), canManage: false, meId: null })
    for (const name of ["新增区域", "用人需求", "与我有关", "编辑区域 测试-甲区"]) {
      expect(screen.queryByRole("button", { name })).toBeNull()
    }
    await user.click(button("测试-甲区 机电 待分配 协作 测试-专监"))
    expect(within(edit()).getByText("主责待分配")).toBeVisible()
    expect(screen.queryByRole("combobox", { name: "主责人" })).toBeNull()
    await user.click(button("协作 测试-专监 专业监理工程师"))
    expect(within(edit()).getByText("协作范围（1 项）")).toBeVisible()
    expect(screen.queryByRole("button", { name: "安排分工" })).toBeNull()
    expect(api.change).not.toHaveBeenCalled()
  })

  it("存在空缺时总监可从待分配清单直接补位，成员页只保留添加监理入口", async () => {
    const { user, api } = await setup()
    expect(screen.queryByRole("button", { name: "用人需求" })).toBeNull()
    const pending = screen.getByRole("region", { name: "待分配" })
    await user.click(within(pending).getByRole("button", { name: "测试-甲区（机电）协作　测试-专监" }))
    expect(edit()).toHaveAccessibleName("测试-甲区（机电）")
    await user.click(screen.getByRole("combobox", { name: "主责人" }))
    await user.click(await screen.findByRole("option", { name: "测试-总监 总监理工程师" }))
    await user.click(button("保存分工"))
    expect(api.change).toHaveBeenCalledExactlyOnceWith("demo-team", "team-1", {
      action: "assign", scopeId: "me", leadId: "chief", assistantIds: ["prof"],
    })
    await user.click(tab())
    expect(screen.queryByRole("button", { name: "用人需求" })).toBeNull()
    await user.click(button("添加监理"))
    expect(edit()).toHaveAccessibleName("添加监理")
    expect(screen.getByRole("radio", { name: "测试-候选" })).toBeEnabled()
  })

  it("过期提交停止重试，关闭提示后自动按服务端结果重建候选和权限", async () => {
    const { user, api } = await setup()
    api.change.mockResolvedValueOnce(fail(409, "人员已调动"))
    await user.click(button("测试-乙区 安全 测试-同名（1） 待复核"))
    await user.click(button("确认复核"))
    expect(await screen.findByRole("alert")).toHaveTextContent("人员已调动")
    expect(screen.queryByRole("button", { name: "确认复核" })).toBeNull()
    api.read.mockResolvedValueOnce(ok({ ...example(), meId: null, canManage: false }))
    expect(within(edit()).queryByRole("button", { name: /刷新/ })).toBeNull()
    await user.click(within(edit()).getByRole("button", { name: "知道了" }))
    expect(await screen.findByText("仅查看")).toBeVisible()
    expect(screen.queryByRole("button", { name: "新增区域" })).toBeNull()
    expect(api.change).toHaveBeenCalledTimes(1)
  })

  it("服务器撤销权限后清空旧名单和弹窗，不展示旧项目的延迟响应", async () => {
    const { user, api } = await setup()
    api.change.mockResolvedValueOnce(fail(403, "测试-已失权"))
    await user.click(button("测试-乙区 安全 测试-同名（1） 待复核"))
    await user.click(button("确认复核"))
    expect(await screen.findByRole("alert")).toHaveTextContent("测试-已失权")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByText("测试-总监")).toBeNull()
    api.read.mockResolvedValueOnce(ok({ ...example(), project: { id: "other", name: "测试-其他项目", status: "closing" } }))
    await user.click(button("重新加载"))
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("团队信息不完整，请重新加载"))
    expect(screen.queryByRole("table")).toBeNull()
  })
})
