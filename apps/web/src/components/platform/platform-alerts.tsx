import { useEffect, useState } from "react"
import { Badge, BadgeAnchor, IconButton } from "@lanyun/ui"
import { Bell } from "lucide-react"

import { navigateTo } from "@/components/shell/shell-state"
import { apiRequest } from "@/lib/api/client"

export function PlatformAlerts() {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      if (document.visibilityState !== "visible") return
      const result = await apiRequest<{ open: number }>("/platform/system/alerts", { signal: controller.signal })
      if (!controller.signal.aborted && result.ok) {
        setCount(result.data.open)
        window.dispatchEvent(new CustomEvent("platform-alerts-updated", { detail: result.data.open }))
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 60_000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])
  if (!count) return null
  return (
    <BadgeAnchor badge={<Badge tone="red">{count}</Badge>}>
      <IconButton label={`未恢复异常 ${count} 项`} onClick={() => navigateTo("/platform/system")}>
        <Bell size={16} strokeWidth={1.6} />
      </IconButton>
    </BadgeAnchor>
  )
}
