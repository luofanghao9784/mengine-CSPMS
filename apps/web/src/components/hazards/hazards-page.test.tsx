import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { HazardsPage } from "./hazards-page"
import type {
  HazardCategory,
  HazardDetail,
  HazardListParams,
  HazardPayload,
  HazardStatus,
  HazardSummary,
  HazardsApi,
} from "./types"

const PROJECT_ID = "demo-pid-001"
const VIEW_ONLY = new Set(["project.hazard.view"])
const MANAGE = new Set(["project.hazard.view", "project.hazard.manage"])

const CATEGORY_0_ITEM_0 = "开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。"
const CATEGORY_0_ITEM_2 =
  "开挖深度超过 5m(含 5m)的基坑(槽)的土方开挖、支护、降水工程，或超过 3m(含3m)但现场地质情况和周围环境较复杂的土质基坑、极破碎的软岩基坑以及极软岩基坑。"
const CATEGORY_1_ITEM_0 = "各类工具式模板工程:包括滑模、爬模、飞模、挂篮、隧道模等工程"

const CATEGORIES: readonly HazardCategory[] = [
  {
    value: 0,
    name: "基坑工程",
    items: [
      { content: CATEGORY_0_ITEM_0, isSuperDanger: false },
      { content: CATEGORY_0_ITEM_2, isSuperDanger: true },
    ],
  },
  {
    value: 1,
    name: "模板工程",
    items: [{ content: CATEGORY_1_ITEM_0, isSuperDanger: false }],
  },
]

function makeSummary(overrides: Partial<HazardSummary> = {}): HazardSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    index: 1,
    category: 0,
    categoryName: "基坑工程",
    content: CATEGORY_0_ITEM_0,
    part: "演示-基坑东侧（测试）",
    declarationDate: "2026-03-01",
    isSuperDanger: false,
    status: 0,
    ...overrides,
  }
}

function makeDetail(overrides: Partial<HazardDetail> = {}): HazardDetail {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    category: 0,
    categoryName: "基坑工程",
    content: CATEGORY_0_ITEM_0,
    part: "演示-基坑东侧（测试）",
    isSuperDanger: false,
    description: "演示-规模描述（测试）",
    constructionPlanName: "演示-专项方案（测试）",
    approvalUnit: "演示-报审单位（测试）",
    approvalTime: "2026-03-02",
    reviewer: "测试-审核人（演示）",
    auditConclusion: "演示-审核结论（测试）",
    argumentSituation: "演示-论证情况（测试）",
    reviewStatus: "已签字审核（测试）",
    declarationDate: "2026-03-01",
    isPass: true,
    passingTime: "2026-03-03",
    status: 0,
    attachments: [
      {
        uploadItem: "construction_plan",
        fileId: "22222222-2222-4222-8222-222222222222",
        fileName: "演示-专项方案（测试）",
        originalName: "演示-专项方案（测试）.pdf",
        extension: "pdf",
        sizeBytes: 128,
        uploadedAt: "2026-03-01T02:00:00.000Z",
      },
    ],
    createdAt: "2026-03-01T02:00:00.000Z",
    updatedAt: "2026-03-01T02:00:00.000Z",
    ...overrides,
  }
}

interface ApiHarness {
  readonly api: HazardsApi
  readonly listTypes: ReturnType<typeof vi.fn>
  readonly list: ReturnType<typeof vi.fn>
  readonly detail: ReturnType<typeof vi.fn>
  readonly create: ReturnType<typeof vi.fn>
  readonly update: ReturnType<typeof vi.fn>
  readonly updateStatus: ReturnType<typeof vi.fn>
  readonly uploadAttachment: ReturnType<typeof vi.fn>
  readonly deleteUpload: ReturnType<typeof vi.fn>
}

