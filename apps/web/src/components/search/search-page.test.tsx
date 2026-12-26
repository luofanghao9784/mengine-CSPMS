import { openActions } from "@/test/open-actions"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { ArchiveApi } from "@/components/archive/types"

import { createSearchApi } from "./search-api"
import { highlightSearchText, SearchPage } from "./search-page"
import type { SearchApi, SearchFileItem, SearchFilesList } from "./types"

const VIEW_PERMISSIONS = new Set(["project.search.use", "project.archive.view"])
const SEARCH_ONLY_PERMISSIONS = new Set(["project.search.use"])

function makeItem(overrides: Partial<SearchFileItem> = {}): SearchFileItem {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    source: "project",
    fileName: "演示-旁站记录（测试）",
    extension: "pdf",
    folderCode: "f255",
    folderName: "自编类 / 周检、专项、外部检查台账",
    publication: "public",
    uploadedByName: "测试-专监（演示）",
    uploadedAt: "2026-03-01T02:00:00.000Z",
    downloadCount: 0,
    ...overrides,
  }
}

interface ApiHarness {
  readonly api: SearchApi
  readonly searchFiles: ReturnType<typeof vi.fn>
  readonly download: ReturnType<typeof vi.fn>
}

function createApi(items: SearchFileItem[] = [makeItem()], total = items.length): ApiHarness {
  const searchFiles = vi.fn().mockResolvedValue({
    ok: true,
    data: { items, total, page: 1, pageSize: 10 } satisfies SearchFilesList,
  })
  const download = vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示-文件（测试）"]) })
  return { api: { searchFiles, download }, searchFiles, download }
}

