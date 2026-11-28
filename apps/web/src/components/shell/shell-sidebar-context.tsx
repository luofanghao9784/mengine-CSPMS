import { createContext, useContext } from "react"

export interface ShellSidebarContextValue {
  readonly collapsed: boolean
  /** 仅当前可见的侧栏实例应响应「进入项目」等 openRequest。 */
  readonly respondsToOpenRequest: boolean
}

const ShellSidebarContext = createContext<ShellSidebarContextValue>({
  collapsed: false,
  respondsToOpenRequest: true,
})

export const ShellSidebarProvider = ShellSidebarContext.Provider

export function useShellSidebarCollapsed(): boolean {
  return useContext(ShellSidebarContext).collapsed
}

export function useShellSidebarRespondsToOpenRequest(): boolean {
  return useContext(ShellSidebarContext).respondsToOpenRequest
}