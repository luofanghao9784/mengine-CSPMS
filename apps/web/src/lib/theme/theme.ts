import { useCallback, useLayoutEffect } from "react"
import { setMode, useMode, useResolvedMode } from "@lanyun/ui"

/** 沿用既有偏好键。默认浅色，只有主动选择跟随系统时才监听明暗变化。 */
export const THEME_STORAGE_KEY = "cspms-theme"

export const THEMES = ["light", "dark", "auto"] as const

export type Theme = (typeof THEMES)[number]

export const DEFAULT_THEME: Theme = "light"

export function parseTheme(value: string | null): Theme {
  return value === "dark" || value === "auto" ? value : DEFAULT_THEME
}

/** 读取已保存的主题；读不到或读取失败都视为默认浅色。 */
export function readStoredTheme(): Theme {
  if (typeof window === "undefined") return DEFAULT_THEME
  try {
    return parseTheme(window.localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    return DEFAULT_THEME
  }
}

/** 把主题写到根节点；组件与 index.html 的首屏脚本共用同一套约定。 */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return
  setMode(theme, { persist: false })
  const dark = theme === "dark" || (theme === "auto" && window.matchMedia?.("(prefers-color-scheme: dark)").matches)
  document.documentElement.classList.toggle("dark", Boolean(dark))
}

/** 保存主题；存储不可用时只返回失败，不影响当前页面显示。 */
export function writeStoredTheme(theme: Theme): boolean {
  if (typeof window === "undefined") return false
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    return true
  } catch {
    return false
  }
}

export type ThemeController = {
  theme: Theme
  resolved: "light" | "dark"
  setTheme: (theme: Theme) => void
  toggle: () => void
}

/** 读取 / 切换主题；挂载与切换时同步根节点类名，保证首屏与后续操作一致。 */
export function useTheme(): ThemeController {
  const [theme] = useMode()
  const resolved = useResolvedMode()

  useLayoutEffect(() => {
    applyTheme(readStoredTheme())
  }, [])

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", resolved === "dark")
  }, [resolved])

  const setTheme = useCallback((next: Theme) => {
    applyTheme(next)
    writeStoredTheme(next)
  }, [])

  const toggle = useCallback(() => {
    setTheme(resolved === "dark" ? "light" : "dark")
  }, [setTheme, resolved])

  return { theme, resolved, setTheme, toggle }
}
