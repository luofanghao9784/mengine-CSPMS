import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import type {
  KnowledgeFileItem,
  KnowledgeFilesList,
  KnowledgeFolderList,
} from "@/components/knowledge/types"
import { KNOWLEDGE_ACCEPT_ATTRIBUTE } from "@/components/knowledge/knowledge-file-types"

import { PlatformKnowledgePage } from "./platform-knowledge-page"
import type { PlatformKnowledgeApi, PlatformKnowledgeFilesParams } from "./platform-knowledge-api"

const FOLDERS: KnowledgeFolderList = {
  folders: [
    { code: "kb270", name: "平台知识库（国标）", count: 1, readOnly: false },
    { code: "kb272", name: "主管部门下发文件", count: 0, readOnly: false },
    { code: "kb273", name: "建设单位下发文件", count: 0, readOnly: false },
    { code: "kb274", name: "公司下发文件", count: 0, readOnly: false },
    { code: "kb275", name: "项目上报文件", count: 0, readOnly: false },
    { code: "kb276", name: "规范标准", count: 0, readOnly: false },
    { code: "kb277", name: "公司标准", count: 0, readOnly: false },
  ],
}

function makeFile(overrides: Partial<KnowledgeFileItem> = {}): KnowledgeFileItem {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    folderCode: "kb270",
    folderName: "平台知识库（国标）",
    fileName: "演示-平台国标（测试）",
    originalName: "演示-平台国标（测试）.pdf",
    extension: "pdf",
    mimeType: "application/pdf",
    sizeBytes: 32,
    publication: "kb_normal",
    keywords: [],
    uploadedByUserId: "u-platform",
    uploadedByName: "测试-平台管理员（演示）",
    sourceProjectId: null,
    uploadedAt: "2026-03-01T02:00:00.000Z",
    downloadCount: 0,
    canDelete: true,
    ...overrides,
  }
}

interface ApiHarness {
  readonly api: PlatformKnowledgeApi
  readonly listFolders: ReturnType<typeof vi.fn>
  readonly listFiles: ReturnType<typeof vi.fn>
  readonly detail: ReturnType<typeof vi.fn>
  readonly upload: ReturnType<typeof vi.fn>
  readonly download: ReturnType<typeof vi.fn>
  readonly preview: ReturnType<typeof vi.fn>
  readonly remove: ReturnType<typeof vi.fn>
}

function createApi(files: KnowledgeFileItem[] = [makeFile()]): ApiHarness {
  const listFolders = vi.fn().mockResolvedValue({ ok: true, data: FOLDERS })
  const listFiles = vi.fn().mockImplementation(async (params: PlatformKnowledgeFilesParams) => {
    const filtered = files.filter((file) => file.folderCode === params.folder)
    return {
      ok: true,
      data: { items: filtered, total: filtered.length, page: 1, pageSize: 10 } satisfies KnowledgeFilesList,
    }
  })
  const detail = vi.fn().mockImplementation(async (fileId: string) => {
    const file = files.find((item) => item.id === fileId) ?? makeFile()
    return { ok: true, data: file }
  })
  const upload = vi.fn().mockResolvedValue({
    ok: true,
    data: makeFile({ id: "99999999-2222-4333-8444-555555555555" }),
  })
  const download = vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) })
  const preview = vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) })
  const remove = vi.fn().mockResolvedValue({ ok: true, data: null })
  return {
    api: { listFolders, listFiles, detail, upload, download, preview, remove },
    listFolders,
    listFiles,
    detail,
    upload,
    download,
    preview,
    remove,
  }
}

