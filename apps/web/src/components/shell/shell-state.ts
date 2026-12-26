import { useCallback, useEffect, useState } from "react"

/**
 * 应用外壳（F-08）的最小路由与折叠状态存储。
 *
 * 层级方案未定，这里只做「按路径判断选中项」所需的最小实现：读 pathname、
 * 听 popstate 与外壳自己的导航事件。不引入路由库，也不定义整站路由结构。
 */

export const NAVIGATE_EVENT = "mengine:shell-navigate"

/** 折叠状态在 localStorage 里的键；值只有 "1"（折叠）与 "0"（展开）。 */
export const SIDEBAR_COLLAPSED_KEY = "mengine.shell.sidebar-collapsed"

/** 只用到 getItem / setItem，便于用例注入不可用的存储。 */
export interface CollapsedStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

/** 去掉结尾斜杠；根路径归一成 `/`，避免 `/a/` 与 `/a` 被当成两个页面。 */
export function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/u, "")
  return trimmed === "" ? "/" : trimmed
}

export function readPathname(): string {
  return normalizePath(typeof window === "undefined" ? "/" : window.location.pathname)
}

export interface NavigateOptions {
  /** 为 true 时用 replaceState，守卫重定向用它避免返回键陷阱。 */
  replace?: boolean
}

/** 最小导航：同一路径不重复压历史，随后通知外壳重新读取路径。 */
export function navigateTo(path: string, options?: NavigateOptions): void {
  if (typeof window === "undefined") return
  const normalized = normalizePath(path)
  if (readPathname() !== normalized) {
    if (options?.replace) {
      window.history.replaceState({}, "", path)
    } else {
      window.history.pushState({}, "", path)
    }
  }
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
}

/**
 * 当前路径，随浏览器前进后退与外壳内导航更新。
 *
 * 注意：`initial` 只作为初始值读取一次（用于测试或嵌入预览时指定起点）。
 * 之后状态完全由 `popstate` 与外壳内导航事件驱动 —— 父组件再改这个入参**不会**同步过来，
 * 调用方不要把它当成受控的值用；需要受控路径请在调用方自己持有状态并重挂外壳。
 */
export function usePathname(initial?: string): string {
  const [pathname, setPathname] = useState(() => (initial === undefined ? readPathname() : normalizePath(initial)))

  useEffect(() => {
    const update = () => setPathname(readPathname())
    window.addEventListener("popstate", update)
    window.addEventListener(NAVIGATE_EVENT, update)
    return () => {
      window.removeEventListener("popstate", update)
      window.removeEventListener(NAVIGATE_EVENT, update)
    }
  }, [])

  return pathname
}

/**
 * 浏览器存储；隐私模式、禁用 Cookie 或非浏览器环境下取用会抛错，
 * 这里返回 null，由读取函数退回「未折叠」默认值，界面不因存储不可用而失败。
 */
export function defaultCollapsedStorage(): CollapsedStorage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readCollapsed(storage: CollapsedStorage | null): boolean {
  if (!storage) return false
  try {
    return storage.getItem(SIDEBAR_COLLAPSED_KEY) === "1"
  } catch {
    return false
  }
}

/** 写入成功与否只影响下次打开时的默认状态，不影响本次交互；失败返回 false。 */
export function writeCollapsed(storage: CollapsedStorage | null, collapsed: boolean): boolean {
  if (!storage) return false
  try {
    storage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0")
    return true
  } catch {
    return false
  }
}

/** 折叠状态：初始值从存储读一次，切换时写回存储。 */
export function useCollapsedState(storage: CollapsedStorage | null) {
  const [collapsed, setCollapsed] = useState(() => readCollapsed(storage))

  const toggle = useCallback(() => {
    setCollapsed((previous) => {
      const next = !previous
      writeCollapsed(storage, next)
      return next
    })
  }, [storage])

  return { collapsed, toggle }
}
