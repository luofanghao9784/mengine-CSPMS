import { render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defaultProjectHomeApi } from "./project-home-api"
import { ProjectWeatherProvider, useProjectWeather } from "./project-weather"

function CurrentWeather() {
  const weather = useProjectWeather()
  return <output>{weather?.record?.weather}</output>
}

function fixture(needsLocation: boolean) {
  const getTodayWeather = vi.fn(async () => ({
    ok: true as const, data: { date: "2026-03-02", filled: false, needsLocation, record: null },
  }))
  const refreshWeather = vi.fn(async () => ({
    ok: true as const,
    data: { record: {
      id: "测试-天气", recordDate: "2026-03-02", weather: "多云", windPower: 2,
      maximumTemperature: "23.1", minimumTemperature: "12.0",
    } },
  }))
  const locate = vi.fn()
  vi.stubGlobal("isSecureContext", true)
  vi.stubGlobal("navigator", Object.create(navigator, {
    geolocation: { value: { getCurrentPosition: locate } },
  }))
  const api = { ...defaultProjectHomeApi, getTodayWeather, refreshWeather }
  const page = (projectId: string, enabled = true) => (
    <ProjectWeatherProvider projectId={projectId} enabled={enabled} api={api}>
      <CurrentWeather />
    </ProjectWeatherProvider>
  )
  return { getTodayWeather, refreshWeather, locate, page }
}

afterEach(() => vi.unstubAllGlobals())

describe("项目当日天气", () => {
  it("首个有效定位只传两位小数，直接显示天气，无须表单或保存", async () => {
    const { refreshWeather, locate, page } = fixture(true)
    locate.mockImplementation((success) => success({ coords: { latitude: 31.23456, longitude: 121.47567 } }))
    render(page("测试-甲"))
    expect(await screen.findByText("多云")).toBeInTheDocument()
    expect(locate).toHaveBeenCalledTimes(1)
    expect(refreshWeather).toHaveBeenCalledWith("测试-甲", {
      date: "2026-03-02", manual: false, location: { latitude: 31.23, longitude: 121.48 },
    }, expect.any(AbortSignal))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("当天已有位置时即使尚未到六点也不会再次定位", async () => {
    const { getTodayWeather, refreshWeather, locate, page } = fixture(false)
    render(page("测试-甲"))
    await waitFor(() => expect(getTodayWeather).toHaveBeenCalledTimes(1))
    expect(locate).not.toHaveBeenCalled()
    expect(refreshWeather).not.toHaveBeenCalled()
  })

  it("只读成员不发起天气请求，旧项目定位迟到也不能写入", async () => {
    const { getTodayWeather, refreshWeather, locate, page } = fixture(true)
    const view = render(page("测试-乙", false))
    expect(getTodayWeather).not.toHaveBeenCalled()
    view.rerender(page("测试-甲"))
    await waitFor(() => expect(locate).toHaveBeenCalledTimes(1))
    view.rerender(page("测试-乙", false))
    locate.mock.calls[0]?.[0]({ coords: { latitude: 31, longitude: 121 } })
    await Promise.resolve()
    expect(refreshWeather).not.toHaveBeenCalled()
  })
})
