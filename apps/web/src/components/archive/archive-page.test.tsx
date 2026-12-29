import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ArchivePage, formatArchiveDateTime } from "./archive-page"
import { archiveDisplayName, createArchiveApi } from "./archive-api"
import { validateArchiveFile } from "./archive-upload-dialog"
import type {
  ArchiveApi,
  ArchiveFileItem,
  ArchiveFolderList,
  ArchiveFilesList,
} from "./types"

it("旧版归档文件名用北京时间替代机器时间戳，保留业务自定义文件名", () => {
  expect(archiveDisplayName("测试台账_1704067200000")).toBe("测试台账_2024-01-01 08时00分00秒")
  expect(archiveDisplayName("测试台账_全部期间_1704067200000.xlsx")).toBe("测试台账_全部期间_2024-01-01 08时00分00秒.xlsx")
  expect(archiveDisplayName("监理通知单_202412310956_1234abcd.docx")).toBe("监理通知单_2024-12-31 09时56分.docx")
  expect(archiveDisplayName("测试合同_1704067200000.xlsx")).toBe("测试合同_1704067200000.xlsx")
})

const FULL_PERMISSIONS = new Set(["project.archive.view", "project.archive.upload"])
const READONLY_PERMISSIONS = new Set(["project.archive.view"])

const FOLDERS: ArchiveFolderList = {
  folders: [
    {
      code: "f1",
      name: "项目信息",
      count: 1,
      children: [{ code: "f8", name: "鸟瞰图或总平面图等", count: 1 }],
    },
    { code: "f2", name: "编制类", count: 0 },
    {
      code: "f6",
      name: "台账类",
      count: 2,
      children: [{ code: "f255", name: "周检、专项、外部检查台账", count: 2 }],
    },
  ],
}

function makeFile(overrides: Partial<ArchiveFileItem> = {}): ArchiveFileItem {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    folderCode: "f8",
    fileName: "演示-监理通知（测试）",
    originalName: "演示-监理通知（测试）.pdf",
    extension: "pdf",
    mimeType: "application/pdf",
    sizeBytes: 32,
    publication: "public",
    keywords: ["演示"],
    uploadedByUserId: "u-plain",
    uploadedByName: "测试-专监（演示）",
    uploadedAt: "2026-03-01T02:00:00.000Z",
    downloadCount: 0,
    canDelete: true,
    ...overrides,
  }
}

interface ApiHarness {
  readonly api: ArchiveApi
  readonly listFolders: ReturnType<typeof vi.fn>
  readonly listFiles: ReturnType<typeof vi.fn>
  readonly upload: ReturnType<typeof vi.fn>
  readonly download: ReturnType<typeof vi.fn>
  readonly preview: ReturnType<typeof vi.fn>
  readonly batchDownload: ReturnType<typeof vi.fn>
  readonly remove: ReturnType<typeof vi.fn>
}

function createApi(files: ArchiveFileItem[] = [makeFile()]): ApiHarness {
  const listFolders = vi.fn().mockResolvedValue({ ok: true, data: FOLDERS })
  const listFiles = vi.fn().mockImplementation(async (params: { folder: string }) => {
    const filtered = files.filter(
      (file) =>
        file.folderCode === params.folder ||
        (params.folder === "f1" && file.folderCode === "f8") ||
        (params.folder === "f6" && file.folderCode === "f255"),
    )
    return {
      ok: true,
      data: { items: filtered, total: filtered.length, page: 1, pageSize: 10 } satisfies ArchiveFilesList,
    }
  })
  const upload = vi.fn().mockResolvedValue({ ok: true, data: makeFile({ id: "99999999-2222-4333-8444-555555555555" }) })
  const download = vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) })
  const preview = vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) })
  const batchDownload = vi.fn().mockResolvedValue({
    ok: true,
    blob: new Blob(["演示-zip"]),
    fileName: "资料归档-202611301200.zip",
  })
  const remove = vi.fn().mockResolvedValue({ ok: true, data: null })
  return {
    api: { listFolders, listFiles, upload, download, preview, batchDownload, remove },
    listFolders,
    listFiles,
    upload,
    download,
    preview,
    batchDownload,
    remove,
  }
}

