import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { findRecordSubType } from "@/components/daily-records/catalog"
import type { ArchiveApi, ArchiveFileItem } from "@/components/archive/types"

import { buildLedgerCsv, buildLedgerTableCsv, escapeCsvCell, ledgerCsvFileName } from "./ledger-csv"
import { buildLedgerDisplayColumns, foldTableField, LedgerPage } from "./ledger-page"
import type {
  LedgerCard,
  LedgerExportResult,
  LedgerList,
  LedgerRecordItem,
  LedgerRecordsList,
  LedgerRecordsParams,
  LedgerRecordsResponse,
  LedgersApi,
  LedgersResult,
} from "./types"

const FULL_PERMISSIONS = new Set([
  "project.ledger.view",
  "project.archive.view",
  "project.archive.upload",
])
const LEDGER_ONLY = new Set(["project.ledger.view"])
const NO_UPLOAD = new Set(["project.ledger.view", "project.archive.view"])

function makeCard(overrides: Partial<LedgerCard> = {}): LedgerCard {
  return {
    code: "contact_sheet",
    name: "工作联系单台账",
    folderCode: "f248",
    source: "records",
    groupCode: "document",
    subTypes: [{ code: "contact_sheet", label: "工作联系单" }],
    recordCount: 3,
    fileCount: 2,
    latestUpdatedAt: "2026-07-01T02:00:00.000Z",
    downloadCount: 10,
    ...overrides,
  }
}

const FILLERS: LedgerCard[] = Array.from({ length: 23 }, (_, index) => ({
  code: `demo_ledger_${index + 1}`,
  name: `演示台账${index + 1}（测试）`,
  folderCode: `f${300 + index}`,
  source: "files",
  subTypes: [],
  recordCount: 0,
  fileCount: 0,
  latestUpdatedAt: null,
  downloadCount: 0,
}))

const CARDS: LedgerCard[] = [
  makeCard(),
  makeCard({
    code: "meeting",
    name: "会议台账",
    folderCode: "f257",
    groupCode: "meeting",
    subTypes: [
      { code: "first_site", label: "第一次工地会议" },
      { code: "regular", label: "监理例会" },
      { code: "topic", label: "专题会议" },
    ],
    recordCount: 2,
    fileCount: 0,
    latestUpdatedAt: null,
    downloadCount: 0,
  }),
  makeCard({
    code: "side_station",
    name: "旁站记录台账",
    folderCode: "f249",
    groupCode: "side_station",
    subTypes: [
      { code: "quality", label: "质量旁站" },
      { code: "safety", label: "安全旁站" },
    ],
    recordCount: 2,
    fileCount: 0,
    downloadCount: 0,
  }),
  makeCard({
    code: "check",
    name: "周检、专项、外部检查台账",
    folderCode: "f255",
    groupCode: "check",
    subTypes: [
      { code: "periodic", label: "周期检查" },
      { code: "special", label: "专项检查" },
      { code: "external", label: "外部检查" },
    ],
    recordCount: 1,
    fileCount: 0,
    downloadCount: 0,
  }),
  makeCard({
    code: "material_entry",
    name: "材料、构配件、设备进场报验台账",
    folderCode: "f119",
    groupCode: "material_inspection",
    subTypes: [{ code: "entry", label: "材料、构配件、设备报验" }],
    recordCount: 1,
    fileCount: 0,
    downloadCount: 0,
  }),
  makeCard({
    code: "nonconformity",
    name: "不合格项（质量/安全）处理台账",
    folderCode: "f121",
    source: "reminder_events",
    groupCode: undefined,
    subTypes: [],
    recordCount: 5,
    fileCount: 0,
    latestUpdatedAt: "2026-10-13T15:30:00.000Z",
    downloadCount: 0,
  }),
  makeCard({
    code: "demo_pending",
    name: "演示-待接入台账（测试）",
    folderCode: "f399",
    source: "pending",
    pendingReason: "立达口径未获取（测试）",
    groupCode: undefined,
    subTypes: [],
    recordCount: 0,
    fileCount: 0,
    latestUpdatedAt: null,
    downloadCount: 0,
  }),
  makeCard({
    code: "technical_documents",
    name: "工程技术文件资料台账",
    folderCode: "f127",
    source: "files",
    groupCode: undefined,
    subTypes: [],
    recordCount: 0,
    fileCount: 1,
    latestUpdatedAt: "2026-02-02T02:00:00.000Z",
    downloadCount: 1,
  }),
  makeCard({
    code: "quality_notice",
    name: "质量通知单台账",
    folderCode: "f245",
    source: "notices",
    groupCode: undefined,
    subTypes: [],
    recordCount: 1,
    fileCount: 0,
    latestUpdatedAt: "2026-03-06T02:00:00.000Z",
    downloadCount: 0,
  }),
  makeCard({
    code: "contractor_personnel",
    name: "施工单位人员台账",
    folderCode: "f268",
    source: "personnel",
    groupCode: undefined,
    subTypes: [],
    recordCount: 1,
    fileCount: 0,
    latestUpdatedAt: "2026-03-06T02:00:00.000Z",
    downloadCount: 0,
  }),
  ...FILLERS,
]

