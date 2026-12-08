import { useState } from "react"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/api/errors"
import {
  listCompanyPartyRegions,
  type PartyRegionChildrenResponse,
  type PartyRegionOption,
} from "@/lib/api/parties"

import { AuthorityRegionField } from "./authority-region-field"

vi.mock("@/lib/api/parties", () => ({
  listCompanyPartyRegions: vi.fn(),
}))

const REGION_OPTIONS: Record<string, PartyRegionOption[]> = {
  "11": [{ code: "1101", name: "市辖区", hasChildren: true }],
  "1101": [{ code: "110101", name: "东城区", hasChildren: false }],
  "52": [{ code: "5201", name: "贵阳市", hasChildren: true }],
  "5201": [{ code: "520102", name: "南明区", hasChildren: false }],
}
const PROVINCES: PartyRegionOption[] = [
  { code: "11", name: "北京市", hasChildren: true },
  { code: "52", name: "贵州省", hasChildren: true },
]

function regionResult(items: PartyRegionOption[]): PartyRegionChildrenResponse {
  return {
    meta: { version: "2023（测试）", source: "国家统计局（测试）" },
    items,
  }
}

function Harness({
  initial = [],
  legacyText,
  onValueChange,
}: {
  initial?: string[]
  legacyText?: string | null
  onValueChange?: (codes: string[]) => void
}) {
  const [value, setValue] = useState<string[]>(initial)
  return (
    <AuthorityRegionField
      value={value}
      legacyText={legacyText}
      onChange={(codes) => {
        onValueChange?.(codes)
        setValue(codes)
      }}
    />
  )
}

beforeEach(() => {
  vi.mocked(listCompanyPartyRegions).mockImplementation(async (parent) => ({
    ok: true,
    data: regionResult(parent === undefined ? PROVINCES : (REGION_OPTIONS[parent] ?? [])),
  }))
})

