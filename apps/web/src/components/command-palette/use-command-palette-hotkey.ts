import { useEffect } from "react"

/**
 * 全局 ⌘K / Ctrl+K 快捷键：阻止浏览器默认行为并切换面板开合。
 * 仅在 `enabled` 为 true 时注册监听。
 */
export function useCommandPaletteHotkey(enabled: boolean, onToggle: () => void): void {
  useEffect(() => {
    if (!enabled) return undefined

    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if ((event.metaKey || event.ctrlKey) && key === "k") {
        event.preventDefault()
        onToggle()
      }
    }

    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [enabled, onToggle])
}