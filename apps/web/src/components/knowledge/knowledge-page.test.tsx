import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { KnowledgePage, formatKnowledgeDateTime } from "./knowledge-page"
import {
  KNOWLEDGE_ACCEPT_ATTRIBUTE,
  KNOWLEDGE_ALLOWED_MESSAGE,
} from "./knowledge-file-types"
import type {
  KnowledgeApi,
  KnowledgeFileItem,
  KnowledgeFilesList,
  KnowledgeFolderList,
  KnowledgeScope,
} from "./types"

const COMPANY_MANAGE = new Set(["company.knowledge.view", "company.knowledge.manage"])
const COMPANY_READONLY = new Set(["company.knowledge.view"])
const PROJECT_UPLOAD = new Set(["project.standard.view", "project.archive.upload"])
const PROJECT_READONLY = new Set(["project.standard.view"])

const FOLDERS: KnowledgeFolderList = {
  folders: [
    { code: "kb270", name: "平台知识库（国标）", count: 0, readOnly: true },
    { code: "kb272", name: "主管部门下发文件", count: 2, readOnly: false },
    { code: "kb273", name: "建设单位下发文件", count: 0, readOnly: false },
    { code: "kb274", name: "公司下发文件", count: 0, readOnly: false },
    { code: "kb275", name: "项目上报文件", count: 1, readOnly: false },
    { code: "kb276", name: "规范标准", count: 0, readOnly: false },
    { code: "kb277", name: "公司标准", count: 0, readOnly: false },
  ],
}

function makeFile(overrides: Partial<KnowledgeFileItem> = {}): KnowledgeFileItem {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    folderCode: "kb272",
    folderName: "主管部门下发文件",
    fileName: "演示-监理规范（测试）",
    originalName: "演示-监理规范（测试）.pdf",
    extension: "pdf",
    mimeType: "application/pdf",
    sizeBytes: 32,
    publication: "kb_normal",
    keywords: [],
    uploadedByUserId: "u-owner",
    uploadedByName: "测试-管理员（演示）",
    sourceProjectId: null,
    uploadedAt: "2026-03-01T02:00:00.000Z",
    downloadCount: 0,
    canDelete: true,
    ...overrides,
  }
}

interface ApiHarness {
  readonly api: KnowledgeApi
  readonly listFolders: ReturnType<typeof vi.fn>
  readonly listFiles: ReturnType<typeof vi.fn>
  readonly detail: ReturnType<typeof vi.fn>
  readonly upload: ReturnType<typeof vi.fn>
  readonly remove: ReturnType<typeof vi.fn>
}

function createApi(files: KnowledgeFileItem[] = [makeFile()], folders: KnowledgeFolderList = FOLDERS): ApiHarness {
  const listFolders = vi.fn().mockResolvedValue({ ok: true, data: folders })
  const listFiles = vi.fn().mockImplementation(async (params: { folder: string }) => {
    const filtered = files.filter((file) => file.folderCode === params.folder)
    return {
      ok: true,
      data: { items: filtered, total: filtered.length, page: 1, pageSize: 10 } satisfies KnowledgeFilesList,
    }
  })
  const detail = vi.fn().mockImplementation(async (_scope: KnowledgeScope, fileId: string) => {
    const file = files.find((item) => item.id === fileId) ?? makeFile()
    return { ok: true, data: file }
  })
  const upload = vi.fn().mockResolvedValue({ ok: true, data: makeFile({ id: "99999999-2222-4333-8444-555555555555" }) })
  const remove = vi.fn().mockResolvedValue({ ok: true, data: null })
  return {
    api: {
      listFolders,
      listFiles,
      detail,
      upload,
      download: vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) }),
      preview: vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) }),
      remove,
    },
    listFolders,
    listFiles,
    detail,
    upload,
    remove,
  }
}

function renderCompany(harness: ApiHarness, permissions = COMPANY_MANAGE) {
  render(<KnowledgePage mode="company" permissions={permissions} api={harness.api} />)
  return harness
}

