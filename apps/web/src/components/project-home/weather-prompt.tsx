import { useEffect, useState } from "react"

import { defaultProjectHomeApi } from "./project-home-api"
import type { ProjectHomeApi } from "./types"
import { WeatherDialog } from "./weather-dialog"

export interface WeatherPromptProps {
  readonly projectId: string
  readonly permissions: ReadonlySet<string>
  readonly api?: ProjectHomeApi
}

/**
 * 每日记录页的本日天气提醒：有 `project.record.create` 且本日未填时弹出；
 * 已填或无权限都不弹。只挂在每日记录页，不参与列表加载与筛选。
 */
export function WeatherPrompt({
  projectId,
  permissions,
  api = defaultProjectHomeApi,
}: WeatherPromptProps) {
  const canCreate = permissions.has("project.record.create")
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!canCreate) return
    const controller = new AbortController()
    void (async () => {
      const result = await api.getTodayWeather(projectId)
      if (controller.signal.aborted) return
      if (!result.ok) return
      if (!result.data.filled) setOpen(true)
    })()
    return () => controller.abort()
  }, [api, canCreate, projectId])

  if (!canCreate) return null

  return (
    <WeatherDialog
      projectId={projectId}
      open={open}
      onOpenChange={setOpen}
      mode="create"
      api={api}
    />
  )
}