import { useEffect, useState } from "react"

/** 按布局断点切换窄屏展示，关闭面板后停止监听。 */
export function useCompactDetail(open: boolean, maxWidth = 680) {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    if (!open || !window.matchMedia) return
    const viewport = window.matchMedia(`(max-width: ${maxWidth}px)`)
    const update = () => setCompact(viewport.matches)
    update()
    viewport.addEventListener("change", update)
    return () => viewport.removeEventListener("change", update)
  }, [open, maxWidth])
  return compact
}