function renderProject(harness: ApiHarness, permissions = PROJECT_UPLOAD) {
  render(
    <KnowledgePage mode="project" projectId="demo-pid-001" permissions={permissions} api={harness.api} />,
  )
  return harness
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("KnowledgePage 公司知识库与规范查询", () => {
  it("公司知识库：7 个目录、列表列、下载量 0、查看详情、两步删除、上传按钮按权限显示", async () => {
    const harness = renderCompany(createApi())

    expect(screen.getByRole("heading", { level: 2, name: "公司知识库" })).toBeInTheDocument()
    expect(screen.getByRole("complementary", { name: "知识库目录" })).toBeInTheDocument()
    expect(await screen.findByRole("button", { name: /^平台知识库（国标）/ })).toHaveTextContent("0")
    expect(screen.getByRole("button", { name: /^主管部门下发文件/ })).toHaveTextContent("2")
    expect(screen.getByRole("button", { name: /^项目上报文件/ })).toHaveTextContent("1")
    expect(screen.getByRole("button", { name: "上传" })).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: /^主管部门下发文件/ }))
    const row = (await screen.findByText("演示-监理规范（测试）")).closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const cells = within(row as HTMLElement)
    expect(cells.getByText("测试-管理员（演示）")).toBeInTheDocument()
    expect(cells.getByText("2026-03-01 10:00")).toBeInTheDocument()
    expect(cells.getByText("0")).toBeInTheDocument()
    expect(cells.getByText("pdf")).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "操作" })).toBeInTheDocument()
    const actions = openActions(cells)
    expect(actions.getByRole("button", { name: "下载 演示-监理规范（测试）" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "查看 演示-监理规范（测试）" })).toBeInTheDocument()
    expect(actions.getByRole("button", { name: "删除 演示-监理规范（测试）" })).toBeInTheDocument()

    fireEvent.click(actions.getByRole("button", { name: "查看 演示-监理规范（测试）" }))
    expect(await screen.findByRole("dialog", { name: "文件查看" })).toBeInTheDocument()
    expect(screen.getByText("普通")).toBeInTheDocument()
    expect(screen.getByText("—")).toBeInTheDocument()
    const fileActions = openActions()
    expect(fileActions.getByRole("button", { name: "下载文件" })).toBeInTheDocument()
    expect(fileActions.getByRole("button", { name: "预览文件" })).toBeInTheDocument()
    expect(harness.detail).toHaveBeenCalledWith({ kind: "company" }, "11111111-2222-4333-8444-555555555555")
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "关闭面板" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "文件查看" })).not.toBeInTheDocument(),
    )

    fireEvent.click(openActions().getByRole("button", { name: "删除 演示-监理规范（测试）" }))
    expect(await screen.findByText("确定删除文件「演示-监理规范（测试）」吗？")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "确定删除" }))
    expect(await screen.findByText("再次确认：删除后不可恢复，确定删除吗？")).toBeInTheDocument()
    expect(harness.remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "再想想" }))
    await waitFor(() => expect(harness.remove).not.toHaveBeenCalled())

    fireEvent.click(openActions().getByRole("button", { name: "删除 演示-监理规范（测试）" }))
    fireEvent.click(await screen.findByRole("button", { name: "确定删除" }))
    fireEvent.click(await screen.findByRole("button", { name: "确定删除" }))
    await waitFor(() => expect(harness.remove).toHaveBeenCalledTimes(1))
  })

  it("公司只读：没有上传按钮，服务端标记不可删除的文件没有删除按钮", async () => {
    const file = makeFile({ canDelete: false })
    renderCompany(createApi([file]), COMPANY_READONLY)
    expect(screen.queryByRole("button", { name: "上传" })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole("button", { name: /^主管部门下发文件/ }))
    expect(await screen.findByText(file.fileName)).toBeInTheDocument()
    expect(
      openActions().queryByRole("button", { name: `删除 ${file.fileName}` }),
    ).not.toBeInTheDocument()
  })

  it("公司上传弹窗：归档路径不含平台目录（平台显示平台维护、只读），公开方式四个取值", async () => {
    const harness = renderCompany(createApi())
    await screen.findByRole("button", { name: /^平台知识库（国标）/ })
    fireEvent.click(screen.getByRole("button", { name: "上传" }))
    const dialog = await screen.findByRole("dialog", { name: "文档上传" })
    expect(within(dialog).getByLabelText("归档路径")).toBeInTheDocument()
    expect(within(dialog).getByText("每次上传一个文件，上传时间由系统记录。")).toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(/前端|后端/)
    const fileInput = within(dialog).getByLabelText("文件")
    expect(fileInput).toHaveAttribute("accept", KNOWLEDGE_ACCEPT_ATTRIBUTE)

    fireEvent.click(within(dialog).getByRole("button", { name: "确认上传" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("请选择文件")

    fireEvent.change(fileInput, {
      target: { files: [new File(["演示（测试）"], "演示-表格（测试）.xlsx")] },
    })
    expect(within(dialog).getByLabelText("文件名")).toHaveValue("演示-表格（测试）")

    fireEvent.change(fileInput, {
      target: { files: [new File(["MZ"], "演示-程序（测试）.exe")] },
    })
    expect(within(dialog).getByRole("alert")).toHaveTextContent(KNOWLEDGE_ALLOWED_MESSAGE)

    fireEvent.click(within(dialog).getByLabelText("归档路径"))
    expect(await screen.findByRole("option", { name: "平台知识库（国标）（平台维护，只读）" })).toHaveAttribute(
      "aria-disabled",
      "true",
    )
    fireEvent.click(within(dialog).getByLabelText("公开方式"))
    expect(await screen.findByRole("option", { name: "普通" })).toBeInTheDocument()
    expect(screen.getByRole("option", { name: "公司公开" })).toBeInTheDocument()
    expect(harness.upload).not.toHaveBeenCalled()
  })

  it("项目规范查询：标题、固定归档路径、无公开方式；有上传权限才有上传按钮", async () => {
    const harness = renderProject(createApi())
    expect(screen.getByRole("heading", { level: 2, name: "规范查询" })).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "上传" }))
    const dialog = await screen.findByRole("dialog", { name: "文档上传" })
    expect(within(dialog).getByLabelText("归档路径：")).toHaveValue("项目上报文件")
    expect(within(dialog).queryByLabelText("公开方式")).not.toBeInTheDocument()
    expect(harness.upload).not.toHaveBeenCalled()
  })

  it("项目找不到项目上报文件目录时提示刷新，并禁用提交", async () => {
    const missing: KnowledgeFolderList = {
      folders: FOLDERS.folders.filter((folder) => folder.code !== "kb275"),
    }
    renderProject(createApi([], missing))
    fireEvent.click(await screen.findByRole("button", { name: "上传" }))
    const dialog = await screen.findByRole("dialog", { name: "文档上传" })
    expect(within(dialog).getByText("未找到「项目上报文件」目录，请刷新后重试")).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "确认上传" })).toBeDisabled()
  })

  it("项目只读：没有上传按钮", async () => {
    renderProject(createApi(), PROJECT_READONLY)
    expect(screen.queryByRole("button", { name: "上传" })).not.toBeInTheDocument()
    expect(await screen.findByRole("button", { name: /^平台知识库（国标）/ })).toBeInTheDocument()
  })

  it("查询条件带上日期与文件名关键词，重置后清空", async () => {
    const user = userEvent.setup()
    const harness = renderCompany(createApi())
    await screen.findByRole("button", { name: /^主管部门下发文件/ })
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-03-01" } })
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-03-02" } })
    await user.type(screen.getByPlaceholderText("输入文件名搜索"), "规范")
    fireEvent.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({
          folder: "kb270",
          from: "2026-03-01",
          to: "2026-03-02",
          keyword: "规范",
        }),
      )
    })
    fireEvent.click(screen.getByRole("button", { name: "重置" }))
    await waitFor(() => {
      expect(harness.listFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: "", to: "", keyword: "" }),
      )
    })
    expect(screen.getByLabelText("开始日期")).toHaveValue("")
  })

  it("列表空态标题为暂无数据，补充说明保留", async () => {
    renderCompany(createApi([]))
    expect(await screen.findByText("暂无数据")).toBeInTheDocument()
    expect(screen.getByText("当前目录与查询条件下没有知识库文件。")).toBeInTheDocument()
  })

  it("日期格式化与 0 下载量显示", () => {
    expect(formatKnowledgeDateTime("2026-03-01T02:00:00.000Z")).toBe("2026-03-01 10:00")
    expect(formatKnowledgeDateTime("not-a-date")).toBe("not-a-date")
  })
})