function makeRecord(overrides: Partial<LedgerRecordItem> = {}): LedgerRecordItem {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    groupCode: "document",
    subType: "contact_sheet",
    recordDate: "2026-03-01",
    content: {},
    summary: "演示-记录摘要（测试）",
    status: "approved",
    createdByName: "测试-专监（演示）",
    submittedAt: "2026-03-01T03:00:00.000Z",
    decidedAt: "2026-03-02T03:00:00.000Z",
    ...overrides,
  }
}

const RECORDS: readonly LedgerRecordItem[] = [
  makeRecord({
    content: {
      issuer: "测试-监理单位（演示）",
      recipient: "测试-施工单位（演示）",
      subject: "演示-工作联系事由（测试）",
      content: "演示-工作联系内容（测试）",
      replied: true,
    },
  }),
  makeRecord({
    id: "22222222-2222-4222-8222-222222222222",
    subType: "first_site",
    groupCode: "meeting",
    status: "submitted",
    decidedAt: null,
    content: {
      meetingAt: "2026-03-01T02:00:00",
      location: "演示-第一次会议地点（测试）",
      host: "测试-主持人（演示）",
      recorder: "测试-记录人（演示）",
      content: "演示-会议内容（测试）",
      topic: "演示-会议主题（测试）",
    },
  }),
  makeRecord({
    id: "33333333-3333-4333-8333-333333333333",
    subType: "regular",
    groupCode: "meeting",
    recordDate: "2026-03-02",
    content: {
      meetingAt: "2026-03-02T02:00:00",
      location: "演示-例会地点（测试）",
      host: "测试-主持人（演示）",
      recorder: "测试-记录人（演示）",
      content: "演示-例会内容（测试）",
      meetingName: "监理例会",
      session: 0,
    },
  }),
  makeRecord({
    id: "44444444-4444-4444-8444-444444444444",
    subType: "quality",
    groupCode: "side_station",
    content: {
      keyPartProcess: "演示-关键工序（测试）",
      contractor: "测试-施工单位（演示）",
      sidePart: "演示-旁站部位（测试）",
      startAt: "2026-03-01T01:00:00",
      endAt: "2026-03-01T02:00:00",
      managersPresent: true,
      constructionStatus: "演示-施工情况（测试）",
      issues: "演示-问题（测试）",
    },
  }),
  makeRecord({
    id: "55555555-5555-4555-8555-555555555555",
    subType: "safety",
    groupCode: "side_station",
    status: "returned",
    content: {
      keyPartProcess: "演示-安全关键工序（测试）",
      contractor: "测试-施工单位（演示）",
      sidePart: "演示-安全旁站部位（测试）",
      startAt: "2026-03-02T01:00:00",
      endAt: "2026-03-02T02:00:00",
      managersPresent: false,
      constructionStatus: "演示-安全施工情况（测试）",
      issues: "演示-安全问题（测试）",
    },
  }),
  makeRecord({
    id: "77777777-7777-4777-8777-777777777777",
    subType: "entry",
    groupCode: "material_inspection",
    content: {
      category: "material",
      name: "演示-钢筋（测试）",
      usagePart: "演示-使用部位（测试）",
      specification: "演示-规格（测试）",
      quantity: "0",
      unit: "吨",
      manufacturer: "测试-厂家（演示）",
      meetsDesign: false,
      entryApproved: true,
      acceptor: "测试-验收人（演示）",
      acceptedAt: "2026-03-01T02:00:00",
    },
  }),
  makeRecord({
    id: "66666666-6666-4666-8666-666666666666",
    subType: "periodic",
    groupCode: "check",
    content: {
      topic: "演示-检查主题（测试）",
      organizer: "测试-组织单位（演示）",
      checkUnit: "测试-检查单位（演示）",
      inspectors: "测试-检查人（演示）",
      checkDate: "2026-03-01",
      problems: [
        {
          description: "演示-问题描述一（测试）",
          requirement: "立即整改",
          responsibleUnit: "测试-施工单位（演示）",
        },
        {
          description: "演示-问题描述二,含逗号（测试）",
          requirement: '需"复核"',
          responsibleUnit: "测试-施工单位（演示）",
        },
      ],
      replyDate: "2026-03-02",
    },
  }),
]