function renderPage(harness: ApiHarness) {
  render(<PlatformKnowledgePage api={harness.api} />)
  return harness
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("PlatformKnowledgePage 平台知识管理库", () => {
  it("七目录、列表列顺序、查看详情、下载与预览、两步删除确认", async () => {
    const harness = renderPage(createApi())
    expect(screen.getByRole("heading", { level: 2, name: "平台知识管理库" })).toBeInTheDocument()
    expect(screen.getByRole("complementary", { name: "平台知识库目录" })).toBeInTheDocument()
    expect(await screen.findByRole("button", { name: /^平台知识库（国标）/ })).toHaveTextContent("1")
    for (const folder of FOLDERS.folders) {
      expect(screen.getByRole("button", { name: new RegExp(`^${folder.name}`) })).toBeInTheDocument()
    }

    const row = (await screen.findByText("演示-平台国标（测试）")).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const headers = within(screen.getByRole("table"))
      .getAllByRole("columnheader")
      .map((item) => item.textContent)
    expect(headers).toEqual(["文件名", "文件类型", "上传人员", "上传时间", "下载量", "操作"])

    const cells = within(row as HTMLElement)
    expect(cells.queryByText("11111111-2222-4333-8444-555555555555")).not.toBeInTheDocument()
    expect(cells.getByText("测试-平台管理员（演示）")).toBeInTheDocument()
    expect(cells.getByText("2026-03-01 10:00")).toBeInTheDocument()
    expect(cells.getByText("0")).toBeInTheDocument()
    expect(cells.getByText("pdf")).toBeInTheDocument()

    const createObjectUrl = vi.fn(() => "blob:platform-test")
    const revokeObjectUrl = vi.fn()
    Object.defineProperty(URL, "createObjectURL", { value: createObjectUrl, configurable: true })
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectUrl, configurable: true })

    fireEvent.click(openActions(cells).getByRole("button", { name: "下载 演示-平台国标（测试）" }))
    await waitFor(() => expect(harness.download).toHaveBeenCalledWith("11111111-2222-4333-8444-555555555555"))
    expect(createObjectUrl).toHaveBeenCalledTimes(1)

    const refreshedRow = (await screen.findByText("演示-平台国标（测试）")).closest<HTMLElement>('[role="row"]')
    expect(refreshedRow).not.toBeNull()
    fireEvent.click(
      openActions(within(refreshedRow as HTMLElement)).getByRole("button", { name: "查看 演示-平台国标（测试）" }),
    )
    const detail = await screen.findByRole("dialog", { name: "文件查看" })
    expect(within(detail).getByText("普通")).toBeInTheDocument()
    expect(harness.detail).toHaveBeenCalledWith("11111111-2222-4333-8444-555555555555")
    fireEvent.click(openActions(within(detail)).getByRole("button", { name: "预览文件" }))
    await waitFor(() => expect(harness.preview).toHaveBeenCalledWith("11111111-2222-4333-8444-555555555555"))
    const user = userEvent.setup()
    await user.click(within(detail).getByRole("button", { name: "关闭面板" }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "文件查看" })).not.toBeInTheDocument())

    const deleteRow = (await screen.findByText("演示-平台国标（测试）")).closest<HTMLElement>('[role="row"]')
    expect(deleteRow).not.toBeNull()
    fireEvent.click(
      openActions(within(deleteRow as HTMLElement)).getByRole("button", { name: "删除 演示-平台国标（测试）" }),
    )
    expect(await screen.findByText("确定删除文件「演示-平台国标（测试）」吗？")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "确定删除" }))
    expect(await screen.findByText("再次确认：删除后不可恢复，确定删除吗？")).toBeInTheDocument()
    expect(harness.remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "再想想" }))
    await waitFor(() => expect(harness.remove).not.toHaveBeenCalled())

    fireEvent.click(
      openActions(within((await screen.findByText("演示-平台国标（测试）")).closest<HTMLElement>('[role="row"]') as HTMLElement)).getByRole(
        "button",
        { name: "删除 演示-平台国标（测试）" },
      ),
    )
    fireEvent.click(await screen.findByRole("button", { name: "确定删除" }))
    fireEvent.click(await screen.findByRole("button", { name: "确定删除" }))
    await waitFor(() => expect(harness.remove).toHaveBeenCalledTimes(1))
  })

  it("时间与文件名筛选、重置、目录切换带上查询参数", async () => {
    const harness = renderPage(createApi())
    await screen.findByRole("button", { name: /^平台知识库（国标）/ })

    const timeForm = screen.getByRole("form", { name: "平台知识库查询" })
    expect(screen.queryByRole("form", { name: "平台知识库文件名搜索" })).not.toBeInTheDocument()
    fireEvent.change(within(timeForm).getByLabelText("开始日期"), { target: { value: "2026-03-01" } })
    fireEvent.change(within(timeForm).getByLabelText("结束日期"), { target: { value: "2026-03-02" } })
    fireEvent.change(within(timeForm).getByLabelText("文件名"), { target: { value: "国标" } })
    fireEvent.click(within(timeForm).getByRole("button", { name: "查询" }))

    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({
          folder: "kb270",
          from: "2026-03-01",
          to: "2026-03-02",
          keyword: "国标",
          page: 1,
          pageSize: 10,
        }),
      )
    })

    fireEvent.click(within(timeForm).getByRole("button", { name: "重置" }))
    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: "", to: "", keyword: "" }),
      )
    })
    expect(within(timeForm).getByLabelText("开始日期")).toHaveValue("")

    fireEvent.click(screen.getByRole("button", { name: /^主管部门下发文件/ }))
    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ folder: "kb272", page: 1 }),
      )
    })
  })

  it("上传弹窗只有归档路径/文件/文件名，默认当前目录且提交 FormData 不含公开方式", async () => {
    const harness = renderPage(createApi())
    await screen.findByRole("button", { name: /^平台知识库（国标）/ })

    fireEvent.click(screen.getByRole("button", { name: "上传" }))
    const dialog = await screen.findByRole("dialog", { name: "文档上传" })
    expect(within(dialog).getByLabelText("归档路径")).toBeInTheDocument()
    expect(within(dialog).getByText("每次上传一个文件，上传时间由系统记录。")).toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(/前端|后端/)
    const fileInput = within(dialog).getByLabelText("文件")
    expect(fileInput).toHaveAttribute("accept", KNOWLEDGE_ACCEPT_ATTRIBUTE)
    expect(within(dialog).getByLabelText("文件名")).toBeInTheDocument()
    expect(within(dialog).queryByLabelText("公开方式")).not.toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole("button", { name: "上传" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("请选择文件")

    const file = new File(["%PDF-1.4\n演示（测试）"], "演示-平台规范（测试）.pdf", {
      type: "application/pdf",
    })
    fireEvent.change(within(dialog).getByLabelText("文件"), { target: { files: [file] } })
    expect(within(dialog).getByLabelText("文件名")).toHaveValue("演示-平台规范（测试）")

    fireEvent.click(within(dialog).getByRole("button", { name: "上传" }))
    await waitFor(() => expect(harness.upload).toHaveBeenCalledTimes(1))
    const formData = harness.upload.mock.calls[0]?.[0] as FormData
    expect(formData.get("folderCode")).toBe("kb270")
    expect(formData.get("fileName")).toBe("演示-平台规范（测试）")
    expect(formData.get("publication")).toBeNull()
  })

  it("列表空态标题为暂无数据，补充说明保留", async () => {
    renderPage(createApi([]))
    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(screen.getByText("当前目录与查询条件下没有平台知识库文件。")).toBeInTheDocument()
  })

  it("目录加载失败显示错误，空列表显示空态", async () => {
    const harness = createApi([])
    harness.listFolders.mockResolvedValue({ ok: false, error: { message: "目录服务不可用（测试）" } })
    renderPage(harness)
    expect(await screen.findByText("目录加载失败：目录服务不可用（测试）")).toBeInTheDocument()
  })
})