function createApi(items: HazardSummary[] = [makeSummary()], detail = makeDetail()): ApiHarness {
  const listTypes = vi.fn(async () => ({ ok: true as const, data: { categories: CATEGORIES } }))
  const list = vi.fn(async (params: HazardListParams) => {
    const filtered =
      params.category === undefined
        ? items
        : items.filter((item) => item.category === params.category)
    return {
      ok: true as const,
      data: {
        items: filtered,
        total: filtered.length,
        page: params.page,
        pageSize: params.pageSize,
      },
    }
  })
  const detailFn = vi.fn(async () => ({ ok: true as const, data: detail }))
  const create = vi.fn(async (_projectId: string, payload: HazardPayload) => ({
    ok: true as const,
    data: { ...detail, ...payload, attachments: detail.attachments },
  }))
  const update = vi.fn(async (_projectId: string, _hazardId: string, payload: HazardPayload) => ({
    ok: true as const,
    data: { ...detail, ...payload, attachments: detail.attachments },
  }))
  const updateStatus = vi.fn(async (_projectId: string, _hazardId: string, status: HazardStatus) => ({
    ok: true as const,
    data: { ...detail, status },
  }))
  const uploadAttachment = vi.fn(async () => ({
    ok: true as const,
    data: {
      id: "33333333-3333-4333-8333-333333333333",
      uploadItem: "construction_plan",
      fileName: "演示-新上传（测试）",
      originalName: "演示-新上传（测试）.pdf",
      extension: "pdf",
      sizeBytes: 64,
      uploadedAt: "2026-03-01T03:00:00.000Z",
    },
  }))
  const deleteUpload = vi.fn(async () => ({ ok: true as const, data: undefined }))
  return {
    api: {
      listTypes,
      list,
      detail: detailFn,
      create,
      update,
      updateStatus,
      uploadAttachment,
      deleteUpload,
    },
    listTypes,
    list,
    detail: detailFn,
    create,
    update,
    updateStatus,
    uploadAttachment,
    deleteUpload,
  }
}