const TABLE_DATA: Readonly<Record<string, { columns: readonly string[]; rows: readonly (readonly string[])[] }>> = {
  quality_notice: {
    columns: [
      "序号",
      "通知单编号",
      "事由",
      "签发日期",
      "发文对象",
      "抄送单位",
      "监理复查人",
      "复查结论",
      "通知单及回复单",
    ],
    rows: [
      [
        "1",
        "202603051432",
        "演示-质量通知事由（测试）",
        "2026.03.06",
        "测试-施工单位（演示）",
        "测试-建设单位（演示）",
        "测试-专监（演示）",
        "演示-已整改（测试）",
        "待接入",
      ],
    ],
  },
  contractor_personnel: {
    columns: [
      "序号",
      "所属单位",
      "岗位名称",
      "姓名",
      "电话号码",
      "身份证号",
      "证书名称",
      "证书编号",
      "有效期至",
      "报审时间",
      "离场时间",
      "累计在场时间（天）",
    ],
    rows: [
      [
        "1",
        "测试-施工单位（演示）",
        "监理员",
        "测试-人员甲（演示）",
        "19900000001",
        "110101199001011234",
        "演示-证书（测试）",
        "ZS-001",
        "2027.01.01",
        "2026.03.01",
        "2026.03.05",
        "5",
      ],
    ],
  },
  nonconformity: {
    columns: [
      "序号",
      "不合格项类型",
      "不合格项",
      "检查日期",
      "整改日期",
      "监理复查人",
      "监理复查结论",
      "处理是否通过",
    ],
    rows: [
      [
        "1",
        "巡视检查（安全） 2026.10.13",
        "演示-不合格项内容（测试）",
        "2026.10.13",
        "2026.10.14",
        "测试-总监（演示）",
        "演示-已整改（测试）",
        "是",
      ],
    ],
  },
}

interface ApiHarness {
  readonly api: LedgersApi
  readonly list: ReturnType<typeof vi.fn>
  readonly listRecords: ReturnType<typeof vi.fn>
  readonly recordExport: ReturnType<typeof vi.fn>
}

function createApi(): ApiHarness {
  const list = vi.fn().mockResolvedValue({ ok: true, data: { items: CARDS } satisfies LedgerList })
  const listRecords = vi.fn().mockImplementation(
    async (params: LedgerRecordsParams): Promise<LedgersResult<LedgerRecordsResponse>> => {
      const table = TABLE_DATA[params.code]
      if (table !== undefined) {
        const start = (params.page - 1) * params.pageSize
        return {
          ok: true,
          data: {
            columns: table.columns,
            rows: table.rows.slice(start, start + params.pageSize),
            total: table.rows.length,
            page: params.page,
            pageSize: params.pageSize,
            projectName: "测试-项目甲（演示）",
          },
        }
      }
      const filtered = RECORDS.filter(
        (record) =>
          record.groupCode === CARDS.find((card) => card.code === params.code)?.groupCode &&
          (params.subType === undefined || record.subType === params.subType) &&
          (params.status === undefined || record.status === params.status),
      )
      const start = (params.page - 1) * params.pageSize
      return {
        ok: true,
        data: {
          items: filtered.slice(start, start + params.pageSize),
          total: filtered.length,
          page: params.page,
          pageSize: params.pageSize,
        } satisfies LedgerRecordsList,
      }
    },
  )
  const recordExport = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { downloadCount: 11 } satisfies LedgerExportResult })
  return {
    api: { list, listRecords, recordExport },
    list,
    listRecords,
    recordExport,
  }
}

