import { render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import type { DailyRecordsApi } from "./types"

const PROJECT_ID = "demo-pid-001"

function dailyApi(): DailyRecordsApi {
  return {
    list: vi.fn(async () => ({
      ok: true as const,
      data: { items: [], total: 0, page: 1, pageSize: 10 },
    })),
    create: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    update: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    batchDelete: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
  }
}

describe("每日记录页的天气交互", () => {
  it.each([true, false])("记录列表正常加载且不再弹出天气表单，填报权限为 %s", async (canCreate) => {
    const permissions = new Set(["project.record.view"])
    if (canCreate) permissions.add("project.record.create")
    const api = dailyApi()
    render(<DailyRecordsPage projectId={PROJECT_ID} permissions={permissions} api={api} />)
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("dialog", { name: "填写天气" })).not.toBeInTheDocument()
    expect(screen.queryByRole("dialog", { name: "修改天气" })).not.toBeInTheDocument()
  })
})