function renderPage(
  permissions: ReadonlySet<string> = VIEW_PERMISSIONS,
  harness: ApiHarness = createApi(),
) {
  render(<SearchPage projectId="demo-pid-001" permissions={permissions} api={harness.api} />)
  return harness
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("SearchPage 全域搜索页", () => {
  it("无规范权限时仅可搜索项目资料", () => {
    renderPage()

    const group = screen.getByRole("group", { name: "搜索范围" })
    expect(within(group).getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true")
    expect(within(group).getByRole("button", { name: "项目资料" })).toBeEnabled()
    expect(within(group).getByRole("button", { name: "公司知识库" })).toBeDisabled()
    expect(within(group).getByRole("button", { name: "平台知识库" })).toBeDisabled()
    expect(screen.getByText("当前账号仅可搜索项目资料。")).toBeInTheDocument()
    expect(screen.queryByText(/监理日志搜索/)).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "全域搜索" })).toBeInTheDocument()
  })

  it("有规范权限时可以在三类来源间切换并重新检索", async () => {
    const harness = renderPage(new Set([...VIEW_PERMISSIONS, "project.standard.view"]))
    const user = userEvent.setup()
    fireEvent.change(screen.getByLabelText("检索关键词"), { target: { value: "演示" } })
    await user.click(screen.getByRole("button", { name: "检索数据" }))
    for (const [label, scope] of [["公司知识库", "company"], ["平台知识库", "platform"], ["全部", "all"]] as const) {
      await user.click(screen.getByRole("button", { name: label }))
      expect(harness.searchFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "演示", page: 1, scope }),
      )
    }
  })

  it("输入校验：空、超长、超过 5 个词都提示错误且不发请求", async () => {
    const harness = renderPage()
    const user = userEvent.setup()
    const input = screen.getByLabelText("检索关键词")

    await user.click(screen.getByRole("button", { name: "检索数据" }))
    expect(screen.getByRole("alert")).toHaveTextContent("请输入检索关键词")
    expect(harness.searchFiles).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: "测".repeat(51) } })
    await user.click(screen.getByRole("button", { name: "检索数据" }))
    expect(screen.getByRole("alert")).toHaveTextContent("检索关键词不超过 50 字")
    expect(harness.searchFiles).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: "甲 乙 丙 丁 戊 己" } })
    await user.click(screen.getByRole("button", { name: "检索数据" }))
    expect(screen.getByRole("alert")).toHaveTextContent("检索关键词最多 5 个")
    expect(harness.searchFiles).not.toHaveBeenCalled()
  })

  it("检索结果：列与高亮正确、特殊字符按文本渲染不注入、下载量 0 显示 0、下载走鉴权接口", async () => {
    const createObjectURL = vi.fn(() => "blob:演示-搜索（测试）")
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL })

    const harness = renderPage(VIEW_PERMISSIONS, createApi([
      makeItem({ fileName: "<script>演示-旁站</script>（测试）" }),
    ]))
    const user = userEvent.setup()
    fireEvent.change(screen.getByLabelText("检索关键词"), { target: { value: "  旁站  " } })
    await user.click(screen.getByRole("button", { name: "检索数据" }))

    await waitFor(() => {
      expect(harness.searchFiles).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "demo-pid-001", q: "旁站", page: 1, pageSize: 10 }),
      )
    })

    const mark = await screen.findByText("旁站", { selector: "mark" })
    expect(mark.tagName).toBe("MARK")
    const row = mark.closest<HTMLElement>('[role="row"]')
    expect(row).not.toBeNull()
    const cells = within(row as HTMLElement)
    expect(row?.textContent).toContain("<script>演示-旁站</script>（测试）")
    expect(cells.getByText("自编类 / 周检、专项、外部检查台账")).toBeInTheDocument()
    expect(cells.getByText("测试-专监（演示）")).toBeInTheDocument()
    expect(cells.getByText("2026-03-01 10:00")).toBeInTheDocument()
    expect(cells.getByText("0")).toBeInTheDocument()
    expect(document.querySelector("script")).toBeNull()

    await user.click(openActions(cells).getByRole("button", { name: "下载 <script>演示-旁站</script>（测试）" }))
    await waitFor(() => {
      expect(harness.download).toHaveBeenCalledWith(
        "demo-pid-001",
        "11111111-2222-4333-8444-555555555555",
        "project",
      )
    })
    expect(createObjectURL).toHaveBeenCalled()
  })

  it("只有 search.use、没有 archive.view 时只能看结果，不显示下载按钮", async () => {
    const harness = renderPage(SEARCH_ONLY_PERMISSIONS)
    const user = userEvent.setup()
    fireEvent.change(screen.getByLabelText("检索关键词"), { target: { value: "旁站" } })
    await user.click(screen.getByRole("button", { name: "检索数据" }))

    await waitFor(() => {
      expect(screen.getByText("旁站", { selector: "mark" })).toBeInTheDocument()
    })
    expect(screen.queryByRole("button", { name: /^下载 / })).not.toBeInTheDocument()
    expect(harness.download).not.toHaveBeenCalled()
  })

  it("分页切换会按新页码检索；未检索时显示空态说明", async () => {
    const harness = renderPage(VIEW_PERMISSIONS, createApi([makeItem()], 25))
    expect(screen.getByText("尚未检索")).toBeInTheDocument()

    const user = userEvent.setup()
    fireEvent.change(screen.getByLabelText("检索关键词"), { target: { value: "演示" } })
    await user.click(screen.getByRole("button", { name: "检索数据" }))
    await waitFor(() => {
      expect(screen.getByText("演示", { selector: "mark" })).toBeInTheDocument()
    })

    await user.click(screen.getByRole("button", { name: "第 2 页" }))
    await waitFor(() => {
      expect(harness.searchFiles).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "演示", page: 2, pageSize: 10 }),
      )
    })
  })

  it("高亮只拆文本：正则特殊字符按字面匹配", () => {
    const { container } = render(<p>{highlightSearchText("a.b*c", [".", "*"])}</p>)
    expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      ".",
      "*",
    ])
    expect(container.querySelector("p")?.textContent).toBe("a.b*c")
  })

  it("API 客户端：检索参数编码、下载复用资料归档的鉴权 blob 下载", async () => {
    const request = vi.fn().mockResolvedValue({
      ok: true,
      data: { items: [], total: 0, page: 1, pageSize: 10 } satisfies SearchFilesList,
    })
    const archiveDownload = vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) })
    const api = createSearchApi({
      request: request as unknown as <T>(path: string) => Promise<{ ok: true; data: T }>,
      archiveApi: { download: archiveDownload } as unknown as ArchiveApi,
    })

    const result = await api.searchFiles({ projectId: "pid-1", q: "旁站 记录", page: 2, pageSize: 10 })
    expect(result.ok).toBe(true)
    const [path] = request.mock.calls[0] as unknown as [string]
    expect(path).toBe("/projects/pid-1/search/files?q=%E6%97%81%E7%AB%99+%E8%AE%B0%E5%BD%95&page=2&pageSize=10")
    expect(path).not.toContain("token")

    await api.download("pid-1", "file-1")
    expect(archiveDownload).toHaveBeenCalledWith("pid-1", "file-1")
  })
})