const FILE: ArchiveFileItem = {
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  folderCode: "f248",
  fileName: "演示-台账文件（测试）",
  originalName: "演示-台账文件（测试）.pdf",
  extension: "pdf",
  mimeType: "application/pdf",
  sizeBytes: 32,
  publication: "public",
  keywords: ["演示"],
  uploadedByUserId: "u-plain",
  uploadedByName: "测试-专监（演示）",
  uploadedAt: "2026-03-01T02:00:00.000Z",
  downloadCount: 0,
  canDelete: false,
}

interface ArchiveHarness {
  readonly api: ArchiveApi
  readonly listFiles: ReturnType<typeof vi.fn>
  readonly upload: ReturnType<typeof vi.fn>
}

function createArchiveApi(): ArchiveHarness {
  const listFiles = vi.fn().mockResolvedValue({
    ok: true,
    data: { items: [FILE], total: 1, page: 1, pageSize: 20 },
  })
  const upload = vi.fn().mockResolvedValue({ ok: true, data: FILE })
  return {
    listFiles,
    upload,
    api: {
      listFolders: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          folders: [
            {
              code: "f241",
              name: "自编类",
              count: 0,
              children: [{ code: "f248", name: "工作联系单台账", count: 0 }],
            },
          ],
        },
      }),
      listFiles,
      upload,
      download: vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) }),
      preview: vi.fn().mockResolvedValue({ ok: true, blob: new Blob(["演示"]) }),
      batchDownload: vi.fn(),
      remove: vi.fn().mockResolvedValue({ ok: true, data: null }),
    },
  }
}

function renderPage(
  permissions: ReadonlySet<string> = FULL_PERMISSIONS,
  harness: ApiHarness = createApi(),
  archive: ArchiveHarness = createArchiveApi(),
) {
  render(
    <LedgerPage
      projectId="demo-pid-001"
      permissions={permissions}
      api={harness.api}
      archiveApi={archive.api}
    />,
  )
  return { harness, archive }
}