describe("F-97-10 主管部门地区级联", () => {
  it("逐级选择省/市/区，每级选项来自对应 parent", async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const province = screen.getByRole("combobox", { name: "地区 省级" })
    await waitFor(() => expect(province).not.toBeDisabled())
    await user.click(province)
    await user.click(await screen.findByRole("option", { name: "北京市" }))
    expect(province).toHaveTextContent("北京市")

    const city = screen.getByRole("combobox", { name: "地区 市级" })
    await waitFor(() => expect(city).not.toBeDisabled())
    await user.click(city)
    await user.click(await screen.findByRole("option", { name: "市辖区" }))

    const district = screen.getByRole("combobox", { name: "地区 区级" })
    await waitFor(() => expect(district).not.toBeDisabled())
    await user.click(district)
    await user.click(await screen.findByRole("option", { name: "东城区" }))

    expect(screen.getByText("已选地区：北京市 / 市辖区 / 东城区")).toBeInTheDocument()
    expect(listCompanyPartyRegions).toHaveBeenCalledWith(undefined, expect.any(AbortSignal))
    expect(listCompanyPartyRegions).toHaveBeenCalledWith("11", expect.any(AbortSignal))
    expect(listCompanyPartyRegions).toHaveBeenCalledWith("1101", expect.any(AbortSignal))
  })

  it("换上级清空下级，只保留新省级路径", async () => {
    const user = userEvent.setup()
    render(<Harness initial={["11", "1101", "110101"]} />)

    const province = screen.getByRole("combobox", { name: "地区 省级" })
    await waitFor(() => expect(province).toHaveTextContent("北京市"))
    await user.click(province)
    await user.click(await screen.findByRole("option", { name: "贵州省" }))

    expect(screen.getByText("已选地区：贵州省")).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "地区 市级" })).toHaveTextContent(
        "请选择城市",
      )
    })
  })

  it("重选已选中的原省/市/区不触发修改，路径保持不变", async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    render(<Harness initial={["52", "5201", "520102"]} onValueChange={onValueChange} />)

    expect(await screen.findByText("已选地区：贵州省 / 贵阳市 / 南明区")).toBeInTheDocument()

    const province = screen.getByRole("combobox", { name: "地区 省级" })
    await waitFor(() => expect(province).toHaveTextContent("贵州省"))
    await user.click(province)
    await user.click(await screen.findByRole("option", { name: "贵州省" }))

    const city = screen.getByRole("combobox", { name: "地区 市级" })
    await waitFor(() => expect(city).toHaveTextContent("贵阳市"))
    await user.click(city)
    await user.click(await screen.findByRole("option", { name: "贵阳市" }))

    const district = screen.getByRole("combobox", { name: "地区 区级" })
    await waitFor(() => expect(district).toHaveTextContent("南明区"))
    await user.click(district)
    await user.click(await screen.findByRole("option", { name: "南明区" }))

    expect(screen.getByText("已选地区：贵州省 / 贵阳市 / 南明区")).toBeInTheDocument()
    expect(onValueChange).not.toHaveBeenCalled()
  })

  it("清空按钮清掉整条路径并禁用自身", async () => {
    const user = userEvent.setup()
    render(<Harness initial={["11", "1101"]} />)

    await screen.findByText("已选地区：北京市 / 市辖区")
    await user.click(screen.getByRole("button", { name: "清空" }))

    expect(screen.queryByText(/已选地区：/)).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "清空" })).toBeDisabled()
  })

  it("加载失败显示明确提示，重试后恢复选项", async () => {
    const user = userEvent.setup()
    vi.mocked(listCompanyPartyRegions).mockResolvedValueOnce({
      ok: false,
      error: new ApiError("网络不可用", {
        code: "UNKNOWN",
        status: 0,
        requestId: "req-region-error",
      }),
    })
    render(<Harness />)

    expect(await screen.findByText(/省级地区加载失败/)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "重试" }))

    const province = screen.getByRole("combobox", { name: "地区 省级" })
    await waitFor(() => expect(province).not.toBeDisabled())
    await user.click(province)
    expect(await screen.findByRole("option", { name: "北京市" })).toBeInTheDocument()
  })

  it("空态有明确提示，不白屏", async () => {
    vi.mocked(listCompanyPartyRegions).mockResolvedValue({
      ok: true,
      data: regionResult([]),
    })
    render(<Harness />)

    expect(await screen.findByText("暂无省级地区数据。")).toBeInTheDocument()
  })

  it("加载中在触发器展示加载提示", async () => {
    let resolveLoad!: (value: Awaited<ReturnType<typeof listCompanyPartyRegions>>) => void
    vi.mocked(listCompanyPartyRegions).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve
        }),
    )
    render(<Harness />)

    expect(screen.getByRole("combobox", { name: "地区 省级" })).toHaveTextContent("加载中…")
    resolveLoad({ ok: true, data: regionResult(PROVINCES) })
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "地区 省级" })).toHaveTextContent(
        "请选择省份",
      )
    })
  })

  it("旧地区文本以只读提示展示，不是可编辑输入", async () => {
    render(<Harness legacyText="演示省/演示市/演示区" />)

    expect(
      screen.getByText("原地区文本：演示省/演示市/演示区（只读，保存不会修改）"),
    ).toBeInTheDocument()
    expect(screen.queryByDisplayValue("演示省/演示市/演示区")).not.toBeInTheDocument()
  })

  it("省级已有省值时只请求省份列表", async () => {
    const loadRegions = vi.fn(listCompanyPartyRegions)
    render(<AuthorityRegionField fixedLevel={1} value={["11"]} loadRegions={loadRegions} onChange={vi.fn()} />)

    expect(await screen.findByText("已选地区：北京市")).toBeInTheDocument()
    expect(screen.getByText("须选择到省级；换上级会清空下级。")).toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: "地区 市级" })).not.toBeInTheDocument()
    expect(loadRegions).toHaveBeenCalledExactlyOnceWith(undefined, expect.any(AbortSignal))
  })

  it("市级已有省市值时只请求省市列表，旧区级值显示代码", async () => {
    const loadRegions = vi.fn(listCompanyPartyRegions)
    render(
      <AuthorityRegionField
        fixedLevel={2}
        value={["11", "1101", "110101"]}
        loadRegions={loadRegions}
        onChange={vi.fn()}
      />,
    )

    expect(await screen.findByText("已选地区：北京市 / 市辖区 / 110101")).toBeInTheDocument()
    expect(screen.getByText("须选择到市级；换上级会清空下级。")).toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: "地区 区级" })).not.toBeInTheDocument()
    expect(loadRegions.mock.calls.map(([parent]) => parent)).toEqual([undefined, "11"])
  })
})
