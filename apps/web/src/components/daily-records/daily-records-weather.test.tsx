import { render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { DailyRecordsPage } from "./daily-records-page"
import type { DailyRecordsApi } from "./types"
import type { ProjectHomeApi, WeatherToday } from "@/components/project-home/types"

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

function weatherApi(today: WeatherToday): ProjectHomeApi {
  return {
    getHome: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    getProfile: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    saveProfile: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    updateProgressRatio: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    listWeather: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    getTodayWeather: vi.fn(async () => ({ ok: true as const, data: today })),
    createWeather: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    updateWeather: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    uploadPhoto: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    loadPhoto: vi.fn(async () => null),
  }
}

describe("每日记录页的本日天气提醒", () => {
  it("本日未填且有 record.create 时弹出；已填不弹", async () => {
    const permissions = new Set(["project.record.view", "project.record.create"])
    const { unmount } = render(
      <DailyRecordsPage
        projectId={PROJECT_ID}
        permissions={permissions}
        api={dailyApi()}
        weatherApi={weatherApi({ filled: false, record: null })}
      />,
    )
    expect(await screen.findByRole("dialog", { name: "填写天气" })).toBeInTheDocument()
    unmount()

    render(
      <DailyRecordsPage
        projectId={PROJECT_ID}
        permissions={permissions}
        api={dailyApi()}
        weatherApi={weatherApi({
          filled: true,
          record: {
            id: "w1",
            recordDate: "2026-03-02",
            weather: "晴",
            windPower: 3,
            maximumTemperature: "25.0",
            minimumTemperature: "18.0",
          },
        })}
      />,
    )
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "填写天气" })).not.toBeInTheDocument()
    })
  })
})