async function openCard(name: string): Promise<void> {
  await waitFor(() => {
    expect(screen.getByRole("button", { name: new RegExp(name) })).toBeInTheDocument()
  })
  const user = userEvent.setup()
  await user.click(screen.getByRole("button", { name: new RegExp(name) }))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("LedgerPage 台账查询页", () => {
  it("卡片 33 张、名称/最近更新/计数显示、事件提醒与 pending 标签；0 显示 0", async () => {
    renderPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /工作联系单台账/ })).toBeInTheDocument()
    })
    const grid = screen.getByLabelText("台账卡片")
    expect(within(grid).getAllByRole("button")).toHaveLength(33)

    const contact = screen.getByRole("button", { name: /工作联系单台账/ })
    expect(contact).toHaveTextContent("最近更新：2026-07-01 10:00")
    expect(contact).toHaveTextContent("纳入记录：3 条 · 可见文件：2 个")
    expect(contact).toHaveTextContent("下载量：10")

    const meeting = screen.getByRole("button", { name: /会议台账/ })
    expect(meeting).toHaveTextContent("最近更新：暂无")
    expect(meeting).toHaveTextContent("下载量：0")

    const reminder = screen.getByRole("button", { name: /不合格项（质量\/安全）处理台账/ })
    expect(within(reminder).getByText("事件提醒")).toBeInTheDocument()
    expect(within(reminder).queryByText("汇总待接入")).not.toBeInTheDocument()
    expect(reminder).toHaveTextContent("纳入记录：5 条")

    const pending = screen.getByRole("button", { name: /演示-待接入台账（测试）/ })
    expect(within(pending).getByText("汇总待接入")).toBeInTheDocument()
  })

  it("详情列自动生成：会议三子类型页签、子类型列、整数 0 原样显示、查看弹明细", async () => {
    renderPage()
    await openCard("会议台账")

    expect(screen.getByRole("heading", { level: 2, name: "会议台账" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "台账查询" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "第一次工地会议" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "监理例会" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "专题会议" })).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByText("演示-第一次会议地点（测试）")).toBeInTheDocument()
    })
    expect(screen.getByRole("columnheader", { name: "记录日期" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "子类型" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "会议地点" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "填写人" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "状态" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "审批时间" })).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole("tab", { name: "监理例会" }))
    await waitFor(() => {
      expect(screen.getByText("演示-例会地点（测试）")).toBeInTheDocument()
    })
    const regularRow = screen.getByText("演示-例会地点（测试）").closest("tr")
    expect(regularRow).not.toBeNull()
    expect(within(regularRow as HTMLElement).getAllByText("监理例会")).toHaveLength(2)
    expect(within(regularRow as HTMLElement).getByText("0")).toBeInTheDocument()
    expect(within(regularRow as HTMLElement).getByText("已通过")).toBeInTheDocument()

    await user.click(within(regularRow as HTMLElement).getByRole("button", { name: "查看" }))
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByText("记录日期：2026-03-02")).toBeInTheDocument()
    expect(within(dialog).getByText("演示-例会内容（测试）")).toBeInTheDocument()
  })

  it("旁站两子类型页签，布尔显示是/否；查询条件按状态与日期传给接口", async () => {
    const { harness } = renderPage()
    await openCard("旁站记录台账")

    await waitFor(() => {
      expect(screen.getByText("演示-旁站部位（测试）")).toBeInTheDocument()
    })
    const qualityRow = screen.getByText("演示-旁站部位（测试）").closest("tr")
    expect(within(qualityRow as HTMLElement).getByText("是")).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole("tab", { name: "安全旁站" }))
    await waitFor(() => {
      expect(screen.getByText("演示-安全旁站部位（测试）")).toBeInTheDocument()
    })
    const safetyRow = screen.getByText("演示-安全旁站部位（测试）").closest("tr")
    expect(within(safetyRow as HTMLElement).getByText("否")).toBeInTheDocument()
    expect(within(safetyRow as HTMLElement).getByText("已退回")).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-03-01" } })
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-03-03" } })
    await user.click(screen.getByRole("combobox", { name: "状态" }))
    await user.click(await screen.findByRole("option", { name: "已退回" }))
    await user.click(screen.getByRole("button", { name: "查询" }))
    await waitFor(() => {
      expect(harness.listRecords).toHaveBeenLastCalledWith(
        expect.objectContaining({
          code: "side_station",
          subType: "safety",
          from: "2026-03-01",
          to: "2026-03-03",
          status: "returned",
          page: 1,
        }),
      )
    })

    fireEvent.click(screen.getByRole("button", { name: "重置" }))
    await waitFor(() => {
      expect(harness.listRecords).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: "", to: "", page: 1 }),
      )
    })
    expect(harness.listRecords.mock.calls.at(-1)?.[0]).not.toHaveProperty("status")
  })

  it("表格字段折叠为一列文字，CSV 带 BOM/表头/转义并调用导出接口", async () => {
    const createObjectURL = vi.fn((_blob: Blob) => "blob:演示")
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true })
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    const { harness } = renderPage()
    await openCard("周检、专项、外部检查台账")

    await waitFor(() => {
      expect(screen.getByText(/演示-问题描述一（测试）/)).toBeInTheDocument()
    })
    const cell = screen.getByText(/演示-问题描述一（测试）/).closest("td")
    expect(cell).not.toBeNull()
    expect(cell).toHaveTextContent(
      "问题描述：演示-问题描述一（测试）；整改要求：立即整改；责任单位：测试-施工单位（演示）",
    )
    expect(cell?.textContent).toContain(
      "问题描述：演示-问题描述二,含逗号（测试）；整改要求：需\"复核\"；责任单位：测试-施工单位（演示）",
    )

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "导出 CSV" }))
    await waitFor(() => {
      expect(harness.recordExport).toHaveBeenCalledWith("demo-pid-001", "check")
    })
    expect(harness.listRecords).toHaveBeenCalledWith(
      expect.objectContaining({ code: "check", page: 1, pageSize: 200 }),
    )
    expect(anchorClick).toHaveBeenCalledTimes(1)
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob
    const content = await blob.text()
    expect(content.startsWith("记录日期,")).toBe(true)
    expect(content.split("\r\n")[0]).toContain("记录日期,子类型,检查主题")
    expect(content.split("\r\n")[0]).toContain("检查问题")
    expect(content).toContain('"问题描述：演示-问题描述一')
    expect(content).toContain("问题描述：演示-问题描述二,含逗号（测试）")

    const subtype = findRecordSubType("check", "periodic")
    expect(subtype).not.toBeUndefined()
    const columns = buildLedgerDisplayColumns(
      subtype!,
      { periodic: "周期检查" },
      true,
    )
    const checkRecord = RECORDS.find((record) => record.subType === "periodic")
    expect(checkRecord).toBeDefined()
    const csv = buildLedgerCsv(
      columns.map((column) => column.header),
      [checkRecord!].map((record) => columns.map((column) => column.value(record))),
    )
    expect(csv.startsWith("\uFEFF记录日期,子类型,")).toBe(true)
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv).toContain('需""复核""')

    const tableField = subtype!.fields.find((field) => field.type === "table")
    expect(tableField?.type).toBe("table")
    if (tableField?.type === "table") {
      expect(foldTableField(tableField, [])).toBe("—")
    }
    expect(escapeCsvCell("演示,含逗号")).toBe('"演示,含逗号"')
    expect(escapeCsvCell('演示"引号"')).toBe('"演示""引号"""')
    expect(escapeCsvCell("演示\n换行")).toBe('"演示\n换行"')
    expect(ledgerCsvFileName("工作联系单台账", new Date("2026-11-30T16:30:00Z"))).toBe(
      "工作联系单台账-20261201.csv",
    )
  })

  it("报验记录详情：单子类型无页签，下拉显示中文、小数 0 与布尔中文", async () => {
    renderPage()
    await openCard("材料、构配件、设备进场报验台账")

    await waitFor(() => {
      expect(screen.getByText("演示-钢筋（测试）")).toBeInTheDocument()
    })
    expect(screen.queryByRole("tablist", { name: "子类型" })).not.toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "类型" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "数量" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "是否满足设计要求" })).toBeInTheDocument()
    const row = screen.getByText("演示-钢筋（测试）").closest("tr")
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText("材料")).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText("0")).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText("否")).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText("是")).toBeInTheDocument()
  })

  it("pending 台账显示待接入原因，不查汇总记录；文件区照常", async () => {
    const { harness } = renderPage()
    await openCard("演示-待接入台账（测试）")

    expect(screen.getByText("汇总数据待接入：立达口径未获取（测试）")).toBeInTheDocument()
    expect(screen.getByLabelText("台账文件")).toBeInTheDocument()
    expect(harness.listRecords).not.toHaveBeenCalled()
  })

  it("文件区按 archive.view 显隐、上传按钮按 archive.upload 显隐，上传默认选中当前台账目录", async () => {
    const { archive } = renderPage()
    await openCard("工作联系单台账")

    await waitFor(() => {
      expect(screen.getByText("演示-台账文件（测试）")).toBeInTheDocument()
    })
    expect(archive.listFiles).toHaveBeenLastCalledWith(
      expect.objectContaining({ folder: "f248", page: 1 }),
    )
    const fileRow = screen.getByText("演示-台账文件（测试）").closest("tr")
    expect(within(fileRow as HTMLElement).getByText("0")).toBeInTheDocument()
    expect(within(fileRow as HTMLElement).getByText("公开")).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "上传资料" }))
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "归档路径 第 1 级" })).toHaveTextContent("自编类")
    expect(screen.getByRole("combobox", { name: "归档路径 第 2 级" })).toHaveTextContent(
      "工作联系单台账",
    )
    await user.click(screen.getByRole("button", { name: "取消" }))
  })

  it("没有 archive.view 时整块文件区不显示，也不请求文件列表", async () => {
    const { archive } = renderPage(LEDGER_ONLY)
    await openCard("工作联系单台账")

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: "工作联系单台账" })).toBeInTheDocument()
    })
    expect(screen.queryByLabelText("台账文件")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "上传资料" })).not.toBeInTheDocument()
    expect(archive.listFiles).not.toHaveBeenCalled()
  })

  it("有 archive.view 但没有 archive.upload 时文件区可见、上传按钮不显示", async () => {
    renderPage(NO_UPLOAD)
    await openCard("工作联系单台账")
    await waitFor(() => {
      expect(screen.getByText("演示-台账文件（测试）")).toBeInTheDocument()
    })
    expect(screen.queryByRole("button", { name: "上传资料" })).not.toBeInTheDocument()
  })

  it("F-62 通知单台账按返回列渲染，状态筛选隐藏，通知单及回复单显示待接入", async () => {
    const { harness } = renderPage()
    await openCard("质量通知单台账")

    await waitFor(() => {
      expect(screen.getByText("演示-质量通知事由（测试）")).toBeInTheDocument()
    })
    expect(screen.getByRole("columnheader", { name: "通知单编号" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "监理复查人" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "通知单及回复单" })).toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: "状态" })).not.toBeInTheDocument()

    const row = screen.getByText("演示-质量通知事由（测试）").closest("tr")
    expect(within(row as HTMLElement).getByText("待接入")).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText("202603051432")).toBeInTheDocument()

    const lastCall = harness.listRecords.mock.calls.at(-1)?.[0]
    expect(lastCall).toMatchObject({ code: "quality_notice", page: 1 })
    expect(lastCall).not.toHaveProperty("status")
    expect(lastCall).not.toHaveProperty("subType")
  })

  it("F-62 人员台账导出 CSV：标题行、工程名称行、逐字列名并防公式注入", async () => {
    const createObjectURL = vi.fn((_blob: Blob) => "blob:演示")
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true })
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    const { harness } = renderPage()
    await openCard("施工单位人员台账")

    await waitFor(() => {
      expect(screen.getByText("测试-人员甲（演示）")).toBeInTheDocument()
    })
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "导出 CSV" }))
    await waitFor(() => {
      expect(harness.recordExport).toHaveBeenCalledWith("demo-pid-001", "contractor_personnel")
    })
    expect(anchorClick).toHaveBeenCalledTimes(1)
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob
    const lines = (await blob.text()).split("\r\n")
    expect(lines[0]).toBe("施工单位人员台账")
    expect(lines[1]).toBe("工程名称,测试-项目甲（演示）")
    expect(lines[2]).toContain("序号,所属单位,岗位名称,姓名,电话号码,身份证号")
    expect(lines[2]).toContain("累计在场时间（天）")
    expect(lines[3]).toContain("测试-人员甲（演示）")

    const injected = buildLedgerTableCsv("标题", "测试-项目（演示）", ["列"], [
      ["=1+1", "+2", "-3+SUM(A1)", "@x"],
    ])
    expect(injected.charCodeAt(0)).toBe(0xfeff)
    expect(injected).toContain("'=1+1")
    expect(injected).toContain("'+2")
    expect(injected).toContain("'-3")
    expect(injected).toContain("'@x")
  })

  it("F-66 不合格项台账按 8 列渲染，导出 CSV 标题行与「项目名称」行逐字一致", async () => {
    const createObjectURL = vi.fn((_blob: Blob) => "blob:演示")
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true })
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    const { harness } = renderPage()
    await openCard("不合格项（质量/安全）处理台账")

    await waitFor(() => {
      expect(screen.getByText("演示-不合格项内容（测试）")).toBeInTheDocument()
    })
    for (const header of [
      "序号",
      "不合格项类型",
      "不合格项",
      "检查日期",
      "整改日期",
      "监理复查人",
      "监理复查结论",
      "处理是否通过",
    ]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument()
    }
    expect(screen.queryByRole("combobox", { name: "状态" })).not.toBeInTheDocument()
    const lastCall = harness.listRecords.mock.calls.at(-1)?.[0]
    expect(lastCall).toMatchObject({ code: "nonconformity", page: 1 })
    expect(lastCall).not.toHaveProperty("status")
    expect(lastCall).not.toHaveProperty("subType")

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "导出 CSV" }))
    await waitFor(() => {
      expect(harness.recordExport).toHaveBeenCalledWith("demo-pid-001", "nonconformity")
    })
    expect(anchorClick).toHaveBeenCalledTimes(1)
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob
    const lines = (await blob.text()).split("\r\n")
    expect(lines[0]).toBe("不合格项（质量/安全）处理台账（事件提醒）")
    expect(lines[1]).toBe("项目名称,测试-项目甲（演示）")
    expect(lines[2]).toBe(
      "序号,不合格项类型,不合格项,检查日期,整改日期,监理复查人,监理复查结论,处理是否通过",
    )
    expect(lines[3]).toContain("巡视检查（安全） 2026.10.13")
    expect(lines[3]).toContain("2026.10.13")
    expect(lines[3]).toContain("是")
  })
})