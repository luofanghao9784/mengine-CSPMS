import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { HazardFormDialog } from "./hazard-form-dialog"
import type {
  HazardCategory,
  HazardDetail,
  HazardPayload,
  HazardUploadedFile,
  HazardsApi,
} from "./types"

const PROJECT_ID = "demo-pid-001"
const CATEGORY_0_ITEM_0 = "开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。"

const CATEGORIES: readonly HazardCategory[] = [
  {
    value: 0,
    name: "基坑工程",
    items: [{ content: CATEGORY_0_ITEM_0, isSuperDanger: false }],
  },
]

function makeDetail(overrides: Partial<HazardDetail> = {}): HazardDetail {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    category: 0,
    categoryName: "基坑工程",
    content: CATEGORY_0_ITEM_0,
    part: "演示-基坑东侧（测试）",
    isSuperDanger: false,
    description: null,
    constructionPlanName: null,
    approvalUnit: null,
    approvalTime: null,
    reviewer: null,
    auditConclusion: null,
    argumentSituation: null,
    reviewStatus: null,
    declarationDate: "2026-03-01",
    isPass: null,
    passingTime: null,
    status: 0,
    attachments: [
      {
        uploadItem: "construction_plan",
        fileId: "22222222-2222-4222-8222-222222222222",
        fileName: "演示-已归档方案（测试）",
        originalName: "演示-已归档方案（测试）.pdf",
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

function uploadedFile(id: string, fileName: string): HazardUploadedFile {
  return {
    id,
    uploadItem: "construction_plan",
    fileName,
    originalName: `${fileName}.pdf`,
    extension: "pdf",
    sizeBytes: 64,
    uploadedAt: "2026-03-01T03:00:00.000Z",
  }
}

interface DialogHarness {
  readonly api: HazardsApi
  readonly uploadAttachment: ReturnType<typeof vi.fn>
  readonly deleteUpload: ReturnType<typeof vi.fn>
  readonly update: ReturnType<typeof vi.fn>
}

function createApi(uploads: readonly HazardUploadedFile[], detail: HazardDetail): DialogHarness {
  const uploadAttachment = vi.fn()
  for (const upload of uploads) {
    uploadAttachment.mockResolvedValueOnce({ ok: true as const, data: upload })
  }
  const deleteUpload = vi.fn(async () => ({ ok: true as const, data: undefined }))
  const update = vi.fn(async (_projectId: string, _hazardId: string, payload: HazardPayload) => ({
    ok: true as const,
    data: { ...detail, ...payload, attachments: detail.attachments },
  }))
  return {
    api: {
      listTypes: vi.fn(async () => ({ ok: true as const, data: { categories: CATEGORIES } })),
      list: vi.fn(async () => ({ ok: true as const, data: { items: [], total: 0, page: 1, pageSize: 10 } })),
      detail: vi.fn(async () => ({ ok: true as const, data: detail })),
      create: vi.fn(async (_projectId: string, payload: HazardPayload) => ({
        ok: true as const,
        data: { ...detail, ...payload, attachments: detail.attachments },
      })),
      update,
      updateStatus: vi.fn(async () => ({ ok: true as const, data: detail })),
      uploadAttachment,
      deleteUpload,
    },
    uploadAttachment,
    deleteUpload,
    update,
  }
}

function file(name: string): File {
  return new File(["%PDF-1.4 演示内容（测试）"], name, { type: "application/pdf" })
}

describe("F-52 危大表单未保存附件清理", () => {
  it("点取消时删除本次上传但未保存的文件", async () => {
    const user = userEvent.setup()
    const upload = uploadedFile("33333333-3333-4333-8333-333333333333", "演示-取消上传（测试）")
    const harness = createApi([upload], makeDetail())

    render(
      <HazardFormDialog
        open
        onOpenChange={() => undefined}
        projectId={PROJECT_ID}
        mode="create"
        categories={CATEGORIES}
        api={harness.api}
        onSaved={() => undefined}
      />,
    )

    await user.upload(
      screen.getByLabelText(/专项施工方案上传/),
      file("演示-取消上传（测试）.pdf"),
    )
    expect(await screen.findByText("演示-取消上传（测试）.pdf")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "取消" }))
    await user.click(await screen.findByRole("button", { name: "放弃修改" }))

    await waitFor(() => {
      expect(harness.deleteUpload).toHaveBeenCalledTimes(1)
    })
    expect(harness.deleteUpload).toHaveBeenCalledWith(PROJECT_ID, upload.id)
  })

  it("表单不显示右上角关闭按钮，按 Esc 并放弃修改后同样清理本次未保存附件", async () => {
    const user = userEvent.setup()
    const upload = uploadedFile("55555555-5555-4555-8555-555555555555", "演示-关闭上传（测试）")
    const harness = createApi([upload], makeDetail())

    render(
      <HazardFormDialog
        open
        onOpenChange={() => undefined}
        projectId={PROJECT_ID}
        mode="create"
        categories={CATEGORIES}
        api={harness.api}
        onSaved={() => undefined}
      />,
    )

    await user.upload(
      screen.getByLabelText(/专项施工方案上传/),
      file("演示-关闭上传（测试）.pdf"),
    )
    expect(await screen.findByText("演示-关闭上传（测试）.pdf")).toBeInTheDocument()

    const dialog = screen.getByRole("dialog", { name: "新增危大工程" })
    expect(within(dialog).queryByRole("button", { name: "关闭面板" })).not.toBeInTheDocument()
    await user.keyboard("{Escape}")
    await user.click(await screen.findByRole("button", { name: "放弃修改" }))

    await waitFor(() => {
      expect(harness.deleteUpload).toHaveBeenCalledTimes(1)
    })
    expect(harness.deleteUpload).toHaveBeenCalledWith(PROJECT_ID, upload.id)
  })

  it("同一上传项重新上传时立即删除被替换的本次上传文件，关闭时只删最新一个", async () => {
    const user = userEvent.setup()
    const first = uploadedFile("33333333-3333-4333-8333-333333333333", "演示-替换前（测试）")
    const second = uploadedFile("44444444-4444-4444-8444-444444444444", "演示-替换后（测试）")
    const harness = createApi([first, second], makeDetail())

    render(
      <HazardFormDialog
        open
        onOpenChange={() => undefined}
        projectId={PROJECT_ID}
        mode="create"
        categories={CATEGORIES}
        api={harness.api}
        onSaved={() => undefined}
      />,
    )

    const input = screen.getByLabelText(/专项施工方案上传/)
    await user.upload(input, file("演示-替换前（测试）.pdf"))
    expect(await screen.findByText("演示-替换前（测试）.pdf")).toBeInTheDocument()
    await user.upload(input, file("演示-替换后（测试）.pdf"))
    expect(await screen.findByText("演示-替换后（测试）.pdf")).toBeInTheDocument()

    await waitFor(() => {
      expect(harness.deleteUpload).toHaveBeenCalledWith(PROJECT_ID, first.id)
    })

    await user.click(screen.getByRole("button", { name: "取消" }))
    await user.click(await screen.findByRole("button", { name: "放弃修改" }))

    await waitFor(() => {
      expect(harness.deleteUpload).toHaveBeenCalledTimes(2)
    })
    expect(harness.deleteUpload.mock.calls).toEqual([
      [PROJECT_ID, first.id],
      [PROJECT_ID, second.id],
    ])
  })

  it("替换上传失败时保留旧附件，不提前删除暂存文件", async () => {
    const user = userEvent.setup()
    const first = uploadedFile("33333333-3333-4333-8333-333333333333", "演示-保留前（测试）")
    const harness = createApi([first], makeDetail())
    harness.uploadAttachment.mockResolvedValueOnce({
      ok: false,
      error: { message: "演示-上传失败（测试）" },
    })

    render(
      <HazardFormDialog
        open
        onOpenChange={() => undefined}
        projectId={PROJECT_ID}
        mode="create"
        categories={CATEGORIES}
        api={harness.api}
        onSaved={() => undefined}
      />,
    )

    const input = screen.getByLabelText(/专项施工方案上传/)
    await user.upload(input, file("演示-保留前（测试）.pdf"))
    expect(await screen.findByText("演示-保留前（测试）.pdf")).toBeInTheDocument()
    await user.upload(input, file("演示-上传失败（测试）.pdf"))

    expect(await screen.findByText("演示-上传失败（测试）")).toBeInTheDocument()
    expect(harness.deleteUpload).not.toHaveBeenCalled()
    expect(screen.getByText("演示-保留前（测试）.pdf")).toBeInTheDocument()
  })

  it("保存成功后不调用删除接口，新上传文件随记录转正", async () => {
    const user = userEvent.setup()
    const upload = uploadedFile("33333333-3333-4333-8333-333333333333", "演示-保存上传（测试）")
    const detail = makeDetail()
    const harness = createApi([upload], detail)

    render(
      <HazardFormDialog
        open
        onOpenChange={() => undefined}
        projectId={PROJECT_ID}
        mode="edit"
        categories={CATEGORIES}
        detail={detail}
        api={harness.api}
        onSaved={() => undefined}
      />,
    )

    await user.upload(
      screen.getByLabelText(/专项施工方案上传/),
      file("演示-保存上传（测试）.pdf"),
    )
    expect(await screen.findByText("演示-保存上传（测试）.pdf")).toBeInTheDocument()

    await user.click(within(screen.getByRole("dialog", { name: "修改危大工程" })).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(1)
    })
    expect(harness.update.mock.calls[0]?.[2]).toMatchObject({
      attachments: [{ uploadItem: "construction_plan", documentFileId: upload.id }],
    })
    expect(harness.deleteUpload).not.toHaveBeenCalled()
  })

  it("删除接口失败只写 console.warn，不阻塞关闭弹窗、不弹错误", async () => {
    const user = userEvent.setup()
    const upload = uploadedFile("33333333-3333-4333-8333-333333333333", "演示-失败上传（测试）")
    const harness = createApi([upload], makeDetail())
    harness.deleteUpload.mockResolvedValueOnce({ ok: false, error: { message: "资料文件不存在" } })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)

    try {
      render(
        <HazardFormDialog
          open
          onOpenChange={() => undefined}
          projectId={PROJECT_ID}
          mode="create"
          categories={CATEGORIES}
          api={harness.api}
          onSaved={() => undefined}
        />,
      )

      await user.upload(
        screen.getByLabelText(/专项施工方案上传/),
        file("演示-失败上传（测试）.pdf"),
      )
      expect(await screen.findByText("演示-失败上传（测试）.pdf")).toBeInTheDocument()

      await user.click(screen.getByRole("button", { name: "取消" }))
      await user.click(await screen.findByRole("button", { name: "放弃修改" }))

      await waitFor(() => {
        expect(warn).toHaveBeenCalledWith("危大附件暂存清理失败", "资料文件不存在")
      })
      expect(screen.queryByText("资料文件不存在")).not.toBeInTheDocument()
    } finally {
      warn.mockRestore()
    }
  })
})