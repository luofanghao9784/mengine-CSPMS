import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { WeatherPrompt } from "./weather-prompt"
import type { ProjectHomeApi, WeatherToday } from "./types"

const PROJECT_ID = "demo-pid-001"
const CAN_CREATE = new Set(["project.home.view", "project.record.create"])
const READ_ONLY = new Set(["project.home.view"])

function createApi(today: WeatherToday): {
  readonly api: ProjectHomeApi
  readonly getTodayWeather: ReturnType<typeof vi.fn>
  readonly createWeather: ReturnType<typeof vi.fn>
} {
  const getTodayWeather = vi.fn(async () => ({ ok: true as const, data: today }))
  const createWeather = vi.fn(async () => ({
    ok: true as const,
    data: {
      id: "w2",
      recordDate: "2026-03-02",
      weather: "晴",
      windPower: 3,
      maximumTemperature: "25.0",
      minimumTemperature: "18.0",
    },
  }))
  const api: ProjectHomeApi = {
    getHome: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    getProfile: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    saveProfile: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    updateProgressRatio: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    listWeather: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    getTodayWeather,
    createWeather,
    updateWeather: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    uploadPhoto: vi.fn(async () => ({ ok: false as const, error: { message: "不应调用" } })),
    loadPhoto: vi.fn(async () => null),
  }
  return { api, getTodayWeather, createWeather }
}

describe("WeatherPrompt", () => {
  it("本日未填时弹出天气填写框，提交四个字段", async () => {
    const { api, getTodayWeather, createWeather } = createApi({ filled: false, record: null })
    render(<WeatherPrompt projectId={PROJECT_ID} permissions={CAN_CREATE} api={api} />)

    const dialog = await screen.findByRole("dialog", { name: "填写天气" })
    expect(getTodayWeather).toHaveBeenCalledWith(PROJECT_ID)
    const fields = within(dialog)
    expect(fields.getByLabelText(/天气/u)).toBeInTheDocument()
    expect(fields.getByLabelText(/风力（单位：级）/u)).toBeInTheDocument()
    expect(fields.getByLabelText(/最高温度/u)).toBeInTheDocument()
    expect(fields.getByLabelText(/最低温度/u)).toBeInTheDocument()

    await userEvent.click(fields.getByLabelText(/天气/u))
    await userEvent.click(await screen.findByRole("option", { name: "晴" }))
    await userEvent.type(fields.getByLabelText(/风力（单位：级）/u), "3")
    await userEvent.type(fields.getByLabelText(/最高温度/u), "25")
    await userEvent.type(fields.getByLabelText(/最低温度/u), "18")
    await userEvent.click(fields.getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(createWeather).toHaveBeenCalledWith(PROJECT_ID, {
        weather: "晴",
        windPower: 3,
        maximumTemperature: 25,
        minimumTemperature: 18,
      })
    })
  })

  it("本日已填不弹", async () => {
    const { api, getTodayWeather } = createApi({
      filled: true,
      record: {
        id: "w1",
        recordDate: "2026-03-02",
        weather: "阴",
        windPower: 2,
        maximumTemperature: "20.0",
        minimumTemperature: "15.0",
      },
    })
    render(<WeatherPrompt projectId={PROJECT_ID} permissions={CAN_CREATE} api={api} />)

    await waitFor(() => {
      expect(getTodayWeather).toHaveBeenCalledTimes(1)
    })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("没有 record.create 不请求也不弹", async () => {
    const { api, getTodayWeather } = createApi({ filled: false, record: null })
    render(<WeatherPrompt projectId={PROJECT_ID} permissions={READ_ONLY} api={api} />)

    expect(getTodayWeather).not.toHaveBeenCalled()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })
})

