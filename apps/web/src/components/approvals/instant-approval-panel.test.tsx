import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { InstantApprovalPanel } from "./instant-approval-panel"
import type { InstantApprovalItem, InstantApprovalsApi } from "./types"

const PROJECT_ID = "demo-pid-001"

function makeItem(overrides: Partial<InstantApprovalItem> = {}): InstantApprovalItem {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    kind: "notice",
    projectName: "演示项目-甲（测试）",
    reason: "演示通知事由（测试）",
    recipient: "演示施工单位（测试）",
    content: "演示通知内容（测试）",
    createdAt: "2026-03-06T02:00:00.000Z",
    ...overrides,
  }
}

interface Harness {
  readonly api: InstantApprovalsApi
  readonly listInstant: ReturnType<typeof vi.fn>
  readonly decideInstant: ReturnType<typeof vi.fn>
}

function createApi(items: InstantApprovalItem[]): Harness {
  const listInstant = vi.fn().mockResolvedValue({
    ok: true,
    data: { items, total: items.length },
  })
  const decideInstant = vi.fn(async (_projectId: string, id: string) => ({
    ok: true as const,
    data: { id, decision: "approved" as const, eventId: "22222222-2222-4222-8222-222222222222" },
  }))
  return {
    api: {
      listInstant: listInstant as unknown as InstantApprovalsApi["listInstant"],
      decideInstant: decideInstant as unknown as InstantApprovalsApi["decideInstant"],
    },
    listInstant,
    decideInstant,
  }
}

describe("F-59 通知单-即时审批", () => {
  it("一次显示一条：项目名、表单类型、事由、发文对象与内容；下一条循环", async () => {
    const user = userEvent.setup()
    const first = makeItem()
    const second = makeItem({
      id: "33333333-3333-4333-8333-333333333333",
      kind: "contact_form",
      reason: "演示联系事由（测试）",
      recipient: null,
      content: null,
    })
    const harness = createApi([first, second])
    render(<InstantApprovalPanel projectId={PROJECT_ID} canDecide api={harness.api} />)

    const card = await screen.findByRole("article", { name: "即时审批单据" })
    expect(within(card).getByText("演示项目-甲（测试）", { selector: "span" })).toBeInTheDocument()
    expect(within(card).getByText("通知单")).toBeInTheDocument()
    expect(within(card).getByText("项目名称:演示项目-甲（测试）")).toBeInTheDocument()
    expect(within(card).getByText(/项目事由:演示通知事由（测试）/u)).toBeInTheDocument()
    expect(within(card).getByText(/发文对象:演示施工单位（测试）/u)).toBeInTheDocument()
    expect(within(card).getByText("演示通知内容（测试）")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "下一条" }))
    expect(within(card).getByText("联系单")).toBeInTheDocument()
    expect(within(card).getByText(/项目事由:演示联系事由（测试）/u)).toBeInTheDocument()
    expect(within(card).getByText(/发文对象:—/u)).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "下一条" }))
    expect(within(card).getByText("通知单")).toBeInTheDocument()
  })

  it("通过后移除当前单据并显示下一条；全部处理完显示空状态", async () => {
    const user = userEvent.setup()
    const item = makeItem()
    const harness = createApi([item])
    render(<InstantApprovalPanel projectId={PROJECT_ID} canDecide api={harness.api} />)

    await screen.findByRole("article", { name: "即时审批单据" })
    await user.click(screen.getByRole("button", { name: "通过并查看下一条" }))
    await waitFor(() => {
      expect(harness.decideInstant).toHaveBeenCalledWith(PROJECT_ID, item.id, "approved")
    })
    expect(await screen.findByText("暂无待即时审批的通知单")).toBeInTheDocument()
    expect(screen.getByText(/已通过并生成事件提醒：通知单/u)).toBeInTheDocument()
  })

  it("不通过时提示未生成事件；无决策权限只显示下一条", async () => {
    const user = userEvent.setup()
    const harness = createApi([makeItem()])
    const first = render(<InstantApprovalPanel projectId={PROJECT_ID} canDecide api={harness.api} />)

    await screen.findByRole("article", { name: "即时审批单据" })
    await user.click(screen.getByRole("button", { name: "不通过并查看下一条" }))
    await waitFor(() => {
      expect(harness.decideInstant).toHaveBeenCalledWith(
        PROJECT_ID,
        "11111111-1111-4111-8111-111111111111",
        "rejected",
      )
    })
    expect(await screen.findByText(/已不通过，单据未生成事件提醒/u)).toBeInTheDocument()

    first.unmount()
    render(<InstantApprovalPanel projectId={PROJECT_ID} canDecide={false} api={createApi([makeItem()]).api} />)
    await screen.findByRole("article", { name: "即时审批单据" })
    expect(screen.getByRole("button", { name: "下一条" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "通过并查看下一条" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "不通过并查看下一条" })).not.toBeInTheDocument()
  })

  it("没有待审批单据时显示空状态", async () => {
    const harness = createApi([])
    render(<InstantApprovalPanel projectId={PROJECT_ID} canDecide api={harness.api} />)
    expect(await screen.findByText("暂无待即时审批的通知单")).toBeInTheDocument()
  })

  it("接口失败时显示错误并允许重试", async () => {
    const user = userEvent.setup()
    const listInstant = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { message: "加载失败（测试）" } })
      .mockResolvedValueOnce({ ok: true, data: { items: [makeItem()], total: 1 } })
    const api = {
      listInstant,
      decideInstant: vi.fn(),
    } as unknown as InstantApprovalsApi
    render(<InstantApprovalPanel projectId={PROJECT_ID} canDecide api={api} />)

    expect(await screen.findByRole("alert")).toHaveTextContent("加载失败（测试）")
    await user.click(screen.getByRole("button", { name: "重试" }))
    expect(await screen.findByRole("article", { name: "即时审批单据" })).toBeInTheDocument()
  })
})