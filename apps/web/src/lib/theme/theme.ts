import { useCallback, useLayoutEffect, useState } from "react"

/**
 * 明暗主题（F-80）。
 *
 * - 默认浅色，不跟随系统；只有用户主动切换后才写入 localStorage；
 * - 只读写 `cspms-theme`（light / dark）这一个键，值不合法时按浅色处理；
 * - 通过给 `documentElement` 加 / 去 `dark` 类切换，色值全部来自 index.css；
 * - localStorage 不可用（隐私模式、被策略禁用）时显式退回浅色，不向上抛错。
 */
export const THEME_STORAGE_KEY = "cspms-theme"

export const THEMES = ["light", "dark"] as const

export type Theme = (typeof THEMES)[number]

export const DEFAULT_THEME: Theme = "light"

export function parseTheme(value: string | null): Theme {
  return value === "dark" ? "dark" : DEFAULT_THEME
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
  document.documentElement.classList.toggle("dark", theme === "dark")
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
  setTheme: (theme: Theme) => void
  toggle: () => void
}

/** 读取 / 切换主题；挂载与切换时同步根节点类名，保证首屏与后续操作一致。 */
export function useTheme(): ThemeController {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme)

  useLayoutEffect(() => {
    applyTheme(theme)
  }, [theme])

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next)
    writeStoredTheme(next)
  }, [])

  const toggle = useCallback(() => {
    setTheme(theme === "dark" ? "light" : "dark")
  }, [setTheme, theme])

  return { theme, setTheme, toggle }
}