describe("F-50 危大管理页", () => {
  it("只读角色能看到列表与 0 值，看不到添加/编辑，也不能切换状态", async () => {
    const harness = createApi()
    render(<HazardsPage projectId={PROJECT_ID} permissions={VIEW_ONLY} api={harness.api} />)

    expect(await screen.findByRole("heading", { level: 2, name: "危大管理" })).toBeInTheDocument()
    const summary = await screen.findByText(CATEGORY_0_ITEM_0)
    const row = summary.closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText("1")).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText("演示-基坑东侧（测试）")).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText("2026-03-01")).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText("否")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "状态 1" })).toHaveTextContent("未进行")
    expect(screen.getByRole("combobox", { name: "状态 1" })).toBeDisabled()

    expect(screen.queryByRole("button", { name: "新增危大工程" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument()
  })

  it("管理角色可以添加记录：类别联动条目，条目默认超危大标记可选，保存提交完整字段", async () => {
    const user = userEvent.setup()
    const harness = createApi([])
    render(<HazardsPage projectId={PROJECT_ID} permissions={MANAGE} api={harness.api} />)

    await user.click(await screen.findByRole("button", { name: "新增危大工程" }))
    const dialog = await screen.findByRole("dialog", { name: "新增危大工程" })

    await user.click(within(dialog).getByRole("combobox", { name: /危大工程名称/ }))
    await user.click(await screen.findByRole("option", { name: "基坑工程" }))
    await user.click(within(dialog).getByRole("combobox", { name: /危大工程内容/ }))
    await user.click(await screen.findByRole("option", { name: CATEGORY_0_ITEM_2 }))

    expect(within(dialog).getByRole("switch", { name: "是否超危大工程" })).toHaveAttribute(
      "aria-checked",
      "true",
    )

    fireEvent.change(within(dialog).getByLabelText(/危大工程部位/), {
      target: { value: "演示-基坑南侧（测试）" },
    })
    fireEvent.change(within(dialog).getByLabelText(/申报日期/), {
      target: { value: "2026-03-05" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => expect(harness.create).toHaveBeenCalledTimes(1))
    expect(harness.create.mock.calls[0]?.[0]).toBe(PROJECT_ID)
    expect(harness.create.mock.calls[0]?.[1]).toMatchObject({
      category: 0,
      content: CATEGORY_0_ITEM_2,
      isSuperDanger: true,
      part: "演示-基坑南侧（测试）",
      declarationDate: "2026-03-05",
      status: 0,
      isPass: null,
      attachments: [],
    })
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "新增危大工程" })).not.toBeInTheDocument()
    })
  })

  it("管理角色可以编辑：回填详情与附件，保存后用 PUT 更新同一条记录", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    render(<HazardsPage projectId={PROJECT_ID} permissions={MANAGE} api={harness.api} />)

    await screen.findByRole("button", { name: "更多操作" })
    await user.click(openActions().getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: "修改危大工程" })
    expect(within(dialog).getByText("演示-专项方案（测试）.pdf")).toBeInTheDocument()
    expect(within(dialog).getByText(/业主审核上传/)).toBeInTheDocument()
    for (const label of ["业主审核上传", "施工单位两级交底记录", "危大工程结论"]) {
      expect(within(dialog).getByLabelText(label)).toBeEnabled()
    }

    fireEvent.change(within(dialog).getByLabelText(/危大工程部位/), {
      target: { value: "演示-基坑北侧（测试）" },
    })
    await user.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => expect(harness.update).toHaveBeenCalledTimes(1))
    expect(harness.update.mock.calls[0]?.[1]).toBe(makeDetail().id)
    expect(harness.update.mock.calls[0]?.[2]).toMatchObject({
      category: 0,
      part: "演示-基坑北侧（测试）",
      declarationDate: "2026-03-01",
      isPass: true,
      attachments: [
        {
          uploadItem: "construction_plan",
          documentFileId: "22222222-2222-4222-8222-222222222222",
        },
      ],
    })
  })

  it("筛选类型后按类别查询并回到第一页，重置后不带类别", async () => {
    const user = userEvent.setup()
    const harness = createApi([makeSummary(), makeSummary({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", index: 2, category: 1, content: CATEGORY_1_ITEM_0 })])
    render(<HazardsPage projectId={PROJECT_ID} permissions={VIEW_ONLY} api={harness.api} />)

    await screen.findByText(CATEGORY_0_ITEM_0)
    await user.click(screen.getByRole("combobox", { name: "筛选类型：" }))
    await user.click(await screen.findByRole("option", { name: "模板工程" }))
    await user.click(screen.getByRole("button", { name: "查询" }))

    await waitFor(() => {
      expect(harness.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: PROJECT_ID, category: 1, page: 1 }),
      )
    })
    expect(await screen.findByText(CATEGORY_1_ITEM_0)).toBeInTheDocument()
    expect(screen.queryByText(CATEGORY_0_ITEM_0)).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "重置" }))
    await waitFor(() => {
      const last = harness.list.mock.calls.at(-1)?.[0] as HazardListParams | undefined
      expect(last?.category).toBeUndefined()
      expect(last?.page).toBe(1)
    })
  })

  it("管理角色在状态列直接切换为已完成", async () => {
    const user = userEvent.setup()
    const harness = createApi()
    render(<HazardsPage projectId={PROJECT_ID} permissions={MANAGE} api={harness.api} />)

    await screen.findByText(CATEGORY_0_ITEM_0)
    await user.click(screen.getByRole("combobox", { name: "状态 1" }))
    await user.click(await screen.findByRole("option", { name: "已完成" }))

    await waitFor(() => {
      expect(harness.updateStatus).toHaveBeenCalledWith(PROJECT_ID, makeSummary().id, 2)
    })
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "状态 1" })).toHaveTextContent("已完成")
    })
  })
})