async function renderPage(
  permissions: ReadonlySet<string> = FULL_PERMISSIONS,
  harness: ApiHarness = createApi(),
) {
  render(<ArchivePage projectId="demo-pid-001" permissions={permissions} api={harness.api} />)
  return harness
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("ArchivePage 资料归档页", () => {
  it("有审批权限的用户可正常上传和预览资料，无需管理预览缓存", async () => {
    await renderPage(new Set([...FULL_PERMISSIONS, "project.approval.decide"]))
    await screen.findByText("演示-监理通知（测试）.pdf")
    expect(screen.queryByRole("button", { name: "预览管理" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "上传资料" })).toBeEnabled()
    expect(openActions().getByRole("button", { name: "预览 演示-监理通知（测试）" })).toBeEnabled()
  })

  it("正向：目录树与计数、列表各列、下载量 0 显示 0、本人文件有删除；上传按钮按权限显示", async () => {
    const harness = await renderPage()

    expect(screen.getByRole("heading", { level: 2, name: "资料归档" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "上传资料" })).toBeInTheDocument()
    expect(screen.getByRole("complementary", { name: "资料目录" })).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^项目信息/ })).toBeInTheDocument()
    })
    expect(screen.getByRole("button", { name: /^项目信息/ })).toHaveTextContent("1")
    expect(screen.getByRole("button", { name: /^台账类/ })).toHaveTextContent("2")
    expect(screen.queryByRole("button", { name: /^周检、专项、外部检查台账/ })).not.toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByText("演示-监理通知（测试）.pdf")).toBeInTheDocument()
    })
    const row = screen.getByText("演示-监理通知（测试）.pdf").closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const cells = within(row as HTMLElement)
    expect(cells.queryByText("11111111")).not.toBeInTheDocument()
    expect(cells.getByText("测试-专监（演示）")).toBeInTheDocument()
    expect(cells.getByText("2026-03-01 10:00:00")).toBeInTheDocument()
    expect(cells.getByText("0")).toBeInTheDocument()
    expect(cells.getByText("公开")).toBeInTheDocument()
    const actions = openActions(cells)
    expect(actions.getByRole("button", { name: "下载 演示-监理通知（测试）" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "预览 演示-监理通知（测试）" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "删除 演示-监理通知（测试）" })).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "展开目录 台账类" }))
    expect(screen.getByRole("button", { name: /^周检、专项、外部检查台账/ })).toHaveTextContent("2")
    await user.click(screen.getByRole("button", { name: /^台账类/ }))
    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ folder: "f6", page: 1 }),
      )
    })
  })

  it("反向：没有上传权限时不显示上传按钮，也不能删除；canDelete=false 的文件没有删除按钮", async () => {
    const second = makeFile({ id: "22222222-2222-4333-8444-555555555555", fileName: "演示-他人文件（测试）", canDelete: false })
    const harness = await renderPage(READONLY_PERMISSIONS, createApi([makeFile(), second]))

    await waitFor(() => {
      expect(screen.getByText("演示-监理通知（测试）.pdf")).toBeInTheDocument()
    })
    expect(screen.queryByRole("button", { name: "上传资料" })).not.toBeInTheDocument()
    const row = screen.getByText("演示-监理通知（测试）.pdf").closest<HTMLElement>('[role="row"]')!
    expect(openActions(within(row)).queryByRole("button", { name: "删除 演示-监理通知（测试）" })).not.toBeInTheDocument()
    expect(harness.listFiles).toHaveBeenCalled()
  })

  it("查询时间与重置会带上起止日期并回到第 1 页", async () => {
    const harness = await renderPage()
    await waitFor(() => {
      expect(screen.getByText("演示-监理通知（测试）.pdf")).toBeInTheDocument()
    })

    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-03-01" } })
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-03-02" } })
    fireEvent.click(screen.getByRole("button", { name: "查询" }))

    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: "2026-03-01", to: "2026-03-02", page: 1 }),
      )
    })

    fireEvent.click(screen.getByRole("button", { name: "重置" }))
    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: "", to: "", page: 1 }),
      )
    })
  })

  it("下载与预览走带鉴权的接口适配器，不把令牌放进 URL", async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers({ "X-Preview-Size": "816x1056" }),
          blob: async () => new Blob(["演示-文件内容（测试）"]),
        }) as Response,
    )
    const api = createArchiveApi({
      fetchImpl,
      tokenProvider: () => "test-fake-token-f44",
      request: async <T,>() => ({ ok: true, data: {} as T }),
    })

    const result = await api.download("pid-1", "file-1")
    expect(result.ok).toBe(true)
    const preview = await api.preview("pid-1", "file-1")
    expect(preview.ok).toBe(true)
    expect(preview.ok && preview.pageSize).toEqual({ width: 816, height: 1056 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const firstCall = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const secondCall = fetchImpl.mock.calls[1] as unknown as [string, RequestInit]
    expect(firstCall[0]).not.toContain("test-fake-token-f44")
    expect(firstCall[0]).toContain("/projects/pid-1/archive/files/file-1/download")
    expect(new Headers(firstCall[1].headers).get("authorization")).toBe("Bearer test-fake-token-f44")
    expect(secondCall[0]).toContain("/projects/pid-1/archive/files/file-1/preview")
  })

  it("上传弹窗：手动上传字段、客户端校验、关键字、特定公开和智能上传入口可用；提交用 FormData", async () => {
    const harness = await renderPage()
    const user = userEvent.setup()
    await waitFor(() => {
      expect(screen.getByText("演示-监理通知（测试）.pdf")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "上传资料" }))

    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "手动上传" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "智能上传" })).toBeInTheDocument()
    expect(screen.getByLabelText("文件名称")).toHaveValue("")
    expect(screen.getByText(/上传时间由系统记录/)).toBeInTheDocument()

    await user.click(screen.getByRole("combobox", { name: "公开方式" }))
    const specificOption = await screen.findByRole("option", { name: "特定" })
    expect(specificOption).not.toHaveAttribute("aria-disabled", "true")
    await user.keyboard("{Escape}")

    await user.click(screen.getByRole("tab", { name: "智能上传" }))
    expect(screen.getByText(/按文件名和正文推荐目录，确认后才会归档/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "确认上传" })).toBeDisabled()

    await user.click(screen.getByRole("tab", { name: "手动上传" }))
    const fileInput = screen.getByLabelText("选择文件")
    const badFile = new File(["演示-文本（测试）"], "演示-说明（测试）.txt", { type: "text/plain" })
    fireEvent.change(fileInput, { target: { files: [badFile] } })
    expect(screen.getByRole("alert")).toHaveTextContent("只允许上传 rar、zip、doc、docx、pdf、jpg 文件")

    const oversized = new File(["演示-PDF（测试）"], "演示-超大（测试）.pdf", { type: "application/pdf" })
    Object.defineProperty(oversized, "size", { value: 52_428_801 })
    expect(validateArchiveFile(oversized)).toBe("文件超过 50 MiB 上限")

    const pdf = new File(["%PDF-1.4 演示（测试）"], "演示-通知（测试）.pdf", { type: "application/pdf" })
    fireEvent.change(fileInput, { target: { files: [pdf] } })
    expect(screen.getByLabelText("文件名称")).toHaveValue("演示-通知（测试）")

    await user.click(screen.getByRole("button", { name: "添加关键词" }))
    await user.type(screen.getByLabelText("关键词 1"), "演示")

    await user.click(screen.getByRole("button", { name: "确认上传" }))
    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledTimes(1)
    })
    const formData = harness.upload.mock.calls[0]?.[1] as FormData
    expect(formData.get("fileName")).toBe("演示-通知（测试）")
    expect(formData.get("folderCode")).toBe("f8")
    expect(formData.get("publication")).toBe("internal")
    expect(formData.getAll("keywords")).toEqual(["演示"])
    expect(formData.get("file")).toBeInstanceOf(File)
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })
  })

  it("删除需二次确认，确认后调用删除并刷新列表", async () => {
    const harness = await renderPage()
    const user = userEvent.setup()
    await waitFor(() => {
      expect(screen.getByText("演示-监理通知（测试）.pdf")).toBeInTheDocument()
    })
    await user.click(openActions().getByRole("button", { name: "删除 演示-监理通知（测试）" }))
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByText(/删除后无法恢复/)).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "确认删除" }))
    await waitFor(() => {
      expect(harness.remove).toHaveBeenCalledWith("demo-pid-001", "11111111-2222-4333-8444-555555555555")
    })
    await waitFor(() => {
      expect(harness.listFolders.mock.calls.length).toBeGreaterThan(1)
    })
  })

  it.each(["docx", "xlsx"])("%s 预览按响应类型展示 PDF，不按原文件后缀当作正文", async (extension) => {
    const file = makeFile({ extension, originalName: `测试-归档.${extension}` })
    const harness = createApi([file])
    const blob = new Blob(["%PDF-1.7"], { type: "application/pdf" })
    harness.preview.mockResolvedValue({ ok: true, blob })
    const create = vi.fn(() => "blob:office-test")
    const revoke = vi.fn()
    vi.stubGlobal("URL", class extends URL {
      static override createObjectURL = create
      static override revokeObjectURL = revoke
    })
    try {
      const user = userEvent.setup()
      await renderPage(FULL_PERMISSIONS, harness)
      await screen.findByRole("button", { name: "更多操作" })
      await user.click(openActions().getByRole("button", { name: `预览 ${file.fileName}` }))
      expect(await screen.findByTitle(file.fileName)).toHaveAttribute("src", "blob:office-test")
      expect(create).toHaveBeenCalledWith(blob)
      expect(harness.download).not.toHaveBeenCalled()
      await user.keyboard("{Escape}")
      await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:office-test"))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("勾选与全选当前页后批量下载，成功后清空选择；无选择时隐藏批量栏", async () => {
    const createObjectURL = vi.fn(() => "blob:演示-归档（测试）")
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL })

    const second = makeFile({
      id: "22222222-2222-4333-8444-555555555555",
      fileName: "演示-旁站记录（测试）",
      canDelete: false,
    })
    const harness = await renderPage(FULL_PERMISSIONS, createApi([makeFile(), second]))
    await waitFor(() => {
      expect(screen.getByText("演示-旁站记录（测试）.pdf")).toBeInTheDocument()
    })

    expect(screen.queryByRole("button", { name: /^批量下载/ })).not.toBeInTheDocument()

    await userEvent
      .setup()
      .click(screen.getByRole("checkbox", { name: "选择 演示-监理通知（测试）" }))
    const enabledButton = screen.getByRole("button", { name: "批量下载（1）" })
    expect(enabledButton).toBeEnabled()
    await userEvent.setup().click(enabledButton)

    await waitFor(() => {
      expect(harness.batchDownload).toHaveBeenCalledWith("demo-pid-001", [
        "11111111-2222-4333-8444-555555555555",
      ])
    })
    expect(createObjectURL).toHaveBeenCalled()
    expect(revokeObjectURL).toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^批量下载/ })).not.toBeInTheDocument()
    })

    await userEvent.setup().click(screen.getByRole("checkbox", { name: "全选当前页" }))
    expect(screen.getByRole("button", { name: "批量下载（2）" })).toBeEnabled()
    await userEvent.setup().click(screen.getByRole("button", { name: "批量下载（2）" }))
    await waitFor(() => {
      const lastCall = harness.batchDownload.mock.calls.at(-1) as unknown as [
        string,
        string[],
      ]
      expect(new Set(lastCall[1])).toEqual(
        new Set([
          "11111111-2222-4333-8444-555555555555",
          "22222222-2222-4333-8444-555555555555",
        ]),
      )
    })
  })

  it("在归档大类打开上传面板时，默认路径限定在该大类，智能查重后仍须手动确认", async () => {
    const harness = createApi()
    const analyze = vi.fn().mockResolvedValue({
      ok: true,
      data: { folderCode: "f255", keywords: ["测试"], source: "文件名", sameName: 1, sameContent: 2 },
    })
    const user = userEvent.setup()
    await renderPage(FULL_PERMISSIONS, { ...harness, api: { ...harness.api, analyze } })
    await user.click(await screen.findByRole("button", { name: /^台账类/ }))
    await user.click(screen.getByRole("button", { name: "上传资料" }))
    expect(screen.getByRole("combobox", { name: "归档路径 第 2 级" })).toHaveTextContent("周检、专项、外部检查台账")
    await user.click(screen.getByRole("tab", { name: "智能上传" }))
    const file = new File(["%PDF-1.4 测试"], "测试-检查.pdf", { type: "application/pdf" })
    fireEvent.change(screen.getByLabelText("选择文件"), { target: { files: [file] } })
    expect(await screen.findByText(/已有 1 份同名资料、2 份相同内容/)).toBeInTheDocument()
    expect(analyze).toHaveBeenCalledWith("demo-pid-001", file)
    expect(harness.upload).not.toHaveBeenCalled()
    expect(screen.getByLabelText("关键词 1")).toHaveValue("测试")
    await user.click(screen.getByRole("button", { name: "确认上传" }))
    expect(harness.upload).toHaveBeenCalledTimes(1)
    const formData = harness.upload.mock.calls[0]?.[1] as FormData
    expect(formData.get("folderCode")).toBe("f255")
    expect(formData.getAll("keywords")).toEqual(["测试"])
  })

  it("上传归档路径是级联选择，选项来自目录树，且只能选到叶子", async () => {
    const harness = await renderPage()
    const user = userEvent.setup()
    await waitFor(() => {
      expect(screen.getByText("演示-监理通知（测试）.pdf")).toBeInTheDocument()
    })
    await user.click(screen.getByRole("button", { name: "上传资料" }))

    expect(screen.getByRole("combobox", { name: "归档路径 第 1 级" })).toHaveTextContent(
      "项目信息",
    )
    expect(screen.getByRole("combobox", { name: "归档路径 第 2 级" })).toHaveTextContent(
      "鸟瞰图或总平面图等",
    )

    await user.click(screen.getByRole("combobox", { name: "归档路径 第 1 级" }))
    await user.click(await screen.findByRole("option", { name: "台账类" }))
    expect(screen.getByRole("combobox", { name: "归档路径 第 2 级" })).toHaveTextContent(
      "请选择目录",
    )
    await user.click(screen.getByRole("combobox", { name: "归档路径 第 2 级" }))
    await user.click(
      await screen.findByRole("option", { name: "周检、专项、外部检查台账" }),
    )
    expect(screen.getByText(/当前路径：台账类 \/ 周检、专项、外部检查台账/)).toBeInTheDocument()

    const fileInput = screen.getByLabelText("选择文件")
    const pdf = new File(["%PDF-1.4 演示（测试）"], "演示-检查（测试）.pdf", {
      type: "application/pdf",
    })
    fireEvent.change(fileInput, { target: { files: [pdf] } })
    await user.click(screen.getByRole("button", { name: "确认上传" }))
    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledTimes(1)
    })
    const formData = harness.upload.mock.calls[0]?.[1] as FormData
    expect(formData.get("folderCode")).toBe("f255")
  })

  it("没有查看权限（示例里不可能出现）时不显示批量下载按钮", async () => {
    const harness = await renderPage(new Set(["project.archive.upload"]), createApi())
    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenCalled()
    })
    expect(screen.queryByRole("button", { name: /^批量下载/ })).not.toBeInTheDocument()
  })

  it("时间格式按 UTC+8 输出 YYYY-MM-DD HH:mm", () => {
    expect(formatArchiveDateTime("2026-03-01T16:05:00.000Z")).toBe("2026-03-02 00:05")
  })
})
