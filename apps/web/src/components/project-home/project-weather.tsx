import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"

import { defaultProjectHomeApi } from "./project-home-api"
import type { ProjectHomeApi, WeatherRecord, WeatherRefresh } from "./types"

interface WeatherState {
  date: string
  record: WeatherRecord | null
  busy: boolean
  error: string
  refresh: () => void
}

const WeatherContext = createContext<WeatherState | null>(null)

export function useProjectWeather() {
  return useContext(WeatherContext)
}

function locate(): Promise<WeatherRefresh["location"]> {
  return new Promise((resolve) => {
    if (!window.isSecureContext || !navigator.geolocation) return resolve(undefined)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({
        latitude: Number(coords.latitude.toFixed(2)), // lanyun-ui-check-ignore 天气定位精度
        longitude: Number(coords.longitude.toFixed(2)), // lanyun-ui-check-ignore 天气定位精度
      }),
      () => resolve(undefined),
      { timeout: 10000, maximumAge: 0 },
    )
  })
}

/** 挂在项目工作区，切换业务页不会重复定位，切换项目后丢弃旧响应。 */
export function ProjectWeatherProvider({ projectId, enabled, api = defaultProjectHomeApi, children }: {
  projectId: string
  enabled: boolean
  api?: ProjectHomeApi
  children: ReactNode
}) {
  const [record, setRecord] = useState<WeatherRecord | null>(null)
  const [date, setDate] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const manual = useRef<() => void>(() => undefined)

  useEffect(() => {
    setRecord(null)
    setDate("")
    setError("")
    setBusy(false)
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    let loading = false
    let attempted = ""
    let timer: number | undefined

    async function sync(explicit: boolean) {
      if (loading || signal.aborted || document.visibilityState === "hidden") return
      loading = true
      if (explicit) {
        setBusy(true)
        setError("")
      }
      try {
        const today = await api.getTodayWeather(projectId, signal)
        if (signal.aborted) return
        if (!today.ok) {
          if (explicit) setError(today.error.message)
          return
        }
        const { date, needsLocation, record } = today.data
        setDate(date)
        setRecord(record)
        window.clearTimeout(timer)
        // 六点后只重读服务端结果。页面过夜时等用户再次进入，不在零点主动定位。
        const six = Date.parse(date + "T06:00:00+08:00")
        if (Date.now() < six) timer = window.setTimeout(onVisible, six + 10000 - Date.now())
        if (!explicit && (!needsLocation || attempted === date)) return
        setBusy(true)
        attempted = date
        const input: WeatherRefresh = { date, manual: explicit }
        const location = needsLocation ? await locate() : undefined
        if (signal.aborted) return
        if (needsLocation && !location) {
          if (explicit) setError("未取得今日位置，请允许定位后再更新")
          return
        }
        const result = await api.refreshWeather(projectId, location ? { ...input, location } : input, signal)
        if (signal.aborted) return
        if (result.ok) setRecord(result.data.record)
        if (explicit) setError(result.ok ? result.data.message ?? "" : result.error.message)
      } catch {
        if (!signal.aborted) setError("天气更新失败，请稍后重试")
      } finally {
        loading = false
        if (!signal.aborted) setBusy(false)
      }
    }

    function onVisible() {
      void sync(false)
    }
    manual.current = () => void sync(true)
    onVisible()
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [api, enabled, projectId])

  const value = enabled ? { record, date, error, busy, refresh: () => manual.current() } : null
  return <WeatherContext.Provider value={value}>{children}</WeatherContext.Provider>
}
